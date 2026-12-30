import React from 'react';
import type { Impact } from '../../simulator/floodModel';
import { CATCHMENT_KM2, DURATIONS, RUNOFF, RainStep, clockText } from '../../simulator/rainRun';

export interface LiveRain { now: number; past24: number; next24: number }

export const SPEEDS = [1, 2, 5, 30];
const MAX_RATE = 200;

/** What the river below would do at the worst moment of the run */
export interface Peaks { rainOnly: Impact; withDam: Impact }

const grey = '#94a3b8';
const heading: React.CSSProperties = { color: grey, fontSize: 10, textTransform: 'uppercase' };
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr auto', gap: '2px 8px' };

const Stepper: React.FC<{
  label: string; text: string; value: number; max: number; min: number; onChange: (v: number) => void;
}> = ({ label, text, value, min, max, onChange }) => {
  const set = (v: number) => onChange(Math.max(min, Math.min(max, v)));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span style={heading}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <button className="pr-btn pr-mini" aria-label={`Less ${label.toLowerCase()}`} onClick={() => set(value - 1)}>−</button>
        <strong style={{ flex: 1, textAlign: 'center', fontSize: 15, color: '#7dd3fc' }}>{text}</strong>
        <button className="pr-btn pr-mini" aria-label={`More ${label.toLowerCase()}`} onClick={() => set(value + 1)}>+</button>
      </div>
      <input type="range" min={min} max={max} step={1} aria-label={label} value={value} onChange={e => set(Number(e.target.value))} />
    </div>
  );
};

