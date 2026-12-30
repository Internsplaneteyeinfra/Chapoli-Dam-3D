import React, { useState } from 'react';
import type { GateRuntimeState } from '../../simulator/types';

function fmt(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

export const DamSimulatorPanel: React.FC<{
  states: GateRuntimeState[];
  totalQ: number;
  selected: number;
  slider: number;
  onSelect: (i: number) => void;
  onSlider: (pct: number) => void;
}> = ({ states, totalQ, selected, slider, onSelect, onSlider }) => {
  const sel = states[selected];
  // Starts folded on small screens, where it would cover the dam
  const [open, setOpen] = useState(() => window.innerWidth >= 1300 && window.innerHeight >= 720);
  return (
    <div
      className="glass-panel"
      style={{
        width: 300,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        pointerEvents: 'auto',
        background: 'rgba(8, 14, 28, 0.88)',
        border: '1px solid rgba(56, 189, 248, 0.35)'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h3 style={{ fontSize: 13, fontWeight: 700, margin: 0 }}>Dam discharge</h3>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="badge badge-simulated">SIMULATED</span>
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            title={open ? 'Fold the gate controls away' : 'Show the gate controls'}
            style={{ width: 24, height: 24, borderRadius: 6, border: '1px solid rgba(125, 211, 252, 0.4)', background: 'transparent', color: '#e2e8f0', cursor: 'pointer' }}
          >
            {open ? '−' : '+'}
          </button>
        </span>
      </div>
      {open ? <>
      <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
        Pushpavati river head · gated spillway · Q = Cd·b·a·√(2gH1)
      </span>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
        <span style={{ color: 'var(--text-secondary)' }}>Selected gate</span>
        <select
          value={selected}
          onChange={(e) => onSelect(Number(e.target.value))}
          style={{
            background: 'rgba(15, 23, 42, 0.9)',
            color: '#f8fafc',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            borderRadius: 6,
            padding: '6px 8px'
          }}
        >
          {states.map((s, i) => (
            <option key={s.id} value={i}>{s.label}</option>
          ))}
        </select>
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span style={{ color: 'var(--text-secondary)' }}>Gate opening</span>
          <strong>{slider}%</strong>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={slider}
          onChange={(e) => onSlider(Number(e.target.value))}
          style={{ width: '100%', accentColor: 'var(--accent-cyan)' }}
          aria-label="Gate opening percent"
        />
      </label>

      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" onClick={() => onSlider(0)} style={btnStyle}>Close</button>
        <button type="button" onClick={() => onSlider(100)} style={{ ...btnStyle, background: 'rgba(56,189,248,0.22)' }}>Open</button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div>
          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>This gate Q</div>
          <strong style={{ fontFamily: 'var(--font-mono)', color: '#7dd3fc' }}>{fmt(sel?.discharge_m3s ?? 0, 1)} m³/s</strong>
        </div>
        <div>
          <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>Total Q</div>
          <strong style={{ fontFamily: 'var(--font-mono)', color: '#e0f2fe' }}>{fmt(totalQ, 1)} m³/s</strong>
        </div>
      </div>

      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {states.map((s, i) => (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => onSelect(i)}
              style={{
                width: '100%',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                padding: '5px 8px',
                borderRadius: 6,
                border: '1px solid',
                borderColor: i === selected ? 'rgba(56,189,248,0.55)' : 'rgba(255,255,255,0.08)',
                background: i === selected ? 'rgba(56,189,248,0.12)' : 'transparent',
                color: '#e2e8f0',
                cursor: 'pointer',
                fontSize: 11
              }}
            >
              <span>{s.label} · {fmt(s.currentOpening_pct, 0)}%</span>
              <span style={{ fontFamily: 'var(--font-mono)', color: s.discharge_m3s > 0.05 ? '#7dd3fc' : '#64748b' }}>
                {s.discharge_m3s > 0.05 ? `${fmt(s.discharge_m3s, 1)} m³/s` : 'Closed'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      </> : null}
    </div>
  );
};

const btnStyle: React.CSSProperties = {
  flex: 1,
  background: 'rgba(255,255,255,0.05)',
  border: '1px solid var(--border-dim, rgba(255,255,255,0.12))',
  color: 'var(--text-secondary, #cbd5e1)',
  borderRadius: 6,
  padding: '6px 8px',
  fontSize: 11,
  cursor: 'pointer'
};
