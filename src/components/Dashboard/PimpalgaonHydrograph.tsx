import React, { useMemo, useState } from 'react';
import type { HydroPoint, HydroWindow } from '../../utils/basinLive';
import { formatChainage } from '../../utils/chainageProfile';
import { ChartHoverTip, ChartPanel, PlotFrame, fmtTick, niceScale, usePlotSize } from './ChartPanel';

interface Props {
  series: HydroPoint[];
  chainageM: number;
  minCh: number;
  maxCh: number;
  nStations: number;
  watch_m: number;
  warning_m: number;
  danger_m: number;
  window: HydroWindow;
  windows: HydroWindow[];
  onWindow: (id: string) => void;
  selectedT?: number | null;
  onSelectT?: (t: number) => void;
  asOfT?: number;
}

function yOf(v: number, min: number, max: number, y0: number, h: number): number {
  return y0 + h - ((v - min) / Math.max(1e-6, max - min)) * h;
}

function fmtIst(t: number, opts: Intl.DateTimeFormatOptions) {
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...opts });
}

function monthTicks(t0: number, t1: number): number[] {
  const start = new Date(t0);
  const y = Number(start.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric' }));
  const m0 = Number(start.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', month: 'numeric' })) - 1;
  const out: number[] = [];
  for (let i = 0; i < 14; i++) {
    const mm = m0 + i;
    const t = Date.parse(`${y + Math.floor(mm / 12)}-${String((mm % 12) + 1).padStart(2, '0')}-01T00:00:00+05:30`);
    if (t >= t0 - 12 * 3600000 && t <= t1 + 12 * 3600000) out.push(Math.min(t1, Math.max(t0, t)));
  }
  if (!out.length || out[0] > t0 + 86400000) out.unshift(t0);
  if (out[out.length - 1] < t1 - 20 * 86400000) out.push(t1);
  return out;
}

function evenTicks(t0: number, t1: number, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => t0 + ((t1 - t0) * i) / n);
}

function HydroSvg({
  series,
  sMin,
  sMax,
  qMax,
  rainMax,
  watch_m,
  warning_m,
  danger_m,
  now,
  hoverI,
  setHoverI,
  setHoverPos,
  selectedT,
  onSelectT
}: {
  series: HydroPoint[];
  sMin: number;
  sMax: number;
  qMax: number;
  rainMax: number;
  watch_m: number;
  warning_m: number;
  danger_m: number;
  now: number;
  hoverI: number | null;
  setHoverI: (i: number | null) => void;
  setHoverPos: (p: { x: number; y: number } | null) => void;
  selectedT?: number | null;
  onSelectT?: (t: number) => void;
}) {
  const { w: W, h: H } = usePlotSize();
  const box = { x0: 44, y0: 10, w: Math.max(40, W - 86), h: Math.max(40, H - 32) };
  const t0 = series[0].t;
  const t1 = series[series.length - 1].t;
  const spanMs = Math.max(1, t1 - t0);
  const xOfT = (t: number) => box.x0 + ((t - t0) / spanMs) * box.w;
  const nowInRange = now >= t0 && now <= t1;
  const nowI = series.reduce((best, p, i) => (Math.abs(p.t - now) < Math.abs(series[best].t - now) ? i : best), 0);
  const selI =
    hoverI ??
    (selectedT != null
      ? series.reduce((best, p, i) => (Math.abs(p.t - selectedT) < Math.abs(series[best].t - selectedT) ? i : best), 0)
      : nowInRange
        ? nowI
        : Math.floor(series.length / 2));
  const hit = series[selI];
  const hist = series.filter((p) => !p.forecast);
  const fc = series.filter((p) => p.forecast);
  const join = hist.length && fc.length ? [hist[hist.length - 1], ...fc] : fc;
  const stageScale = niceScale(sMin, sMax, 5);
  const qScale = niceScale(0, qMax, 4);
  const line = (pts: HydroPoint[], pick: (p: HydroPoint) => number, ymin: number, ymax: number) =>
    pts
      .map((p, i) => `${i ? 'L' : 'M'}${xOfT(p.t).toFixed(1)},${yOf(pick(p), ymin, ymax, box.y0, box.h).toFixed(1)}`)
      .join(' ');
  const band =
    join.length > 1
      ? `M${join.map((p) => `${xOfT(p.t).toFixed(1)},${yOf(p.stageHi, stageScale.min, stageScale.max, box.y0, box.h).toFixed(1)}`).join(' L')}` +
        ` L${[...join].reverse().map((p) => `${xOfT(p.t).toFixed(1)},${yOf(p.stageLo, stageScale.min, stageScale.max, box.y0, box.h).toFixed(1)}`).join(' L')} Z`
      : '';
  const tTicks = spanMs > 80 * 86400000 ? monthTicks(t0, t1) : evenTicks(t0, t1, spanMs > 8 * 86400000 ? 6 : 5);
  const fmtTime = (t: number) => {
    if (spanMs > 80 * 86400000) return fmtIst(t, { day: 'numeric', month: 'short' });
    if (spanMs > 2 * 86400000) {
      return fmtIst(t, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    }
    return fmtIst(t, { hour: '2-digit', minute: '2-digit', hour12: false });
  };
  const onMove = (ev: React.MouseEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const t = t0 + ((px - box.x0) / box.w) * (t1 - t0);
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < series.length; i++) {
      const d = Math.abs(series[i].t - t);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    setHoverI(best);
    setHoverPos({ x: ev.clientX, y: ev.clientY });
  };
  const nowX = xOfT(series[nowI].t);
  const selX = xOfT(hit.t);
  const showNow = nowInRange && nowX < box.x0 + box.w - 70;
  const barW = Math.max(1.6, Math.min(7, (box.w / Math.max(8, series.length)) * 0.9));
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="nt-svg"
      onMouseMove={onMove}
      onMouseLeave={() => {
        setHoverI(null);
        setHoverPos(null);
      }}
      onClick={() => hit && onSelectT?.(hit.t)}
    >
      <defs>
        <clipPath id="hydro-clip">
          <rect x={box.x0} y={box.y0} width={box.w} height={box.h} />
        </clipPath>
      </defs>
      {stageScale.ticks.map((v) => {
        const y = yOf(v, stageScale.min, stageScale.max, box.y0, box.h);
        return (
          <g key={`s${v}`}>
            <line x1={box.x0} x2={box.x0 + box.w} y1={y} y2={y} className="nt-grid" />
            <text x={box.x0 - 6} y={y + 4} className="nt-axis" textAnchor="end">
              {fmtTick(v, stageScale.step)}
            </text>
          </g>
        );
      })}
      <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
      {qScale.ticks.map((v) => (
        <text
          key={`q${v}`}
          x={box.x0 + box.w + 6}
          y={yOf(v, qScale.min, qScale.max, box.y0, box.h) + 4}
          className="nt-axis nt-axis-q"
        >
          {fmtTick(v, qScale.step)}
        </text>
      ))}
      <g clipPath="url(#hydro-clip)">
        {series.map((p, i) => {
          if (p.rain <= 0.02) return null;
          const hh = (p.rain / rainMax) * box.h * 0.88;
          return (
            <rect key={`r${i}`} x={xOfT(p.t) - barW / 2} y={box.y0} width={barW} height={hh} className="nt-rain-bar" />
          );
        })}
        {band ? <path d={band} className="nt-pband" /> : null}
        <line x1={box.x0} x2={box.x0 + box.w} y1={yOf(watch_m, stageScale.min, stageScale.max, box.y0, box.h)} y2={yOf(watch_m, stageScale.min, stageScale.max, box.y0, box.h)} className="nt-watch" />
        <line x1={box.x0} x2={box.x0 + box.w} y1={yOf(warning_m, stageScale.min, stageScale.max, box.y0, box.h)} y2={yOf(warning_m, stageScale.min, stageScale.max, box.y0, box.h)} className="nt-warn" />
        <line x1={box.x0} x2={box.x0 + box.w} y1={yOf(danger_m, stageScale.min, stageScale.max, box.y0, box.h)} y2={yOf(danger_m, stageScale.min, stageScale.max, box.y0, box.h)} className="nt-dang" />
        <path d={line(hist, (p) => p.q, qScale.min, qScale.max)} className="nt-qobs" />
        {join.length > 1 ? <path d={line(join, (p) => p.q, qScale.min, qScale.max)} className="nt-q24" /> : null}
        <path d={line(hist, (p) => p.stage, stageScale.min, stageScale.max)} className="nt-wl" />
        {join.length > 1 ? <path d={line(join, (p) => p.stage, stageScale.min, stageScale.max)} className="nt-q24" /> : null}
        {showNow ? <line x1={nowX} x2={nowX} y1={box.y0} y2={box.y0 + box.h} className="nt-now" /> : null}
        {hoverI != null ? (
          <>
            <line x1={selX} x2={selX} y1={box.y0} y2={box.y0 + box.h} className="nt-cursor" />
            <circle cx={selX} cy={yOf(hit.stage, stageScale.min, stageScale.max, box.y0, box.h)} r="4" className="nt-hover-dot" />
            <circle cx={selX} cy={yOf(hit.q, qScale.min, qScale.max, box.y0, box.h)} r="3.5" className="nt-hover-dot-q" />
          </>
        ) : null}
      </g>
      {showNow ? (
        <text x={nowX + 5} y={box.y0 + 12} className="nt-now-lab" textAnchor="start">
          NOW
        </text>
      ) : null}
      {tTicks.map((t, i) => (
        <text
          key={`${t}-${i}`}
          x={xOfT(t)}
          y={box.y0 + box.h + 16}
          className="nt-axis"
          textAnchor={i === 0 ? 'start' : i === tTicks.length - 1 ? 'end' : 'middle'}
        >
          {fmtTime(t)}
        </text>
      ))}
    </svg>
  );
}

export const PimpalgaonHydrograph: React.FC<Props> = ({
  series,
  chainageM,
  minCh,
  maxCh,
  nStations,
  watch_m,
  warning_m,
  danger_m,
  window,
  windows,
  onWindow,
  selectedT,
  onSelectT,
  asOfT
}) => {
  const [hoverI, setHoverI] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);

  const now = asOfT ?? Date.now();
  const stats = useMemo(() => {
    if (!series.length) return null;
    const stages = series.map((p) => p.stage);
    const qs = series.map((p) => p.q);
    const rains = series.map((p) => p.rain);
    const dataMin = Math.min(...stages);
    const dataMax = Math.max(...stages);
    const sMin = asOfT
      ? dataMin - Math.max(0.25, (dataMax - dataMin) * 0.35)
      : Math.min(dataMin, watch_m) - 0.35;
    const sMax = asOfT
      ? dataMax + Math.max(0.25, (dataMax - dataMin) * 0.35)
      : Math.max(dataMax, danger_m, warning_m) + 0.45;
    const qMax = Math.max(0.5, ...qs, ...series.map((p) => p.qHi)) * 1.15;
    const rainMax = Math.max(0.8, ...rains, 0.4) * 1.08;
    let peakI = 0;
    for (let i = 1; i < series.length; i++) if (series[i].q > series[peakI].q) peakI = i;
    let stageI = 0;
    for (let i = 1; i < series.length; i++) if (series[i].stage > series[stageI].stage) stageI = i;
    const rainTotal = rains.reduce((a, b) => a + b, 0);
    // Each point stands for the time up to the next one: the history is daily, the forecast hourly
    const hoursOver = (th: number) => series.reduce(
      (h, p, i) => h + (p.stage >= th ? (i + 1 < series.length ? (series[i + 1].t - p.t) / 3600000 : 0) : 0), 0);
    return {
      sMin,
      sMax,
      qMax,
      rainMax,
      peakQ: series[peakI].q,
      peakOn: series[peakI].t,
      peakStage: series[stageI].stage,
      rainTotal,
      aboveWatch: hoursOver(watch_m),
      aboveWarn: hoursOver(warning_m),
      aboveDang: hoursOver(danger_m)
    };
  }, [series, watch_m, warning_m, danger_m, asOfT]);

  const km0 = (minCh / 1000).toFixed(1);
  const km1 = (maxCh / 1000).toFixed(1);
  const subtitle = `${km0}–${km1} km · CH ${formatChainage(chainageM)} · ${nStations} chainages`;

  if (!series.length || !stats) {
    return (
      <ChartPanel title="Hydrograph (discharge + river stage + rainfall)" subtitle={subtitle}>
        <p className="nt-at nt-at-idle">Waiting for time series…</p>
      </ChartPanel>
    );
  }

  const { sMin, sMax, qMax, rainMax } = stats;
  const t0 = series[0].t;
  const t1 = series[series.length - 1].t;
  const spanMs = Math.max(1, t1 - t0);
  const hit = series[hoverI ?? 0];
  const xCaption =
    spanMs > 80 * 86400000
      ? `Local time — ${fmtIst(t0, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmtIst(t1, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : 'Local time (IST)';

  return (
    <ChartPanel
      className="nt-card-hydro"
      title="Hydrograph (discharge + river stage + rainfall)"
      subtitle={subtitle}
      extra={
        <label className="nt-hydro-win">
          Window
          <select value={window.id} onChange={(e) => onWindow(e.target.value)} aria-label="Hydrograph window">
            {windows.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>
        </label>
      }
    >
      <p className="nt-hydro-note">
        {nStations} chainages ({km0} km – {km1} km) · {window.label}
        {asOfT ? ` · at ${fmtIst(asOfT, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} IST` : ''}
      </p>
      <div className="nt-hstats">
        <div className="nt-hstat">
          <span>Peak discharge</span>
          <b>{stats.peakQ.toFixed(1)} m³/s</b>
        </div>
        <div className="nt-hstat">
          <span>Peak on</span>
          <b>
            {fmtIst(stats.peakOn, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: true
            })}
          </b>
        </div>
        <div className="nt-hstat">
          <span>Peak river stage</span>
          <b>{stats.peakStage.toFixed(3)} m WSE</b>
        </div>
        <div className="nt-hstat">
          <span>Rain in window</span>
          <b>{stats.rainTotal.toFixed(1)} mm</b>
        </div>
        <div className="nt-hstat">
          <span>above watch</span>
          <b>{stats.aboveWatch.toFixed(0)} h</b>
        </div>
        <div className="nt-hstat">
          <span>above warning</span>
          <b>{stats.aboveWarn.toFixed(0)} h</b>
        </div>
        <div className="nt-hstat">
          <span>above danger</span>
          <b>{stats.aboveDang.toFixed(0)} h</b>
        </div>
      </div>
      {hoverI != null && hit && hoverPos ? (
        <ChartHoverTip x={hoverPos.x} y={hoverPos.y}>
          <b>{fmtIst(hit.t, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}</b>
          <span className="nt-tip-row"><i className="lg-wl" /> Stage observed: {hit.stage.toFixed(2)} m</span>
          <span className="nt-tip-row"><i className="lg-watch" /> Watch level: {watch_m.toFixed(2)} m</span>
          <span className="nt-tip-row"><i className="lg-warn" /> Warning level: {warning_m.toFixed(2)} m</span>
          <span className="nt-tip-row"><i className="lg-dang" /> Danger level: {danger_m.toFixed(2)} m</span>
          <span className="nt-tip-row"><i className="lg-qobs" /> Discharge: {hit.q.toFixed(2)} m³/s</span>
          <span className="nt-tip-row"><i className="lg-rain" /> Rain: {hit.rain.toFixed(2)} mm</span>
        </ChartHoverTip>
      ) : null}
      <PlotFrame yLeft="River stage (m WSE)" yRight="Discharge (m³/s)" xLabel={xCaption}>
        <HydroSvg
          series={series}
          sMin={sMin}
          sMax={sMax}
          qMax={qMax}
          rainMax={rainMax}
          watch_m={watch_m}
          warning_m={warning_m}
          danger_m={danger_m}
          now={now}
          hoverI={hoverI}
          setHoverI={setHoverI}
          setHoverPos={setHoverPos}
          selectedT={selectedT}
          onSelectT={onSelectT}
        />
      </PlotFrame>
      <div className="nt-legend nt-legend-hydro">
        <i className="lg-wl" /> Stage observed
        <i className="lg-band" /> Stage forecast (P10–P90)
        <i className="lg-qobs" /> Discharge (m³/s)
        <i className="lg-rain" /> Rain mm (bars from top)
        <i className="lg-watch" /> Watch
        <i className="lg-warn" /> Warning
        <i className="lg-dang" /> Danger
      </div>
    </ChartPanel>
  );
};
