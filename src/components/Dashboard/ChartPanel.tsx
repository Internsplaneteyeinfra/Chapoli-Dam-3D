import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2 } from 'lucide-react';

interface ChartPanelProps {
  title: string;
  subtitle?: string;
  extra?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export const ChartPanel: React.FC<ChartPanelProps> = ({ title, subtitle, extra, className, children }) => {
  const [size, setSize] = useState<'normal' | 'full'>('normal');

  useEffect(() => {
    if (size !== 'full') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSize('normal');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [size]);

  return (
    <section className={`nt-card${size === 'full' ? ' nt-card-full' : ''}${className ? ` ${className}` : ''}`}>
      <div className="nt-card-head">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        <div className="nt-card-tools">
          {extra}
          <button
            type="button"
            className={size === 'full' ? 'on' : ''}
            title={size === 'full' ? 'Exit full screen' : 'Maximize graph'}
            aria-label={size === 'full' ? 'Exit full screen' : 'Maximize graph'}
            onClick={() => setSize(size === 'full' ? 'normal' : 'full')}
          >
            {size === 'full' ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>
      <div className="nt-card-body">{children}</div>
    </section>
  );
};

const PlotSizeCtx = createContext({ w: 800, h: 240 });

export function usePlotSize() {
  return useContext(PlotSizeCtx);
}

export function niceScale(min: number, max: number, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 1], step: 1 };
  if (min === max) return { min, max: min + 1, ticks: [min, min + 1], step: 1 };
  if (min > max) {
    const t = min;
    min = max;
    max = t;
  }
  const span = max - min;
  const raw = span / Math.max(1, count);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const err = raw / pow;
  const step = err <= 1.5 ? pow : err <= 3 ? 2 * pow : err <= 7 ? 5 * pow : 10 * pow;
  const nmin = Math.floor(min / step) * step;
  const nmax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = nmin; v <= nmax + step * 0.01; v += step) ticks.push(Number(v.toFixed(8)));
  return { min: nmin, max: nmax, ticks, step };
}

export function fmtTick(v: number, step = 1) {
  const a = Math.abs(step);
  if (a >= 1) return v.toFixed(0);
  if (a >= 0.1) return v.toFixed(1);
  return v.toFixed(2);
}

export const PlotFrame: React.FC<{
  yLeft?: string;
  yRight?: string;
  xLabel?: string;
  children: React.ReactNode;
}> = ({ yLeft, yRight, xLabel, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 240 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(40, Math.round(el.clientWidth));
      const h = Math.max(40, Math.round(el.clientHeight));
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="nt-plot">
      <span className="nt-y-title nt-y-left">{yLeft ?? ''}</span>
      <div className="nt-plot-svg" ref={ref}>
        <PlotSizeCtx.Provider value={size}>{children}</PlotSizeCtx.Provider>
      </div>
      <span className="nt-y-title nt-y-right">{yRight ?? ''}</span>
      <span className="nt-x-title">{xLabel ?? ''}</span>
    </div>
  );
};

interface ChartHoverTipProps {
  x: number;
  y: number;
  children: React.ReactNode;
}

export const ChartHoverTip: React.FC<ChartHoverTipProps> = ({ x, y, children }) => {
  const width = 260;
  const flip = x > window.innerWidth - width - 24;
  const left = flip ? Math.max(8, x - width - 14) : x + 16;
  const top = Math.min(Math.max(8, y + 12), window.innerHeight - 140);
  return createPortal(
    <div className="nt-mouse-tip" style={{ left, top }} role="tooltip">
      {children}
    </div>,
    document.body
  );
};