/** Set up a rain event and play it through */
export const RainCard: React.FC<{
  live: LiveRain | null;
  rate: number; duration: number; speed: number; playing: boolean;
  onRate: (v: number) => void; onDuration: (index: number) => void; onSpeed: (v: number) => void;
  onPlay: () => void; onReset: () => void; onSeek: (minute: number) => void;
  gates: number[];
  onGates: (openings: number[]) => void;
  /** Every minute of the run, and the minute shown; null before the run is started */
  steps: RainStep[] | null;
  minute: number | null;
  capacity: number;
  /** Flow in the river before the rain (m³/s) */
  base: number;
  now: Impact | null;
  peaks: Peaks | null;
}> = props => {
  const { live, rate, duration, steps, minute, capacity, base, gates, now, peaks } = props;
  const step = steps && minute !== null ? steps[Math.floor(minute)] : null;
  const river = step ? base + step.local + step.release + step.spill : null;
  const opening = gates.every(v => v === gates[0]) ? gates[0] : null;
  const fullAt = steps?.find(s => s.live >= capacity - 0.001 && s.inflow > 1);
  const row = (label: string, value: React.ReactNode) => (<><span>{label}</span><b style={{ textAlign: 'right' }}>{value}</b></>);

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', gap: 7, padding: '8px 10px', borderRadius: 8,
      background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.25)'
    }}>
      <strong style={{ fontSize: 13 }}>Rain and river filling</strong>
      {live
        ? <span>Real rain now <b>{live.now.toFixed(1)}</b> mm/h · last 24 h <b>{live.past24.toFixed(1)}</b> mm · next 24 h <b>{live.next24.toFixed(1)}</b> mm</span>
        : <span style={{ color: '#fbbf24' }}>Live rain not available</span>}

      <Stepper label="Rain rate" text={`${rate} mm/h`} value={rate} min={1} max={MAX_RATE} onChange={props.onRate} />
      <Stepper label="Rain lasts" text={clockText(DURATIONS[duration])} value={duration} min={0} max={DURATIONS.length - 1} onChange={props.onDuration} />

      <span style={heading}>Dam gates (all five)</span>
      <div style={{ display: 'flex', gap: 4 }}>
        {[0, 25, 50, 100].map(pct => (
          <button key={pct} className="pr-btn pr-mini" style={{ flex: 1 }} aria-pressed={opening === pct}
            onClick={() => props.onGates(gates.map(() => pct))}>{pct ? `${pct}%` : 'Shut'}</button>
        ))}
      </div>

      <span style={heading}>Speed (1× = 1 minute a second)</span>
      <div style={{ display: 'flex', gap: 4 }}>
        {SPEEDS.map(v => (
          <button key={v} className="pr-btn pr-mini" style={{ flex: 1 }} aria-pressed={props.speed === v} onClick={() => props.onSpeed(v)}>{v}×</button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="pr-btn" style={{ flex: 1 }} onClick={props.onPlay}>{props.playing ? '❚❚ Pause' : '▶ Play rain'}</button>
        <button className="pr-btn" disabled={!steps} onClick={props.onReset}>Reset</button>
      </div>

      {steps && step && (
        <>
          <span style={{ color: '#fbbf24', fontWeight: 700 }}>Simulation: not the real weather</span>
          <input type="range" min={0} max={steps.length - 1} step={1} aria-label="Time in the run" value={Math.floor(minute!)}
            onChange={e => props.onSeek(Number(e.target.value))} />
          <strong>{clockText(step.t)} · {step.raining ? 'raining' : 'rain has stopped'}</strong>
          <div style={{ height: 10, borderRadius: 5, background: '#1e293b', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${Math.min(100, (100 * step.live) / capacity)}%`, background: step.spill > 0.5 ? '#f43f5e' : '#38bdf8' }} />
          </div>
          <div style={grid}>
            {row('Rain so far', `${((rate * Math.min(step.t, DURATIONS[duration])) / 60).toFixed(0)} mm`)}
            {row('Into the dam', `${step.inflow.toFixed(0)} m³/s`)}
            {row('Dam filled', `${((100 * step.live) / capacity).toFixed(1)}%`)}
            {row('Storage', `${step.live.toFixed(2)} Mcum`)}
            {row('Level', `${step.level.toFixed(2)} m`)}
            {row('Through gates', `${step.release.toFixed(0)} m³/s`)}
            {step.spill > 0.5 && row('Over the top (full)', `${step.spill.toFixed(0)} m³/s`)}
            {row('Rain into river', `${step.local.toFixed(0)} m³/s`)}
            {row('River flow', `${river!.toFixed(river! < 10 ? 2 : 0)} m³/s`)}
          </div>
          {fullAt && <span style={{ color: '#fca5a5' }}>Dam is full from {clockText(fullAt.t)}: more gates are needed.</span>}
        </>
      )}

      {now && now.hectares > 0 && (
        <>
          <span style={heading}>Under water now</span>
          <div style={grid}>
            {row('Land beyond the banks', `${now.hectares.toFixed(1)} ha`)}
            {row('Houses', `${now.houses}${now.deepHouses ? ` (${now.deepHouses} over 1 m)` : ''}`)}
            {row('Road', `${now.roadKm.toFixed(2)} km`)}
            {row('Average depth', `${now.meanDepth.toFixed(1)} m`)}
          </div>
          {now.places.length > 0 && <span style={{ color: '#fca5a5' }}>Near {now.places.join(', ')}</span>}
        </>
      )}

      {peaks && (
        <>
          <span style={heading}>Worst moment of this run</span>
          <table style={{ borderCollapse: 'collapse', fontSize: 11, textAlign: 'right' }}>
            <thead>
              <tr style={{ color: grey }}><th /><th>Rain only</th><th>With dam water</th></tr>
            </thead>
            <tbody>
              {([
                ['River m³/s', (i: Impact) => i.q.toFixed(0)],
                ['Land ha', (i: Impact) => i.hectares.toFixed(1)],
                ['Houses', (i: Impact) => String(i.houses)],
                ['Road km', (i: Impact) => i.roadKm.toFixed(2)],
                ['Avg depth m', (i: Impact) => i.meanDepth.toFixed(1)]
              ] as const).map(([label, pick]) => (
                <tr key={label}>
                  <td style={{ textAlign: 'left' }}>{label}</td>
                  <td>{pick(peaks.rainOnly)}</td>
                  <td style={{ fontWeight: 700 }}>{pick(peaks.withDam)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <span style={{ color: grey, fontSize: 10 }}>
        Rough estimate, not a flood forecast: catchment about {CATCHMENT_KM2} km², {RUNOFF * 100}% runoff, water levels from a 30 m terrain.
      </span>
    </div>
  );
};
