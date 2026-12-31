import React, { useEffect, useState } from 'react';
import type { HydroWindow } from '../../utils/basinLive';
import { fetchHydro, fetchRiverMeta, stationRange, type Hydro } from '../../utils/nadiRiver';
import { ChartHoverTip, ChartPanel, PlotFrame, fmtTick, niceScale, usePlotSize } from './ChartPanel';

interface Props {
  /** Kilometre stretch chosen on the board; below zero means the whole river */
  segment: number;
  /** Historic moment; empty for live */
  at?: string;
  window: HydroWindow;
  windows: HydroWindow[];
  onWindow: (id: string) => void;
  /** First and last time on show */
  onRange?: (range: [number, number] | null) => void;
}

const ist = (t: number, opts: Intl.DateTimeFormatOptions) =>
  new Date(t).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', ...opts });
const dayLabel = (t: number) => ist(t, { day: 'numeric', month: 'short' });
const hourLabel = (t: number) => `${dayLabel(t)} ${ist(t, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
const hours = (v: number) => (v >= 48 ? `${v} h (${(v / 24).toFixed(1)} days)` : `${v} h`);

/** Line with a break wherever a value is missing */
function path(values: (number | null)[], x: (i: number) => number, y: (v: number) => number): string {
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v == null) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
    open = true;
  });
  return d;
}

function Plot({
  h,
  timeLabel,
  hover,
  onHover
}: {
  h: Hydro;
  timeLabel: (t: number) => string;
  hover: number | null;
  onHover: (v: { i: number; x: number; y: number } | null) => void;
}) {
  const { w: W, h: H } = usePlotSize();
  // On a phone the rain scale is left out to give the graph the width; the hover card still gives rain in mm
  const narrow = W < 440;
  const box = { x0: narrow ? 42 : 52, y0: 10, w: Math.max(40, W - (narrow ? 78 : 142)), h: Math.max(40, H - 34) };
  const t0 = h.t[0];
  const t1 = h.t[h.t.length - 1];
  const x = (i: number) => box.x0 + ((h.t[i] - t0) / Math.max(1, t1 - t0)) * box.w;

  const levels = [h.levels.watch, h.levels.warning, h.levels.danger];
  const present = (a: (number | null)[]) => a.filter((v): v is number => v != null);
  const stages = [...present(h.stage), ...present(h.stageLo), ...present(h.stageHi), ...levels];
  const sc = niceScale(Math.min(...stages) - 0.2, Math.max(...stages) + 0.2, 5);
  const qc = niceScale(0, Math.max(0.5, ...present(h.q)) * 1.1, 4);
  const rainMax = Math.max(1, ...present(h.rain)) * 3;
  const place = (min: number, max: number) => (v: number) => box.y0 + box.h - ((v - min) / (max - min)) * box.h;
  const ys = place(sc.min, sc.max);
  const yq = place(qc.min, qc.max);

  const n = h.nObserved;
  const past = (a: (number | null)[]) => a.map((v, i) => (i < n ? v : null));
  const future = (a: (number | null)[]) => a.map((v, i) => (i < n ? null : v));
  const band: number[] = [];
  for (let i = n; i < h.t.length; i++) if (h.stageLo[i] != null && h.stageHi[i] != null) band.push(i);
  const barW = Math.max(1, Math.min(8, (box.w / h.t.length) * 0.9));
  // A short window has only a few points, so each one is marked
  const dots = h.t.length <= 60;
  // Time labels sit on real data points, evenly spread
  const nTicks = Math.max(1, Math.min(10, Math.floor(box.w / 130), h.t.length - 1));
  const ticks = Array.from({ length: nTicks + 1 }, (_, k) => Math.round((k * (h.t.length - 1)) / nTicks));

  const move = (ev: React.MouseEvent<SVGSVGElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const t = t0 + ((((ev.clientX - r.left) / r.width) * W - box.x0) / box.w) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < h.t.length; i++) if (Math.abs(h.t[i] - t) < Math.abs(h.t[best] - t)) best = i;
    onHover({ i: best, x: ev.clientX, y: ev.clientY });
  };

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="nt-svg" onMouseMove={move} onMouseLeave={() => onHover(null)}>
      {sc.ticks.map((v) => (
        <g key={`s${v}`}>
          <line x1={box.x0} x2={box.x0 + box.w} y1={ys(v)} y2={ys(v)} className="nt-grid" />
          <text x={box.x0 - 6} y={ys(v) + 4} className="nt-axis" textAnchor="end">{fmtTick(v, sc.step)}</text>
        </g>
      ))}
      <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
      {qc.ticks.map((v) => (
        <text key={`q${v}`} x={box.x0 + box.w + 6} y={yq(v) + 4} className="nt-axis nt-axis-q">{fmtTick(v, qc.step)}</text>
      ))}
      {(narrow ? [] : [0, rainMax / 3]).map((v) => (
        <text key={`r${v}`} x={box.x0 + box.w + 44} y={box.y0 + (v / rainMax) * box.h + 4} className="nt-axis-r">
          {fmtTick(v, rainMax / 3)} mm
        </text>
      ))}
      {h.rain.map((v, i) =>
        v != null && v > 0 ? (
          <rect key={`b${i}`} x={x(i) - barW / 2} y={box.y0} width={barW} height={(v / rainMax) * box.h} className="nt-rain-bar" />
        ) : null
      )}
      {band.length > 1 ? (
        <path
          className="nt-fcband"
          d={`M${band.map((i) => `${x(i).toFixed(1)},${ys(h.stageHi[i]!).toFixed(1)}`).join(' L')} L${[...band]
            .reverse()
            .map((i) => `${x(i).toFixed(1)},${ys(h.stageLo[i]!).toFixed(1)}`)
            .join(' L')} Z`}
        />
      ) : null}
      {(['watch', 'warn', 'dang'] as const).map((id, k) => (
        <line key={id} x1={box.x0} x2={box.x0 + box.w} y1={ys(levels[k])} y2={ys(levels[k])} className={`nt-${id}`} />
      ))}
      <path d={path(past(h.q), x, yq)} className="nt-qobs" />
      <path d={path(future(h.q), x, yq)} className="nt-qobs nt-qfc" />
      <path d={path(past(h.stage), x, ys)} className="nt-wl" />
      <path d={path(future(h.stage), x, ys)} className="nt-fc" />
      {dots
        ? h.t.map((_, i) => (
            <g key={`d${i}`}>
              {h.q[i] != null ? <circle cx={x(i)} cy={yq(h.q[i]!)} r="2.6" className="nt-dot-q" /> : null}
              {i < n && h.stage[i] != null ? <circle cx={x(i)} cy={ys(h.stage[i]!)} r="2.6" className="nt-dot-wl" /> : null}
            </g>
          ))
        : null}
      {h.t.length > n && n > 0 ? (
        <>
          <line x1={x(n - 1)} x2={x(n - 1)} y1={box.y0} y2={box.y0 + box.h} className="nt-now" />
          <text x={x(n - 1) + 5} y={box.y0 + box.h - 6} className="nt-now-lab">forecast →</text>
        </>
      ) : null}
      {hover != null ? (
        <>
          <line x1={x(hover)} x2={x(hover)} y1={box.y0} y2={box.y0 + box.h} className="nt-cursor" />
          {h.stage[hover] != null ? <circle cx={x(hover)} cy={ys(h.stage[hover]!)} r="4.5" className="nt-hover-dot" /> : null}
          {h.q[hover] != null ? <circle cx={x(hover)} cy={yq(h.q[hover]!)} r="4" className="nt-hover-dot-q" /> : null}
        </>
      ) : null}
      {ticks.map((i, k) => (
        <text
          key={`t${i}`}
          x={x(i)}
          y={box.y0 + box.h + 18}
          className="nt-axis"
          textAnchor={k === 0 ? 'start' : k === ticks.length - 1 ? 'end' : 'middle'}
        >
          {timeLabel(h.t[i])}
        </text>
      ))}
    </svg>
  );
}

export const PimpalgaonHydrograph: React.FC<Props> = ({ segment, at, window: win, windows, onWindow, onRange }) => {
  const key = `${win.id}|${segment}|${at ?? ''}`;
  const [data, setData] = useState<{ key: string; hydro: Hydro } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const pull = async () => {
      try {
        const meta = await fetchRiverMeta();
        const { i0, i1 } = stationRange(meta, segment);
        const hydro = await fetchHydro({ windowId: win.id, i0, i1, at });
        if (cancelled) return;
        setData({ key, hydro });
        setFailed(null);
      } catch (e) {
        if (!cancelled) setFailed({ key, message: e instanceof Error ? e.message : 'NadiTwin did not answer' });
      }
      // Live data is read again a minute after the last answer (long windows take a while to arrive)
      if (!cancelled && !at) timer = globalThis.window.setTimeout(pull, 60_000);
    };
    setHover(null);
    void pull();
    return () => {
      cancelled = true;
      globalThis.window.clearTimeout(timer);
    };
  }, [key, segment, at, win.id]);

  const h = data && data.key === key ? data.hydro : null;
  useEffect(() => {
    onRange?.(h?.t.length ? [h.t[0], h.t[h.t.length - 1]] : null);
  }, [h, onRange]);

  const select = (
    <label className="nt-hydro-win">
      Window
      <select value={win.id} onChange={(e) => onWindow(e.target.value)} aria-label="Hydrograph window">
        {windows.map((w) => (
          <option key={w.id} value={w.id}>{w.label}</option>
        ))}
      </select>
    </label>
  );
  const title = 'Hydrograph (discharge + river stage + rainfall)';

  if (!h || !h.t.length) {
    return (
      <ChartPanel title={title} className="nt-river-card nt-card-hydro" extra={select}>
        <p className="nt-at-idle">{failed?.key === key ? failed.message : 'Reading the time series…'}</p>
      </ChartPanel>
    );
  }

  const isYear = /^y\d{4}$/.test(win.id);
  const span = h.t[h.t.length - 1] - h.t[0];
  const timeLabel =
    span > 500 * 86400000
      ? (t: number) => ist(t, { month: 'short', year: 'numeric' })
      : h.daily || span > 31 * 86400000
        ? dayLabel
        : hourLabel;

  let peak = -1;
  h.q.forEach((v, i) => {
    if (v != null && (peak < 0 || v > h.q[peak]!)) peak = i;
  });
  const yearTiles: [string, string][] = h.year
    ? [
        [`Peak discharge ${h.year.year}`, peak < 0 ? '—' : `${h.q[peak]!.toFixed(2)} m³/s`],
        ['Peak on', peak < 0 ? '—' : ist(h.t[peak], { day: 'numeric', month: 'short', year: 'numeric' })],
        ['Peak river stage', `${h.year.peakStage} ${h.datum}`],
        ['Rain in the year', h.year.rainTotal == null ? '—' : `${h.year.rainTotal} mm`],
        ['Above watch level', hours(h.year.aboveWatch)],
        ['Above warning level', hours(h.year.aboveWarning)],
        ['Above danger level', hours(h.year.aboveDanger)]
      ]
    : [];

  const rows: [string, string, number | null, string][] = [];
  if (hover) {
    const i = hover.i;
    const forecast = i >= h.nObserved;
    if (forecast) {
      rows.push(['band', 'Stage P90', h.stageHi[i], 'm'], ['band', 'Stage P10', h.stageLo[i], 'm']);
      rows.push(['fc', 'Stage forecast median', h.stage[i], 'm']);
    } else rows.push(['wl', 'Stage observed', h.stage[i], 'm']);
    rows.push(
      ['watch', 'Watch level', h.levels.watch, 'm'],
      ['warn', 'Warning level', h.levels.warning, 'm'],
      ['dang', 'Danger level', h.levels.danger, 'm'],
      ['qobs', forecast ? 'Discharge forecast median' : 'Discharge observed', h.q[i], 'm³/s'],
      ['rain', 'Rain', h.rain[i], 'mm']
    );
  }

  return (
    <ChartPanel
      className="nt-river-card nt-card-hydro"
      title={title}
      subtitle={`${h.fromLabel} – ${h.toLabel} · ${h.nChainages} chainages`}
      extra={select}
    >
      <p className="nt-hydro-note">
        Average of {h.nChainages} chainages ({h.fromLabel} – {h.toLabel})
        {h.nUsed < h.nChainages ? ` · long window: ${h.nUsed} evenly spaced chainages used` : ''}
        {h.stepH > 1 && !h.daily ? ` · each point = peak of ${h.stepH} h` : ''} · forecast {h.fcHours} h · danger level varies{' '}
        {h.levels.minDanger}–{h.levels.maxDanger} m along the stretch
      </p>
      {h.dischargeError ? <p className="nt-hydro-note">Discharge is not shown: {h.dischargeError}</p> : null}
      {h.year && isYear ? (
        <>
          <div className="nt-hstats">
            {yearTiles.map(([label, value]) => (
              <div className="nt-hstat" key={label}>
                <span>{label}</span>
                <b>{value}</b>
              </div>
            ))}
          </div>
          <p className="nt-hydro-note">{h.year.complete ? 'Whole year' : '1 Jan → now'} · average of all chainages of this stretch</p>
        </>
      ) : null}
      {hover && h.t[hover.i] != null ? (
        <ChartHoverTip x={hover.x} y={hover.y}>
          <b>{h.daily ? dayLabel(h.t[hover.i]) : ist(h.t[hover.i], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</b>
          {rows.filter((r) => r[2] != null).map(([id, label, value, unit]) => (
            <span className="nt-tip-row" key={label}>
              <i className={`lg-${id}`} /> {label}: {value!.toFixed(2)} {unit}
            </span>
          ))}
        </ChartHoverTip>
      ) : null}
      <PlotFrame
        yLeft={`River stage (${h.datum})`}
        yRight="Discharge (m³/s) · Rain (mm)"
        xLabel={span > 0 && h.t.length > h.nObserved ? 'Time, IST (observed → | → forecast)' : 'Time, IST'}
      >
        <Plot h={h} timeLabel={timeLabel} hover={hover?.i ?? null} onHover={setHover} />
      </PlotFrame>
      <div className="nt-legend nt-legend-hydro">
        <i className="lg-wl" /> Stage observed
        <i className="lg-fc" /> Stage forecast median
        <i className="lg-band" /> P10–P90
        <i className="lg-qobs" /> Discharge (right axis)
        <i className="lg-rain" /> Rain mm (bars from top)
        <i className="lg-watch" /> Watch
        <i className="lg-warn" /> Warning
        <i className="lg-dang" /> Danger (crest − 0.8 m)
      </div>
    </ChartPanel>
  );
};
