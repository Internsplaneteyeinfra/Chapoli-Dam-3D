import React, { useMemo, useState } from 'react';
import { formatChainage, type ChainageStation } from '../../utils/chainageProfile';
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
  const box: ChartBox = { x0: 48, y0: 8, w: Math.max(40, W - 60), h: Math.max(40, H - 30) };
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
}

export const PimpalgaonChainageCharts: React.FC<PimpalgaonChainageChartsProps> = ({
  stations,
  waterLevel,
  totalQ: _totalQ,
  rainNowMmH = 0,
  loading,
  cursorM = null,
  onCursor
}) => {
  const [hoverCh, setHoverCh] = useState<number | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [hoverSrc, setHoverSrc] = useState<'q' | 'stage' | null>(null);
  const ch0 = stations[0]?.chainage_m ?? 0;
  const ch1 = stations[stations.length - 1]?.chainage_m ?? 1;

  const qVals = stations.map((s) => s.q_m3s);
  const q24s = stations.map((s) => s.q24_m3s ?? s.q_m3s);
  const q72s = stations.map((s) => s.q72_m3s ?? s.q_m3s);
  const qMax = Math.max(0.4, ...qVals, ...q24s, ...q72s) * 1.12;
  const rainMax = Math.max(0.2, rainNowMmH * 2, 0.2);

  const beds = stations.map((s) => s.bed_m).filter((e): e is number => e != null);
  const banks = stations.map((s) => s.danger_m).filter((e): e is number => e != null);
  const stages = stations.map((s) => s.stage_m).filter((e): e is number => e != null);
  const zMax = Math.max(...banks, ...stages, waterLevel) + 1.6;
  const zMin = Math.min(...beds, ...stages, waterLevel - 8) - 1.2;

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
  const chTicks = ticks(ch0, ch1, 5);

  const bed = hover?.bed_m;
  const stage = hover?.stage_m ?? waterLevel;
  const depth = hover?.depth_m ?? 0;
  const bank = hover?.danger_m;
  const freeboard = bank != null ? bank - stage : null;

  return (
    <div className="nt-charts">
      <ChartPanel
        title="Discharge at every chainage (10 m)"
        subtitle={`All locations (dam → NH61) · CH ${formatChainage(hover?.chainage_m ?? cursorM ?? 0)}`}
        extra={<span className="nt-live-pill">{loading ? 'LOADING' : 'LIVE'}</span>}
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
            Rain {rainNowMmH.toFixed(2)} mm/h
          </ChartHoverTip>
        ) : null}
        <PlotFrame yLeft="Discharge (m³/s)" xLabel="Chainage (km + m)">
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
              const qNow = poly(stations, box, ch0, ch1, (s) => s.q_m3s, qScale.min, qScale.max);
              const q24 = poly(stations, box, ch0, ch1, (s) => s.q24_m3s ?? s.q_m3s, qScale.min, qScale.max);
              const q72 = poly(stations, box, ch0, ch1, (s) => s.q72_m3s ?? s.q_m3s, qScale.min, qScale.max);
              const qFill = qNow
                ? `${qNow} L${xOf(ch1, ch0, ch1, box).toFixed(1)},${yOf(qScale.min, qScale.min, qScale.max, box).toFixed(1)} L${xOf(ch0, ch0, ch1, box).toFixed(1)},${yOf(qScale.min, qScale.min, qScale.max, box).toFixed(1)} Z`
                : '';
              const rainY = yOf(rainNowMmH, 0, rainMax, box);
              const cx = hover ? xOf(hover.chainage_m, ch0, ch1, box) : 0;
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
                  <rect x={box.x0} y={box.y0} width={box.w} height={box.h} className="nt-frame" />
                  {qFill ? <path d={qFill} className="nt-qnow-fill" /> : null}
                  <path d={q24} className="nt-q24" />
                  <path d={q72} className="nt-q72" />
                  <path d={qNow} className="nt-qnow" />
                  <line x1={box.x0} x2={box.x0 + box.w} y1={rainY} y2={rainY} className="nt-rain" />
                  {chTicks.map((ch, i) => (
                    <text
                      key={ch}
                      x={xOf(ch, ch0, ch1, box)}
                      y={H - 8}
                      className="nt-axis"
                      textAnchor={i === 0 ? 'start' : i === chTicks.length - 1 ? 'end' : 'middle'}
                    >
                      {formatChainage(ch)}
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
      </ChartPanel>

      <ChartPanel
        title="River stage (water level)"
        subtitle={`All locations (dam → NH61) · CH ${formatChainage(hover?.chainage_m ?? cursorM ?? 0)}`}
      >
        <div className="nt-legend">
          <i className="lg-wl" /> Water level now
          <i className="lg-bed" /> River bed
          <i className="lg-watch" /> Watch
          <i className="lg-warn" /> Warning
          <i className="lg-dang" /> Danger
          <i className="lg-bank" /> Bank crest
        </div>
        {hoverSrc === 'stage' && hoverCh != null && hover && hoverPos ? (
          <ChartHoverTip x={hoverPos.x} y={hoverPos.y}>
            <b>CH {formatChainage(hover.chainage_m)}</b>
            Water level {stage.toFixed(2)} m
            <br />
            River bed {bed != null ? `${bed.toFixed(2)} m` : '—'}
            <br />
            Depth {depth.toFixed(2)} m
            <br />
            Bank {bank != null ? `${bank.toFixed(2)} m` : '—'}
            <br />
            Freeboard {freeboard != null ? `${freeboard.toFixed(2)} m` : '—'}
          </ChartHoverTip>
        ) : null}
        <p className="nt-at">
          At CH {formatChainage(hover?.chainage_m ?? cursorM ?? 0)}:{' '}
          <b className="c-wl">Water level {stage.toFixed(2)} m</b>{' '}
          <b className="c-bed">River bed {bed != null ? `${bed.toFixed(2)} m` : '—'}</b>{' '}
          <b className="c-bank">Bank crest {bank != null ? `${bank.toFixed(2)} m` : '—'}</b>{' '}
          freeboard {freeboard != null ? `${freeboard.toFixed(2)} m` : '—'}
        </p>
        <PlotFrame yLeft="Level (m MSL)" xLabel="Chainage (km + m)">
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
              const bedP = poly(stations, box, ch0, ch1, (s) => s.bed_m, zScale.min, zScale.max);
              const waterP = poly(stations, box, ch0, ch1, (s) => s.stage_m ?? waterLevel, zScale.min, zScale.max);
              const watchP = poly(stations, box, ch0, ch1, (s) => (s.danger_m ?? 0) - 2.2, zScale.min, zScale.max);
              const warnP = poly(stations, box, ch0, ch1, (s) => (s.danger_m ?? 0) - 1.2, zScale.min, zScale.max);
              const dangP = poly(stations, box, ch0, ch1, (s) => (s.danger_m ?? 0) - 0.45, zScale.min, zScale.max);
              const bankP = poly(stations, box, ch0, ch1, (s) => s.danger_m, zScale.min, zScale.max);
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
                      {formatChainage(ch)}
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
