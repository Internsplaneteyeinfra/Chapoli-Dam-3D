import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download } from 'lucide-react';
import { ChapoliData, LiveTelemetry } from '../../types/reservoir';
import {
  buildDepthRaster, DEPTH_CLASSES, depthClassIndex, DRY_FOOTPRINT_COLOR, makeGridSampler, paintDepthRaster, waterStats
} from '../../utils/depthClasses';
import { areaFromGrossMcm } from '../../utils/wrdDailyReport';
import pimpalgaonLogo from '../../assets/pimpalgaon-logo.png';
import planeteyeFarmLogo from '../../assets/planeteye-farm-ai-logo.png';

interface DepthChartModalProps {
  isOpen: boolean;
  onClose: () => void;
  data: ChapoliData;
  waterLevel: number;
  /** Live bulletin from the online daily report — chart always uses this when present. */
  liveTelemetry?: LiveTelemetry | null;
}

function formatTodayDate(d = new Date()): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function useTodayDate(): string {
  const [today, setToday] = useState<string>(() => formatTodayDate());

  useEffect(() => {
    let timerId: number;
    const scheduleNextMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      const ms = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timerId = window.setTimeout(() => {
        setToday(formatTodayDate());
        scheduleNextMidnight();
      }, ms);
    };
    scheduleNextMidnight();
    return () => window.clearTimeout(timerId);
  }, []);

  return today;
}

const FT = 3.28084;
const MAP_W = 980;
const MAP_H_MAX = 560;
const NICE_LENGTHS = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000];
const NICE_VE = [1, 2, 5, 10, 20, 25, 50, 100, 200];

type ProfileMode = 'across' | 'along';

/**
 * Depth chart in the style of a classic lake bathymetric map: stepped depth classes over the
 * reservoir, a transect profile through the deepest point, and the key figures. Everything is
 * computed from the bed grid at the current water level.
 */
