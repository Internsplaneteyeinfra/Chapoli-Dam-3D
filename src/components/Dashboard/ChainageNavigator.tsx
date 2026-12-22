import React, { useEffect, useMemo, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ChainagePayload } from '../../types/chainage';
import {
  chainageIndexAt,
  formatChainage,
  type ChainageLandmark
} from '../../utils/chainageProfile';

interface ChainageNavigatorProps {
  payload: ChainagePayload;
  value: number;
  onChange: (m: number) => void;
  landmarks: ChainageLandmark[];
  nearbyName?: string | null;
  caption?: string | null;
  part?: 'top' | 'rail' | 'all';
}

export const ChainageNavigator: React.FC<ChainageNavigatorProps> = ({
  payload,
  value,
  onChange,
  landmarks,
  nearbyName,
  caption,
  part = 'all'
}) => {
  const min = payload.points[0]?.chainage_m ?? 0;
  const max = payload.points[payload.points.length - 1]?.chainage_m ?? 0;
  const step = payload.step_m || 10;
  const holdRef = useRef<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;

  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let m = 0; m <= max; m += 1000) out.push(m);
    if (out[out.length - 1] !== max) out.push(max);
    return out;
  }, [max]);

  const clamp = (m: number) => {
    const i = chainageIndexAt(payload, m);
    return payload.points[i].chainage_m;
  };

  const nudge = (dir: -1 | 1, stride = step) => {
    onChange(clamp(valueRef.current + dir * stride));
  };

  const startHold = (dir: -1 | 1) => {
    nudge(dir);
    if (holdRef.current) window.clearInterval(holdRef.current);
    const started = performance.now();
    holdRef.current = window.setInterval(() => {
      const long = performance.now() - started > 700;
      nudge(dir, long ? 100 : step);
    }, 90);
  };

  const stopHold = () => {
    if (holdRef.current) {
      window.clearInterval(holdRef.current);
      holdRef.current = null;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        nudge(-1, e.shiftKey ? 100 : step);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        nudge(1, e.shiftKey ? 100 : step);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [payload, step, onChange]);

  useEffect(() => () => stopHold(), []);

  const mFromClientX = (el: HTMLElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    return clamp(min + t * (max - min));
  };

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const dir: -1 | 1 = dx > 0 ? 1 : -1;
      const stride = e.shiftKey || Math.abs(dx) > 80 ? 100 : step;
      nudge(dir, stride);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [payload, step, onChange, min, max]);

  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;

  const applyClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    onChange(mFromClientX(el, clientX));
  };

  const onRailPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('.ch-rail-mark, .ch-rail-tick')) return;
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    applyClientX(e.clientX);
  };

  const onRailPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!draggingRef.current) return;
    applyClientX(e.clientX);
  };

  const onRailPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const top = (
      <div className="ch-nav-top hud-glass">
        <button
          type="button"
          className="ch-nav-arrow"
          aria-label="Previous chainage"
          onPointerDown={() => startHold(-1)}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
        >
          <ChevronLeft size={22} />
        </button>
        <div className="ch-nav-readout">
          <strong>{formatChainage(value)}</strong>
          <em>{caption || nearbyName || 'Pimpalgaon Joge Dam'}</em>
        </div>
        <button
          type="button"
          className="ch-nav-arrow"
          aria-label="Next chainage"
          onPointerDown={() => startHold(1)}
          onPointerUp={stopHold}
          onPointerLeave={stopHold}
          onPointerCancel={stopHold}
        >
          <ChevronRight size={22} />
        </button>
      </div>
  );

  const rail = (
      <div
        ref={railRef}
        className="ch-rail"
        role="slider"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-label="River chainage"
        onPointerDown={onRailPointerDown}
        onPointerMove={onRailPointerMove}
        onPointerUp={onRailPointerUp}
        onPointerCancel={onRailPointerUp}
      >
        <div className="ch-rail-track" ref={trackRef}>
          <input
            className="ch-rail-input"
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            tabIndex={-1}
            aria-hidden
            readOnly
          />
          <span className="ch-rail-fill" style={{ width: `${pct}%` }} />
          <span className="ch-rail-knob" style={{ left: `${pct}%` }}>
            <b>{formatChainage(value)}</b>
          </span>
          {landmarks.map((l) => (
            <button
              key={l.id}
              type="button"
              className="ch-rail-mark"
              style={{ left: `${((l.chainage_m - min) / (max - min)) * 100}%` }}
              title={`${l.name} · ${formatChainage(l.chainage_m)}`}
              onClick={() => onChange(clamp(l.chainage_m))}
            >
              {l.letter}
            </button>
          ))}
        </div>
        <div className="ch-rail-ticks">
          {ticks.map((m) => (
            <button
              key={m}
              type="button"
              className="ch-rail-tick"
              style={{ left: `${((m - min) / (max - min)) * 100}%` }}
              onClick={() => onChange(clamp(m))}
            >
              <span>{formatChainage(m)}</span>
              <small>{m} m</small>
            </button>
          ))}
        </div>
      </div>
  );

  if (part === 'top') return top;
  if (part === 'rail') return rail;
  return (
    <>
      {top}
      {rail}
    </>
  );
};
