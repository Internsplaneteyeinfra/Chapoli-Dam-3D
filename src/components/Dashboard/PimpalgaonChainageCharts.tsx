import React, { useMemo, useState } from 'react';
import { formatChainage, formatChainageKm, type ChainageStation } from '../../utils/chainageProfile';
import { ChartHoverTip, ChartPanel, PlotFrame, fmtTick, niceScale, usePlotSize } from './ChartPanel';

interface ChartBox {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

function xOf(ch: number, ch0: number, ch1: number, box: ChartBox): number {
  return box.x0 + ((ch - ch0) / Math.max(1e-6, ch1 - ch0)) * box.w;
}

function yOf(v: number, vmin: number, vmax: number, box: ChartBox): number {
  return box.y0 + box.h - ((v - vmin) / Math.max(1e-6, vmax - vmin)) * box.h;
}

function ticks(min: number, max: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(min + ((max - min) * i) / n);
  return out;
}

function poly(
  stations: ChainageStation[],
  box: ChartBox,
  ch0: number,
  ch1: number,
  pick: (s: ChainageStation) => number | null | undefined,
  vmin: number,
  vmax: number,
  step = 4
): string {
  let d = '';
  let first = true;
  for (let i = 0; i < stations.length; i += step) {
    const v = pick(stations[i]);
    if (v == null || !Number.isFinite(v)) continue;
    const cmd = first ? 'M' : 'L';
    first = false;
    d += `${cmd}${xOf(stations[i].chainage_m, ch0, ch1, box).toFixed(1)},${yOf(v, vmin, vmax, box).toFixed(1)} `;
  }
  const last = stations[stations.length - 1];
  const lv = pick(last);
  if (last && lv != null) {
    d += `L${xOf(last.chainage_m, ch0, ch1, box).toFixed(1)},${yOf(lv, vmin, vmax, box).toFixed(1)}`;
  }
  return d;
}

function bandPoly(
  stations: ChainageStation[],
  box: ChartBox,
  ch0: number,
  ch1: number,
  lo: (s: ChainageStation) => number | null | undefined,
  hi: (s: ChainageStation) => number | null | undefined,
  vmin: number,
  vmax: number,
  step = 2
): string {
  const top: string[] = [];
  const bot: { x: number; y: number }[] = [];
  for (let i = 0; i < stations.length; i += step) {
    const a = lo(stations[i]);
    const b = hi(stations[i]);
    if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) continue;
    const x = xOf(stations[i].chainage_m, ch0, ch1, box);
    top.push(`${x.toFixed(1)},${yOf(b, vmin, vmax, box).toFixed(1)}`);
    bot.push({ x, y: yOf(a, vmin, vmax, box) });
  }
  if (top.length < 2) return '';
  return `M${top.join(' L')} L${bot
    .reverse()
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' L')} Z`;
}

function ChainSvg({
  onPick,
  onLeave,
  onClick,
  children
}: {
  onPick: (px: number, box: ChartBox, client: { x: number; y: number }) => void;
  onLeave: () => void;
  onClick: () => void;
  children: (g: { W: number; H: number; box: ChartBox }) => React.ReactNode;
}) {
  const { w: W, h: H } = usePlotSize();
  const box: ChartBox = { x0: 48, y0: 8, w: Math.max(40, W - 88), h: Math.max(40, H - 30) };
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="nt-svg"
      onMouseMove={(ev) => {
        const r = ev.currentTarget.getBoundingClientRect();
        onPick(((ev.clientX - r.left) / r.width) * W, box, { x: ev.clientX, y: ev.clientY });
      }}
      onMouseLeave={onLeave}
      onClick={onClick}
    >
      {children({ W, H, box })}
    </svg>
  );
}

interface PimpalgaonChainageChartsProps {
  stations: ChainageStation[];
  waterLevel: number;
  totalQ: number;
  rainNowMmH?: number;
  loading?: boolean;
  cursorM?: number | null;
  onCursor?: (m: number) => void;
  clockLabel?: string;
}

