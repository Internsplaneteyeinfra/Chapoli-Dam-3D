import React, { useEffect, useState } from 'react';
import { fetchRiverMeta, fetchRiverState, stationRange, type RiverMeta, type RiverState } from '../../utils/nadiRiver';
import { ChartHoverTip, ChartPanel, PlotFrame, fmtTick, niceScale } from './ChartPanel';
import { ChainSvg } from './PimpalgaonChainageCharts';

interface Props {
  /** Kilometre stretch chosen on the board; below zero means the whole river */
  segment: number;
  /** Historic moment; empty for live */
  at?: string;
  cursorM: number;
  onCursor: (m: number) => void;
}

const f2 = (v: number) => v.toFixed(2);

export const PimpalgaonRiverStage: React.FC<Props> = ({ segment, at, cursorM, onCursor }) => {
  const [data, setData] = useState<{ at: string; meta: RiverMeta; state: RiverState } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const key = at ?? '';

  useEffect(() => setZoom(null), [segment]);

  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      try {
        const [meta, state] = await Promise.all([fetchRiverMeta(), fetchRiverState(at)]);
        if (cancelled) return;
        setData({ at: key, meta, state });
        setError(null);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'NadiTwin did not answer');
      }
    };
    void pull();
    // Live levels are read again every minute, as on NadiTwin's page
    const timer = at ? 0 : window.setInterval(pull, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [at, key]);

  const shown = data && data.at === key ? data : null;
  if (!shown || !shown.state.live) {
    return (
      <ChartPanel title="River stage (water level)" className="nt-river-card">
        <p className="nt-at-idle">
          {shown ? 'NadiTwin has no Open-Meteo data right now, so no water level is shown.' : error ?? 'Reading the water levels…'}
        </p>
      </ChartPanel>
    );
  }

  const { meta, state } = shown;
  const { i0, i1, cell } = stationRange(meta, segment);
  const km = meta.chainageKm;
  const danger = (i: number) => meta.crest[i] - meta.freeboard;
  const stretchStage = state.wse.slice(i0, i1 + 1);
  const stretchDepth = stretchStage.map((v, i) => v - meta.bed[i0 + i]);

  const tiles: [string, string][] = [
    [at ? 'River stage (water level)' : 'River stage now (water level)', `${f2(state.wse[cell])} m WSE`],
    ['Water depth', `${f2(state.wse[cell] - meta.bed[cell])} m`],
    ['Danger level', `${f2(danger(cell))} m WSE`],
    ['Water can rise before danger', `${f2(danger(cell) - state.wse[cell])} m`],
    ['Stage range in this stretch', `${f2(Math.min(...stretchStage))} – ${f2(Math.max(...stretchStage))} m WSE`],
    ['Depth range in this stretch', `${f2(Math.min(...stretchDepth))} – ${f2(Math.max(...stretchDepth))} m`]
  ];

  const km0 = zoom?.[0] ?? km[i0];
  const km1 = zoom?.[1] ?? km[i1];
  const view: number[] = [];
  for (let i = i0; i <= i1; i++) if (km[i] >= km0 - 1e-6 && km[i] <= km1 + 1e-6) view.push(i);
  // The whole river is 1,985 stations; every third one is enough for a line this wide
  const step = Math.max(1, Math.floor(view.length / 500));
  const drawn = view.filter((_, k) => k % step === 0 || k === view.length - 1);
  const scale = niceScale(
    Math.min(...drawn.map((i) => meta.bed[i])) - 1,
    Math.max(...drawn.map((i) => Math.max(meta.crest[i], state.wse[i]))) + 1,
    5
  );

  const series = [
    { id: 'wl', label: at ? 'River stage' : 'River stage now', value: (i: number) => state.wse[i] },
    { id: 'bed', label: 'River bed', value: (i: number) => meta.bed[i] },
    { id: 'watch', label: 'Watch level', value: (i: number) => danger(i) - meta.zoneWatch },
    { id: 'warn', label: 'Warning level', value: (i: number) => danger(i) - meta.zoneWarning },
    { id: 'dang', label: 'Danger level', value: danger },
    { id: 'bank', label: 'Bank crest', value: (i: number) => meta.crest[i] }
  ];

  let cursorI = -1;
  if (cursorM / 1000 >= km0 - 1e-6 && cursorM / 1000 <= km1 + 1e-6) {
    for (const i of view) if (cursorI < 0 || Math.abs(km[i] * 1000 - cursorM) < Math.abs(km[cursorI] * 1000 - cursorM)) cursorI = i;
  }
  const marked = hover && hover.i >= i0 && hover.i <= i1 ? hover.i : cursorI;

  return (
    <ChartPanel
      className="nt-river-card"
      title="River stage (water level)"
      subtitle={`${meta.chainageLabel[i0]} – ${meta.chainageLabel[i1]}${segment < 0 ? ' · whole river' : ''}`}
      extra={zoom ? <button type="button" className="nt-zoom-reset" onClick={() => setZoom(null)}>Reset zoom</button> : null}
    >
      <div className="nt-stage-stats">
        {tiles.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <p className="nt-hydro-note">
        First four values at the {segment < 0 ? 'middle of the river' : 'middle of this stretch'}, chainage {meta.chainageLabel[cell]}.
      </p>
      {hover && marked === hover.i ? (
        <ChartHoverTip x={hover.x} y={hover.y}>
          <b>{meta.chainageLabel[hover.i]}</b>
          {series.map((s) => (
            <span className="nt-tip-row" key={s.id}>
              <i className={`lg-${s.id}`} /> {s.label}: {f2(s.value(hover.i))} m WSE
            </span>
          ))}
        </ChartHoverTip>
      ) : null}
      <PlotFrame yLeft="Level (m WSE)" xLabel="Chainage (km)">
        <ChainSvg
          onPick={(px, box, client) => {
            const x = km0 + ((px - box.x0) / box.w) * (km1 - km0);
            if (x < km0 || x > km1) return setHover(null);
            let best = view[0];
            for (const i of view) if (Math.abs(km[i] - x) < Math.abs(km[best] - x)) best = i;
            setHover({ i: best, ...client });
          }}
          onLeave={() => setHover(null)}
          onClick={() => hover && onCursor(km[hover.i] * 1000)}
          onZoom={(from, to) => {
            const a = km0 + Math.max(0, from) * (km1 - km0);
            const b = km0 + Math.min(1, to) * (km1 - km0);
            if (b - a >= 0.1) setZoom([a, b]);
          }}
          onReset={() => setZoom(null)}
        >
          {({ H, box }) => {
            const x = (i: number) => box.x0 + ((km[i] - km0) / Math.max(1e-6, km1 - km0)) * box.w;
            const y = (v: number) => box.y0 + box.h - ((v - scale.min) / (scale.max - scale.min)) * box.h;
            const path = (value: (i: number) => number) =>
              drawn.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(value(i)).toFixed(1)}`).join(' ');
            const floor = box.y0 + box.h;
            return (
              <>
                {scale.ticks.map((v) => (
                  <g key={v}>
                    <line x1={box.x0} x2={box.x0 + box.w} y1={y(v)} y2={y(v)} className="nt-grid" />
                    <text x={box.x0 - 6} y={y(v) + 4} className="nt-axis" textAnchor="end">{fmtTick(v, scale.step)}</text>
                  </g>
                ))}
                <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
                <path
                  d={`${path((i) => meta.bed[i])} L${x(drawn[drawn.length - 1]).toFixed(1)},${floor} L${x(drawn[0]).toFixed(1)},${floor} Z`}
                  className="nt-bed-fill"
                />
                {[...series].reverse().map((s) => <path key={s.id} d={path(s.value)} className={`nt-${s.id}`} />)}
                {Array.from({ length: 7 }, (_, t) => (
                  <text
                    key={t}
                    x={box.x0 + (box.w * t) / 6}
                    y={H - 8}
                    className="nt-axis"
                    textAnchor={t === 0 ? 'start' : t === 6 ? 'end' : 'middle'}
                  >
                    {(km0 + ((km1 - km0) * t) / 6).toFixed(3)}
                  </text>
                ))}
                {marked >= 0 ? (
                  <>
                    <line x1={x(marked)} x2={x(marked)} y1={box.y0} y2={floor} className="nt-cursor" />
                    <circle cx={x(marked)} cy={y(state.wse[marked])} r="4.5" className="nt-hover-dot" />
                  </>
                ) : null}
              </>
            );
          }}
        </ChainSvg>
      </PlotFrame>
      <div className="nt-legend">
        <i className="lg-wl" /> River stage = water surface
        <i className="lg-bed" /> River bed (from depth KML)
        <i className="lg-watch" /> Watch
        <i className="lg-warn" /> Warning
        <i className="lg-dang" /> Danger (bank crest − {meta.freeboard} m)
        <i className="lg-bank" /> Bank crest
      </div>
      <p className="nt-hydro-note">
        Stage is the water surface elevation in metres (m WSE). Water depth = stage − bed. The forecast of the stage is in the hydrograph below.
      </p>
    </ChartPanel>
  );
};