export const DepthChartModal: React.FC<DepthChartModalProps> = ({ isOpen, onClose, data, waterLevel, liveTelemetry }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<ProfileMode>('across');
  const live = liveTelemetry ?? data.live_telemetry;
  // Official WRD height when the bulletin is in; otherwise the live 3D level
  const chartLevel = live?.reportedLevel_m ?? waterLevel;
  const date = useTodayDate();
  const sampler = useMemo(() => makeGridSampler(data), [data]);
  const stats = useMemo(() => waterStats(data, chartLevel), [data, chartLevel]);
  const officialAreaHa =
    live?.reportedStorage_MCM != null
      ? areaFromGrossMcm(data.storage_curve, live.reportedStorage_MCM)
      : null;
  const officialVolumeM3 =
    live?.reportedStorage_MCM != null ? live.reportedStorage_MCM * 1e6 : null;
  const areaM2 = officialAreaHa != null ? officialAreaHa * 1e4 : stats.areaM2;
  const volumeM3 = officialVolumeM3 ?? stats.volumeM3;
  const hasModelledBed = useMemo(() => data.cells.some((c) => c.provenance === 'MODELLED'), [data]);

  // Map extent: the reservoir footprint plus a margin, north up
  const view = useMemo(() => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of data.cells) {
      if (!c.inTank) continue;
      minX = Math.min(minX, c.localX); maxX = Math.max(maxX, c.localX);
      minZ = Math.min(minZ, c.localZ); maxZ = Math.max(maxZ, c.localZ);
    }
    const pad = 0.05 * Math.max(maxX - minX, maxZ - minZ);
    minX = Math.max(sampler.minX, minX - pad); maxX = Math.min(sampler.maxX, maxX + pad);
    minZ = Math.max(sampler.minZ, minZ - pad); maxZ = Math.min(sampler.maxZ, maxZ + pad);
    let w = MAP_W;
    let h = Math.round((w * (maxZ - minZ)) / (maxX - minX));
    if (h > MAP_H_MAX) { w = Math.round((w * MAP_H_MAX) / h); h = MAP_H_MAX; }
    return { minX, maxX, minZ, maxZ, w, h };
  }, [data, sampler]);

  // Transect A-B through the deepest point
  const transect = useMemo(() => {
    let deepest = -1;
    let minBed = Infinity;
    data.cells.forEach((c, i) => {
      if (c.inTank && c.elevation !== null && c.elevation < chartLevel && c.elevation < minBed) { minBed = c.elevation; deepest = i; }
    });
    if (deepest < 0) return null;
    const p0: [number, number] = [data.cells[deepest].localX, data.cells[deepest].localZ];
    if (mode === 'along' && data.default_transect) {
      return { a: data.default_transect.start, b: data.default_transect.end, deepest: p0, note: 'along the valley to the dam' };
    }
    // across: parallel to the dam axis (across the valley), or east-west without a dam
    let dx = 1, dz = 0;
    const dg = data.dam_geometry;
    if (dg) {
      dx = dg.southAbutmentLocal[0] - dg.northAbutmentLocal[0];
      dz = dg.southAbutmentLocal[1] - dg.northAbutmentLocal[1];
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
    }
    const wet = (x: number, z: number) => {
      const e = sampler.elevation(x, z);
      return e !== null && sampler.inTank(x, z) && e < chartLevel;
    };
    const walk = (sign: number): [number, number] => {
      let s = 0;
      let lastWet = 0;
      while (s < 20000) {
        s += 10;
        const x = p0[0] + sign * dx * s, z = p0[1] + sign * dz * s;
        if (sampler.elevation(x, z) === null) break;
        if (wet(x, z)) lastWet = s;
        else if (s - lastWet > 80) break;
      }
      const s1 = lastWet + 60;
      return [p0[0] + sign * dx * s1, p0[1] + sign * dz * s1];
    };
    return { a: walk(-1), b: walk(1), deepest: p0, note: 'across the valley through the deepest point' };
  }, [data, sampler, chartLevel, mode]);

  // Draw the map
  useEffect(() => {
    if (!isOpen || !canvasRef.current) return;
    const cv = canvasRef.current;
    cv.width = view.w;
    cv.height = view.h;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, view.w, view.h);
    const raster = buildDepthRaster(sampler, chartLevel, view, view.w, view.h);
    ctx.drawImage(paintDepthRaster(raster, { land: true, edges: true }), 0, 0);

    const toPx = (x: number, z: number): [number, number] => [
      ((x - view.minX) / (view.maxX - view.minX)) * view.w,
      ((z - view.minZ) / (view.maxZ - view.minZ)) * view.h
    ];
    // transect A-B
    if (transect) {
      const [ax, ay] = toPx(...transect.a);
      const [bx, by] = toPx(...transect.b);
      ctx.strokeStyle = '#b91c1c';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.fillStyle = '#7f1d1d';
      ctx.fillText('A', ax - 14, ay + 5);
      ctx.fillText('B', bx + 6, by + 5);
      const [dx_, dy_] = toPx(...transect.deepest);
      ctx.beginPath(); ctx.arc(dx_, dy_, 4, 0, Math.PI * 2); ctx.fillStyle = '#b91c1c'; ctx.fill();
    }
    // dam axis
    const dg = data.dam_geometry;
    if (dg) {
      const [nx, ny] = toPx(...dg.northAbutmentLocal);
      const [sx, sy] = toPx(...dg.southAbutmentLocal);
      ctx.strokeStyle = '#3f3f46';
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(nx, ny); ctx.lineTo(sx, sy); ctx.stroke();
    }
    // scale bar
    const mPerPx = (view.maxX - view.minX) / view.w;
    const len = NICE_LENGTHS.reduce((best, l) => (l / mPerPx <= view.w * 0.22 ? l : best), NICE_LENGTHS[0]);
    const barPx = len / mPerPx;
    const x0 = 18, y0 = view.h - 22;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillRect(x0 - 8, y0 - 20, barPx + 60, 32);
    ctx.fillStyle = '#111827';
    ctx.fillRect(x0, y0, barPx / 2, 5);
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, barPx, 5);
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText('0', x0 - 3, y0 - 5);
    ctx.fillText(len >= 1000 ? `${len / 1000} km` : `${len} m`, x0 + barPx - 10, y0 - 5);
  }, [isOpen, view, sampler, chartLevel, transect, data]);

  // Profile along the transect
  const profile = useMemo(() => {
    if (!transect) return null;
    const [ax, az] = transect.a;
    const [bx, bz] = transect.b;
    const L = Math.hypot(bx - ax, bz - az);
    const n = 400;
    const pts: { s: number; e: number; d: number }[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
      const e = sampler.elevation(x, z);
      if (e === null) continue;
      const d = sampler.inTank(x, z) ? chartLevel - e : -1;
      pts.push({ s: L * t, e, d });
    }
    return { L, pts };
  }, [transect, sampler, chartLevel]);

  if (!isOpen) return null;

  const downloadPng = () => {
    if (!canvasRef.current) return;
    const a = document.createElement('a');
    a.href = canvasRef.current.toDataURL('image/png');
    a.download = `${data.baseline_specs.reservoirName.replace(/\s+/g, '_')}_depth_chart_${chartLevel.toFixed(2)}m.png`;
    a.click();
  };

  // Profile SVG geometry
  const PW = 620, PH = 230, padL = 46, padR = 16, padT = 70, padB = 26;
  let profileSvg: React.ReactNode = null;
  if (profile && profile.pts.length > 2) {
    const wet = profile.pts.filter((p) => p.d > 0);
    const maxD = wet.length ? Math.max(...wet.map((p) => p.d)) : 1;
    const minE = Math.min(...profile.pts.map((p) => p.e));
    const topE = chartLevel + Math.max(1, maxD * 0.12);
    const pxPerM = (PW - padL - padR) / profile.L;
    const rawVe = (PH - padT - padB) / ((topE - minE) * pxPerM);
    const ve = NICE_VE.reduce((best, v) => (v <= rawVe ? v : best), 1);
    const yOf = (e: number) => padT + (topE - e) * pxPerM * ve;
    const xOf = (s: number) => padL + s * pxPerM;
    const bedPath = profile.pts.map((p, i) => `${i ? 'L' : 'M'}${xOf(p.s).toFixed(1)},${yOf(p.e).toFixed(1)}`).join(' ');
    // water polygon: water line down to the bed where wet
    const waterPoly = wet.length
      ? `M${xOf(wet[0].s)},${yOf(chartLevel)} ` + wet.map((p) => `L${xOf(p.s).toFixed(1)},${yOf(p.e).toFixed(1)}`).join(' ') + ` L${xOf(wet[wet.length - 1].s)},${yOf(chartLevel)} Z`
      : '';
    // class-change ticks
    const ticks: { x: number; label: string; ybed: number }[] = [];
    let prevCls = -1;
    let lastX = -999;
    for (const p of profile.pts) {
      const c = p.d > 0 ? depthClassIndex(p.d) : -1;
      if (c !== prevCls && c >= 0 && prevCls !== -2) {
        const x = xOf(p.s);
        if (x - lastX > 13) { ticks.push({ x, label: DEPTH_CLASSES[c].label, ybed: yOf(p.e) }); lastX = x; }
      }
      prevCls = c;
    }
    const deep = wet.reduce((a, b) => (b.d > a.d ? b : a), wet[0]);
    profileSvg = (
      <svg viewBox={`0 0 ${PW} ${PH}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        <path d={waterPoly} fill="#e0f2fe" />
        <line x1={padL} x2={PW - padR} y1={yOf(chartLevel)} y2={yOf(chartLevel)} stroke="#64748b" strokeWidth={1} />
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={t.x} x2={t.x} y1={yOf(chartLevel)} y2={t.ybed} stroke="#94a3b8" strokeWidth={0.6} strokeDasharray="2 2" />
            <circle cx={t.x} cy={yOf(chartLevel)} r={2.2} fill="#fff" stroke="#475569" strokeWidth={0.8} />
            <text x={t.x} y={yOf(chartLevel) - 6} fontSize={8.5} fill="#7f1d1d" transform={`rotate(-60 ${t.x} ${yOf(chartLevel) - 6})`}>{t.label}</text>
          </g>
        ))}
        <path d={bedPath} fill="none" stroke="#1e293b" strokeWidth={1.4} />
        {deep && (
          <text x={xOf(deep.s)} y={yOf(deep.e) + 14} fontSize={10} textAnchor="middle" fill="#0f172a">
            max. {deep.d.toFixed(1)} m ({(deep.d * FT).toFixed(0)} ft)
          </text>
        )}
        <text x={padL - 6} y={yOf(chartLevel) + 3} fontSize={9} textAnchor="end" fill="#334155">{chartLevel.toFixed(1)}</text>
        <text x={padL - 6} y={yOf(minE) + 3} fontSize={9} textAnchor="end" fill="#334155">{minE.toFixed(1)}</text>
        <text x={padL - 22} y={PH - 8} fontSize={9} fill="#7f1d1d" fontWeight={700}>A</text>
        <text x={PW - padR} y={PH - 8} fontSize={9} fill="#7f1d1d" fontWeight={700} textAnchor="end">B</text>
        <text x={PW / 2} y={PH - 8} fontSize={9} textAnchor="middle" fill="#475569">
          {(profile.L / 1000).toFixed(2)} km · vertical scale ×{ve}
        </text>
      </svg>
    );
  }

  const site = data.baseline_specs.reservoirName;
  const fmt = (n: number, d = 0) => n.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d });
  const maxClass = depthClassIndex(Math.max(0, stats.maxDepth - 1e-6));

  return (
    <div
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 2100, background: 'rgba(2, 6, 23, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff', color: '#0f172a', borderRadius: 10, width: 'min(1320px, 100%)', maxHeight: '100%', overflow: 'auto',
          boxShadow: '0 20px 60px rgba(0,0,0,0.5)', padding: 14, position: 'relative', fontFamily: 'system-ui, Segoe UI, sans-serif'
        }}
      >
        <div style={{ position: 'absolute', top: 10, right: 10, display: 'flex', gap: 6, zIndex: 2 }}>
          <button onClick={downloadPng} title="Download the map as PNG" style={btn}><Download size={14} /> PNG</button>
          <button onClick={onClose} title="Close" style={btn}><X size={14} /></button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 12, border: '1px solid #cbd5e1', padding: 10 }}>
          {/* Legend column */}
          <div style={{ fontSize: 10.5, display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 4 }}>
            <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 4 }}>Depth classes</div>
            <Swatch color={DRY_FOOTPRINT_COLOR} label="Dry reservoir footprint" />
            <Swatch color="#3f3f46" label="Dam axis" />
            <Swatch color="#b91c1c" label="Transect A–B" dashed />
            <div style={{ height: 6 }} />
            {DEPTH_CLASSES.map((c, i) => (
              <Swatch key={c.label} color={c.color} label={c.label} faded={i > maxClass} />
            ))}
            <div
              style={{
                marginTop: 'auto',
                paddingTop: 14,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10,
                background: 'transparent'
              }}
            >
              <img
                src={pimpalgaonLogo}
                alt="Pimpalgaon Joga Dam"
                style={{
                  width: 96,
                  height: 96,
                  objectFit: 'contain',
                  background: 'transparent',
                  display: 'block'
                }}
              />
              <img
                src={planeteyeFarmLogo}
                alt="PlanetEye Farm AI"
                style={{
                  width: 136,
                  height: 'auto',
                  maxHeight: 64,
                  objectFit: 'contain',
                  background: 'transparent',
                  display: 'block'
                }}
              />
            </div>
          </div>

          <div style={{ minWidth: 0 }}>
            {/* Map with title box */}
            <div style={{ position: 'relative', border: '1px solid #e2e8f0' }}>
              <canvas ref={canvasRef} style={{ display: 'block', margin: '0 auto', maxWidth: '100%', maxHeight: '54vh', width: 'auto', height: 'auto' }} />
              <div style={{ position: 'absolute', top: 10, right: 10, background: '#fff', border: '1px solid #334155', padding: '6px 10px', fontSize: 12, lineHeight: 1.35, maxWidth: 320 }}>
                <div style={{ fontWeight: 700 }}>Depth chart · {site}</div>
                <div>Water level {chartLevel.toFixed(2)} m MSL ({(chartLevel * FT).toFixed(1)} ft) · {date}</div>
              </div>
            </div>

            {/* Profile + figures */}
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.6fr) minmax(220px, 1fr)', gap: 14, marginTop: 10, alignItems: 'start' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: '#7f1d1d', marginBottom: 2 }}>
                  <span>Transect profile A–B {transect ? transect.note : ''}</span>
                  <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                    {(['across', 'along'] as ProfileMode[]).map((m) => (
                      <button
                        key={m}
                        onClick={() => setMode(m)}
                        disabled={m === 'along' && !data.default_transect}
                        style={{ ...btn, padding: '2px 8px', background: mode === m ? '#0369a1' : '#fff', color: mode === m ? '#fff' : '#334155' }}
                      >
                        {m === 'across' ? 'Across' : 'Along valley'}
                      </button>
                    ))}
                  </span>
                </div>
                {profileSvg ?? <div style={{ fontSize: 12, color: '#64748b' }}>No water at this level.</div>}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <table style={{ fontSize: 11.5, borderCollapse: 'collapse' }}>
                  <tbody>
                    <StatRow label="Greatest depth" value={`${stats.maxDepth.toFixed(1)} m (${(stats.maxDepth * FT).toFixed(1)} ft)`} />
                    <StatRow label="Perimeter (shoreline)" value={`≈ ${fmt(stats.perimeterM)} m`} />
                    <StatRow label="Water area" value={`${fmt(areaM2 / 1e4, 1)} ha`} />
                    <StatRow label="Volume" value={`${fmt(volumeM3)} m³ (${(volumeM3 / 1e6).toFixed(2)} Mcum)`} />
                    <StatRow label="Mean depth" value={`${areaM2 ? (volumeM3 / areaM2).toFixed(1) : '0'} m`} />
                    {live?.reportedStorage_MCM != null && (
                      <StatRow
                        label={date ? `Today's storage (${date})` : "Today's storage"}
                        value={`Gross ${live.reportedStorage_MCM.toFixed(2)} Mcum${live.liveStorage_MCM != null ? ` · live ${live.liveStorage_MCM.toFixed(2)} Mcum` : ''}${live.livePercent != null ? ` (${live.livePercent.toFixed(1)}%)` : ''}`}
                      />
                    )}
                  </tbody>
                </table>
                <div style={{ fontSize: 10, color: '#475569', lineHeight: 1.4 }}>
                  {hasModelledBed
                    ? 'The bed below the historic water line is modelled and calibrated to the official storage.'
                    : 'Depths from the surveyed bed grid.'}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <svg width={46} height={56} viewBox="0 0 46 56" aria-label="North arrow">
                    <circle cx={23} cy={30} r={20} fill="none" stroke="#0f172a" strokeWidth={1} />
                    <polygon points="23,8 31,40 23,34" fill="#0f172a" />
                    <polygon points="23,8 15,40 23,34" fill="#fff" stroke="#0f172a" strokeWidth={1} />
                    <text x={23} y={33} fontSize={11} textAnchor="middle" fontWeight={700} fill="#fff" stroke="#0f172a" strokeWidth={0.3}>N</text>
                  </svg>
                  <div style={{ border: '1px solid #166534', fontSize: 11, textAlign: 'center', color: '#166534', flex: 1 }}>
                    <div style={{ borderBottom: '1px solid #166534', padding: 3 }}>Reservoir<br /><b>{site}</b></div>
                    <div style={{ padding: 3 }}>Water level {chartLevel.toFixed(2)} m · {date}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const btn: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, padding: '4px 8px',
  border: '1px solid #cbd5e1', borderRadius: 6, background: '#fff', color: '#334155', cursor: 'pointer'
};

const Swatch: React.FC<{ color: string; label: string; faded?: boolean; dashed?: boolean }> = ({ color, label, faded, dashed }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 6, opacity: faded ? 0.35 : 1 }}>
    {dashed ? (
      <span style={{ width: 22, height: 0, borderTop: `2px dashed ${color}`, flexShrink: 0 }} />
    ) : (
      <span style={{ width: 22, height: 12, background: color, border: '1px solid #94a3b8', flexShrink: 0 }} />
    )}
    <span style={{ color: '#7f1d1d' }}>{label}</span>
  </div>
);

const StatRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <tr>
    <td style={{ padding: '2px 10px 2px 0', color: '#334155' }}>{label}</td>
    <td style={{ padding: '2px 0', fontWeight: 700, fontFamily: 'ui-monospace, monospace' }}>{value}</td>
  </tr>
);