export const PimpalgaonChainageCharts: React.FC<PimpalgaonChainageChartsProps> = ({
  stations,
  waterLevel,
  totalQ: _totalQ,
  rainNowMmH = 0,
  loading,
  cursorM = null,
  onCursor,
  clockLabel = 'LIVE'
}) => {
  const [hoverCh, setHoverCh] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [hoverSrc, setHoverSrc] = useState<'q' | 'stage' | null>(null);
  const ch0 = stations[0]?.chainage_m ?? 0;
  const ch1 = stations[stations.length - 1]?.chainage_m ?? 1;

  const qVals = stations.map((s) => s.q_m3s);
  const q24s = stations.map((s) => s.q24_m3s ?? s.q_m3s);
  const q72s = stations.map((s) => s.q72_m3s ?? s.q_m3s);
  const qHi = stations.map((s) => s.q24_hi ?? s.q72_hi ?? 0);
  const qMax = Math.max(0.4, ...qVals, ...q24s, ...q72s, ...qHi) * 1.12;
  const rains = stations.map((s) => s.rain_now_mmh ?? rainNowMmH);
  const rainMax = Math.max(2, ...rains, rainNowMmH) * 1.15;
  const qNowMin = qVals.length ? Math.min(...qVals) : 0;
  const qNowMax = qVals.length ? Math.max(...qVals) : 0;

  const stages = stations.map((s) => s.stage_m).filter((e): e is number => e != null);
  const depths = stations.map((s) => s.depth_m).filter((e): e is number => e != null);
  const beds = stations
    .map((s) =>
      s.stage_m != null && s.depth_m != null ? s.stage_m - s.depth_m : s.bed_m
    )
    .filter((e): e is number => e != null && Number.isFinite(e));
  const banks = stations
    .map((s) => s.bank_m ?? (s.danger_m != null ? s.danger_m + 0.8 : null))
    .filter((e): e is number => e != null);
  const stageLo = stages.length ? Math.min(...stages) : waterLevel;
  const stageHi = stages.length ? Math.max(...stages) : waterLevel;
  const nadiBeds = beds.filter((e) => e >= stageLo - 45 && e <= stageHi + 8);
  const bedLo = (nadiBeds.length ? nadiBeds : beds).length
    ? Math.min(...(nadiBeds.length ? nadiBeds : beds))
    : stageLo - 25;
  const zMax = Math.max(stageHi, ...(banks.length ? banks : [stageHi])) + 4;
  const zMin = Math.min(bedLo, stageLo) - 5;
  const weakest = stations.reduce<ChainageStation | null>((best, s) => {
    if (s.margin_m == null) return best;
    if (!best || (best.margin_m ?? Infinity) > s.margin_m) return s;
    return best;
  }, null);

  const markCh = hoverCh ?? cursorM;
  const hover = useMemo(() => {
    if (markCh == null || !stations.length) return null;
    let best = stations[0];
    let bd = Infinity;
    for (const s of stations) {
      const d = Math.abs(s.chainage_m - markCh);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }, [markCh, stations]);

  const pickCh = (px: number, box: ChartBox, src: 'q' | 'stage', client: { x: number; y: number }) => {
    const ch = ch0 + ((px - box.x0) / box.w) * (ch1 - ch0);
    if (ch < ch0 || ch > ch1) {
      setHoverCh(null);
      setHoverPos(null);
      setHoverSrc(null);
    } else {
      setHoverCh(ch);
      setHoverPos(client);
      setHoverSrc(src);
    }
  };

  const qScale = niceScale(0, qMax, 4);
  const zScale = niceScale(zMin, zMax, 4);
  const chTicks = ticks(ch0, ch1, 6);

  const bed = hover?.bed_m;
  const stage = hover?.stage_m ?? waterLevel;
  const depth = hover?.depth_m ?? 0;
  const bank = hover?.bank_m ?? (hover?.danger_m != null ? hover.danger_m + 0.8 : undefined);
  const danger = hover?.danger_m;
  const freeboard = danger != null ? danger - stage : null;
  const depthLo = depths.length ? Math.min(...depths) : depth;
  const depthHi = depths.length ? Math.max(...depths) : depth;
  const weak = hover ?? weakest;

  return (
    <div className="nt-charts">
      <ChartPanel
        className="nt-card-discharge"
        title="Discharge at every chainage (10 m) — whole river"
        subtitle={`${stations.length} points · Q now ${qNowMin.toFixed(2)} – ${qNowMax.toFixed(2)} m³/s · CH ${formatChainage(hover?.chainage_m ?? cursorM ?? 0)}`}
        extra={<span className="nt-live-pill">{loading ? 'LOADING' : clockLabel}</span>}
      >
        <div className="nt-legend">
          <i className="lg-q" /> Q now
          <i className="lg-q24" /> Q +24 h (median)
          <i className="lg-q72" /> Q +72 h (median)
          <i className="lg-rain" /> Rain now (mm/h)
        </div>
        {hoverSrc === 'q' && hoverCh != null && hover && hoverPos ? (
          <ChartHoverTip x={hoverPos.x} y={hoverPos.y}>
            <b>CH {formatChainage(hover.chainage_m)}</b>
            Q now {hover.q_m3s.toFixed(2)} m³/s
            <br />
            Q +24 h {(hover.q24_m3s ?? hover.q_m3s).toFixed(2)} m³/s
            <br />
            Q +72 h {(hover.q72_m3s ?? hover.q_m3s).toFixed(2)} m³/s
            <br />
            Rain {(hover.rain_now_mmh ?? rainNowMmH).toFixed(2)} mm/h
          </ChartHoverTip>
        ) : null}
        <PlotFrame yLeft="Discharge (m³/s)" yRight="Rain now (mm/h)" xLabel="Chainage (km)">
          <ChainSvg
            onPick={(px, box, client) => pickCh(px, box, 'q', client)}
            onLeave={() => {
              setHoverCh(null);
              setHoverPos(null);
              setHoverSrc(null);
            }}
            onClick={() => hover && onCursor?.(hover.chainage_m)}
          >
            {({ H, box }) => {
              const qNow = poly(stations, box, ch0, ch1, (s) => s.q_m3s, qScale.min, qScale.max, 1);
              const q24 = poly(stations, box, ch0, ch1, (s) => s.q24_m3s ?? s.q_m3s, qScale.min, qScale.max, 1);
              const q72 = poly(stations, box, ch0, ch1, (s) => s.q72_m3s ?? s.q_m3s, qScale.min, qScale.max, 1);
              const q24Band = bandPoly(
                stations,
                box,
                ch0,
                ch1,
                (s) => s.q24_lo ?? s.q24_m3s,
                (s) => s.q24_hi ?? s.q24_m3s,
                qScale.min,
                qScale.max
              );
              const yRain = (v: number) => yOf(v, 0, rainMax, box);
              const rainTicks = ticks(0, rainMax, 4);
              const cx = hover ? xOf(hover.chainage_m, ch0, ch1, box) : 0;
              const rainRects: React.ReactNode[] = [];
              const step = Math.max(1, Math.round(stations.length / 400));
              for (let i = 0; i < stations.length; i += step) {
                const r = rains[i] ?? 0;
                if (r <= 0) continue;
                const x = xOf(stations[i].chainage_m, ch0, ch1, box);
                const xNext = xOf(stations[Math.min(i + step, stations.length - 1)].chainage_m, ch0, ch1, box);
                const w = Math.max(1.1, xNext - x);
                const y1 = yRain(r);
                const y0 = yRain(0);
                rainRects.push(
                  <rect key={`r-${i}`} x={x} y={y1} width={w} height={Math.max(0, y0 - y1)} className="nt-rain-bar" />
                );
              }
              return (
                <>
                  {qScale.ticks.map((v) => (
                    <g key={`qg-${v}`}>
                      <line x1={box.x0} x2={box.x0 + box.w} y1={yOf(v, qScale.min, qScale.max, box)} y2={yOf(v, qScale.min, qScale.max, box)} className="nt-grid" />
                      <text x={box.x0 - 6} y={yOf(v, qScale.min, qScale.max, box) + 4} className="nt-axis" textAnchor="end">
                        {fmtTick(v, qScale.step)}
                      </text>
                    </g>
                  ))}
                  {rainTicks.map((v) => (
                    <text
                      key={`rr-${v}`}
                      x={box.x0 + box.w + 6}
                      y={yRain(v) + 4}
                      className="nt-axis-r"
                      textAnchor="start"
                    >
                      {fmtTick(v, rainMax / 4)}
                    </text>
                  ))}
                  <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
                  {rainRects}
                  {q24Band ? <path d={q24Band} className="nt-q24-band" /> : null}
                  <path d={q24} className="nt-q24" />
                  <path d={q72} className="nt-q72" />
                  <path d={qNow} className="nt-qnow" />
                  {chTicks.map((ch, i) => (
                    <text
                      key={ch}
                      x={xOf(ch, ch0, ch1, box)}
                      y={H - 8}
                      className="nt-axis"
                      textAnchor={i === 0 ? 'start' : i === chTicks.length - 1 ? 'end' : 'middle'}
                    >
                      {formatChainageKm(ch)}
                    </text>
                  ))}
                  {hover ? (
                    <>
                      <line x1={cx} x2={cx} y1={box.y0} y2={box.y0 + box.h} className="nt-cursor" />
                      <circle cx={cx} cy={yOf(hover.q_m3s, qScale.min, qScale.max, box)} r="4.5" className="nt-hover-dot" />
                    </>
                  ) : null}
                </>
              );
            }}
          </ChainSvg>
        </PlotFrame>

        <div className="nt-table-wrap nt-chainage-table-wrap">
          <table className="nt-table nt-chainage-table">
            <thead><tr>
              <th>Location</th><th>Chainage</th><th>Width m</th><th>Q now m³/s</th><th>Q +24 h</th>
              <th>Q +72 h</th><th>Peak Q 72 h</th><th>Velocity m/s</th><th>Water depth m</th>
              <th>River stage m WSE</th><th>Danger m WSE</th><th>Margin m</th><th>Zone</th><th>Rain now mm/h</th>
            </tr></thead>
            <tbody>{stations.map((s) => {
              const selected = cursorM != null && Math.abs(s.chainage_m - cursorM) < 5;
              const val = (v: number | undefined, digits = 2) => v == null || !Number.isFinite(v) ? '—' : v.toFixed(digits);
              return <tr key={s.chainage_m} className={selected ? 'here' : undefined}>
                <td>{selected ? 'Selected' : 'River'}</td><td>{formatChainageKm(s.chainage_m)} km</td>
                <td>{val(s.width_m, 1)}</td><td><strong>{val(s.q_m3s, 3)}</strong></td>
                <td>{val(s.q24_m3s, 3)} ({val(s.q24_lo, 3)}–{val(s.q24_hi, 3)})</td>
                <td>{val(s.q72_m3s, 3)} ({val(s.q72_lo, 3)}–{val(s.q72_hi, 3)})</td>
                <td>{val(s.peak72_m3s, 3)}</td><td>{val(s.velocity_ms)}</td><td>{val(s.depth_m)}</td>
                <td>{val(s.stage_m)}</td><td>{val(s.danger_m)}</td><td>{val(s.margin_m)}</td>
                <td><span className={`nt-zone-pill zone-${(s.zone ?? 'SAFE').toLowerCase()}`}>{s.zone ?? 'SAFE'}</span></td>
                <td>{val(s.rain_now_mmh ?? rainNowMmH, 1)}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <p className="nt-table-note">Chainage data at 10 m intervals. Scroll to inspect the full river reach.</p>
      </ChartPanel>

      <ChartPanel
        title="River stage (water level)"
        subtitle={`All locations · ${formatChainageKm(ch0)}–${formatChainageKm(ch1)} km`}
      >
        <div className="nt-stage-stats">
          <div>
            <span>{clockLabel === 'LIVE' ? 'River stage now' : `River stage (${clockLabel})`}</span>
            <b>{(weak?.stage_m ?? stage).toFixed(2)} m WSE</b>
          </div>
          <div>
            <span>Water depth</span>
            <b>{(weak?.depth_m ?? depth).toFixed(2)} m</b>
          </div>
          <div>
            <span>Danger level</span>
            <b>{(weak?.danger_m ?? danger ?? 0).toFixed(2)} m WSE</b>
          </div>
          <div>
            <span>Water can rise before danger</span>
            <b>{(weak?.margin_m ?? freeboard ?? 0).toFixed(2)} m</b>
          </div>
          <div>
            <span>Stage range in this stretch</span>
            <b>
              {stageLo.toFixed(2)} – {stageHi.toFixed(2)} m WSE
            </b>
          </div>
          <div>
            <span>Depth range in this stretch</span>
            <b>
              {depthLo.toFixed(2)} – {depthHi.toFixed(2)} m
            </b>
          </div>
        </div>
        <div className="nt-legend">
          <i className="lg-wl" /> River stage now
          <i className="lg-bed" /> River bed
          <i className="lg-watch" /> Watch
          <i className="lg-warn" /> Warning
          <i className="lg-dang" /> Danger
          <i className="lg-bank" /> Bank crest
        </div>
        {hoverSrc === 'stage' && hoverCh != null && hover && hoverPos ? (
          <ChartHoverTip x={hoverPos.x} y={hoverPos.y}>
            <b>{formatChainageKm(hover.chainage_m)} km</b>
            Stage {stage.toFixed(2)} m WSE
            <br />
            Bed {bed != null ? `${bed.toFixed(2)} m` : '—'}
            <br />
            Depth {depth.toFixed(2)} m
            <br />
            Danger {danger != null ? `${danger.toFixed(2)} m` : '—'}
            <br />
            Margin {freeboard != null ? `${freeboard.toFixed(2)} m` : '—'}
          </ChartHoverTip>
        ) : null}
        <PlotFrame yLeft="Level (m WSE)" xLabel="Chainage (km)">
          <ChainSvg
            onPick={(px, box, client) => pickCh(px, box, 'stage', client)}
            onLeave={() => {
              setHoverCh(null);
              setHoverPos(null);
              setHoverSrc(null);
            }}
            onClick={() => hover && onCursor?.(hover.chainage_m)}
          >
            {({ H, box }) => {
              const bedP = poly(
                stations,
                box,
                ch0,
                ch1,
                (s) =>
                  s.stage_m != null && s.depth_m != null ? s.stage_m - s.depth_m : s.bed_m,
                zScale.min,
                zScale.max,
                2
              );
              const waterP = poly(stations, box, ch0, ch1, (s) => s.stage_m ?? waterLevel, zScale.min, zScale.max);
              const watchP = poly(stations, box, ch0, ch1, (s) => s.watch_m ?? (s.danger_m != null ? s.danger_m - 1.7 : null), zScale.min, zScale.max);
              const warnP = poly(stations, box, ch0, ch1, (s) => s.warn_m ?? (s.danger_m != null ? s.danger_m - 0.7 : null), zScale.min, zScale.max);
              const dangP = poly(stations, box, ch0, ch1, (s) => s.danger_m, zScale.min, zScale.max);
              const bankP = poly(stations, box, ch0, ch1, (s) => s.bank_m ?? (s.danger_m != null ? s.danger_m + 0.8 : null), zScale.min, zScale.max);
              const bedFill = bedP
                ? `${bedP} L${xOf(ch1, ch0, ch1, box).toFixed(1)},${yOf(zScale.min, zScale.min, zScale.max, box).toFixed(1)} L${xOf(ch0, ch0, ch1, box).toFixed(1)},${yOf(zScale.min, zScale.min, zScale.max, box).toFixed(1)} Z`
                : '';
              return (
                <>
                  {zScale.ticks.map((v) => (
                    <g key={`z-${v}`}>
                      <line x1={box.x0} x2={box.x0 + box.w} y1={yOf(v, zScale.min, zScale.max, box)} y2={yOf(v, zScale.min, zScale.max, box)} className="nt-grid" />
                      <text x={box.x0 - 6} y={yOf(v, zScale.min, zScale.max, box) + 4} className="nt-axis" textAnchor="end">
                        {fmtTick(v, zScale.step)}
                      </text>
                    </g>
                  ))}
                  <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
                  {bedFill ? <path d={bedFill} className="nt-bed-fill" /> : null}
                  <path d={bankP} className="nt-bank" />
                  <path d={dangP} className="nt-dang" />
                  <path d={warnP} className="nt-warn" />
                  <path d={watchP} className="nt-watch" />
                  <path d={bedP} className="nt-bed" />
                  <path d={waterP} className="nt-wl" />
                  {chTicks.map((ch, i) => (
                    <text
                      key={ch}
                      x={xOf(ch, ch0, ch1, box)}
                      y={H - 8}
                      className="nt-axis"
                      textAnchor={i === 0 ? 'start' : i === chTicks.length - 1 ? 'end' : 'middle'}
                    >
                      {formatChainageKm(ch)}
                    </text>
                  ))}
                  {hover ? (
                    <>
                      <line
                        x1={xOf(hover.chainage_m, ch0, ch1, box)}
                        x2={xOf(hover.chainage_m, ch0, ch1, box)}
                        y1={box.y0}
                        y2={box.y0 + box.h}
                        className="nt-cursor"
                      />
                      <circle
                        cx={xOf(hover.chainage_m, ch0, ch1, box)}
                        cy={yOf(stage, zScale.min, zScale.max, box)}
                        r="4.5"
                        className="nt-hover-dot"
                      />
                    </>
                  ) : null}
                </>
              );
            }}
          </ChainSvg>
        </PlotFrame>
      </ChartPanel>
    </div>
  );
};
