import React, { useEffect, useRef, useState } from 'react';
import {
  DEAD_M, FRL_M, GATE_H_M, GATE_W_M, NUM_GATES, drain, elevationFor, gateDischarge, hoursToEmpty
} from '../../simulator/pimpalgaonGates';

/** Today's figures from the WRD daily bulletin */
export interface Bulletin { date: string; time?: string; todayLive_mcm: number; designedLive_mcm: number }

async function readFrom(url: string): Promise<Bulletin | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const row = (await res.json()) as Bulletin;
    return Number.isFinite(row.todayLive_mcm) && row.designedLive_mcm > 0 ? row : null;
  } catch {
    return null;
  }
}

async function readBulletin(): Promise<Bulletin | null> {
  return (await readFrom('/api/wrd-daily-report')) ?? readFrom('/wrd-pimpalgaon.json');
}

/** The last saved entry at once, then whatever today's read brings, never stepping back a day */
export function watchBulletin(onRow: (row: Bulletin) => void): () => void {
  let cancelled = false;
  let shown = '';
  const give = (row: Bulletin | null) => {
    const day = row?.date.split('/').reverse().join('-') ?? '';
    if (cancelled || !row || day < shown) return;
    shown = day;
    onRow(row);
  };
  const pull = () => readBulletin().then(give);
  readFrom('/wrd-pimpalgaon.json').then(give);
  pull();
  const timer = window.setInterval(pull, 10 * 60 * 1000);
  return () => { cancelled = true; window.clearInterval(timer); };
}

/** "dd/mm/yyyy" of today on the India clock */
export const todayIST = () => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric'
}).format(new Date());

interface Pool {
  /** Live storage when the gates started from here, and now (Mcum) */
  start: number; live: number; released: number; seconds: number;
}

const card: React.CSSProperties = {
  border: '1px solid rgba(148, 163, 184, 0.22)', borderRadius: 10, padding: '8px 10px', background: 'rgba(15, 23, 42, 0.6)'
};
const label: React.CSSProperties = { display: 'block', color: '#94a3b8', fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.4 };
const figure = (colour: string): React.CSSProperties => ({ color: colour, fontSize: 15, fontWeight: 700 });
const timeBox: React.CSSProperties = {
  width: 46, textAlign: 'center', borderRadius: 6, border: '1px solid #475569', background: '#1e293b', color: '#bae6fd', padding: '3px 0'
};

/** Gate operations for the dam in the river view. A what-if calculation: it moves no real gate. */
export const DamGatesPanel: React.FC<{
  /** Openings (%) and discharges (m³/s) of the gates, whenever they change */
  onGates: (openings: number[], discharges: number[]) => void;
  onClose: () => void;
  /** The reservoir level shown (m); null once the panel is closed */
  onLevel: (level: number | null) => void;
  gates: number[];
  setGates: (openings: number[]) => void;
  /** While a rain run plays, the reservoir shown is the run's */
  run: { live: number; released: number; seconds: number } | null;
}> = ({ onGates, onClose, onLevel, gates, setGates, run }) => {
  const [bulletin, setBulletin] = useState<Bulletin | null>(null);
  const [capacity, setCapacity] = useState(110.15);
  const [own, setOwn] = useState<Pool>({ start: 0, live: 0, released: 0, seconds: 0 });
  const [typed, setTyped] = useState({ h: 0, m: 0, s: 0 });
  const [small, setSmall] = useState(false);
  /** After a time is typed in, the clock stands until a gate is moved */
  const held = useRef(false);
  const lastRow = useRef('');

  useEffect(() => watchBulletin(row => {
      const key = `${row.date}|${row.time}|${row.todayLive_mcm}`;
      if (key === lastRow.current) return;
      lastRow.current = key;
      setBulletin(row);
      setCapacity(row.designedLive_mcm);
      setOwn({ start: row.todayLive_mcm, live: row.todayLive_mcm, released: 0, seconds: 0 });
  }), []);

  const pool: Pool = run ? { ...own, ...run } : own;
  const elevation = elevationFor(pool.live);
  const discharges = gates.map(pct => (pool.live > 0.05 ? gateDischarge(pct / 100, elevation) : 0));
  const total = discharges.reduce((a, b) => a + b, 0);
  const openCount = gates.filter(pct => pct > 0).length;
  const signature = `${gates.join()}|${discharges.map(q => q.toFixed(0)).join()}`;

  useEffect(() => { onGates(gates, discharges); }, [signature, !!run]);
  // Closing the panel shuts the gates again, back to the live picture
  useEffect(() => () => onGates(Array(NUM_GATES).fill(0), Array(NUM_GATES).fill(0)), []);

  useEffect(() => { if (bulletin || run) onLevel(elevation); }, [elevation.toFixed(2), !!bulletin]);
  useEffect(() => () => onLevel(null), []);

  // While gates stand open the pool drains in real time
  useEffect(() => {
    if (!openCount || run) return;
    const timer = window.setInterval(() => {
      if (held.current) return;
      setOwn(p => {
        const step = drain(p.live, 1, gates.map(pct => pct / 100));
        return { ...p, live: step.remain, released: p.released + step.out, seconds: p.seconds + 1 };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [openCount, gates, !!run]);

  const move = (next: number[]) => { held.current = false; setGates(next); };
  const applyTime = () => {
    held.current = true;
    const seconds = typed.h * 3600 + Math.min(59, typed.m) * 60 + Math.min(59, typed.s);
    setOwn(p => {
      const after = drain(p.start, seconds, gates.map(pct => pct / 100));
      return { ...p, live: after.remain, released: after.out, seconds };
    });
  };
  const shownTime = held.current ? typed
    : { h: Math.floor(pool.seconds / 3600), m: Math.floor(pool.seconds / 60) % 60, s: pool.seconds % 60 };
  const percent = capacity > 0 ? (100 * pool.live) / capacity : 0;
  const hours = hoursToEmpty(pool.live);

  return (
    <aside className="pr-gates" aria-label="Dam gate operations">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ color: '#38bdf8', fontSize: 12, flex: 1 }}>LIVE RESERVOIR (WRD)</strong>
        <span>{openCount} / {NUM_GATES} open</span>
        <button className="pr-btn pr-mini" title={small ? 'Show the gate controls' : 'Minimise'} onClick={() => setSmall(!small)}>{small ? '+' : '–'}</button>
        <button className="pr-btn pr-mini" title="Close: gates shut again" aria-label="Close gate operations" onClick={onClose}>×</button>
      </div>
      <span style={{ color: '#fbbf24', fontSize: 11 }}>Simulation: moves no real gate.</span>
      {!small && !bulletin && !run && <span>Waiting for the WRD bulletin…</span>}
      {!small && (bulletin || run) && (
        <>
          <span style={{ color: '#34d399', fontSize: 11 }}>
            {bulletin ? `WRD bulletin ${bulletin.date} ${bulletin.time ?? ''} IST${bulletin.date === todayIST() ? '' : ' · last entry, not today’s'}` : 'Fetching the WRD bulletin…'}
          </span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
            <div style={card}><span style={label}>Outflow</span><span style={figure('#7dd3fc')}>{total.toFixed(1)}</span> m³/s</div>
            <div style={card}><span style={label}>Cusecs</span><span style={figure('#67e8f9')}>{Math.round(total * 35.3147).toLocaleString('en-IN')}</span> cfs</div>
            <div style={card}><span style={label}>Live / FRL</span><span style={figure('#34d399')}>{percent.toFixed(1)}%</span></div>
          </div>

          <div style={card}>
            <span style={label}>Gates open for (h : min : s)</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 4 }}>
              {(['h', 'm', 's'] as const).map(k => (
                <input key={k} type="number" min={0} aria-label={k} style={timeBox} value={shownTime[k]}
                  onFocus={() => { setTyped(shownTime); held.current = true; }}
                  onChange={e => setTyped({ ...typed, [k]: Math.max(0, Number(e.target.value) || 0) })}
                  onKeyDown={e => { if (e.key === 'Enter') applyTime(); }} />
              ))}
              <button className="pr-btn" style={{ marginLeft: 'auto' }} onClick={applyTime}>Apply</button>
            </div>
            <div style={{ marginTop: 6 }}>Water out in that time <span style={figure('#fda4af')}>{pool.released.toFixed(3)}</span> Mcum</div>
          </div>

          <div style={card}>
            <div>{elevation.toFixed(2)} m · live {pool.live.toFixed(2)} / {capacity.toFixed(2)} Mcum</div>
            <input type="range" min={0} max={100} step={0.01} aria-label="Live storage" style={{ width: '100%' }} value={Math.min(100, percent)}
              onChange={e => {
                const live = (Number(e.target.value) / 100) * capacity;
                held.current = false;
                setOwn({ start: live, live, released: 0, seconds: 0 });
              }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8', fontSize: 10 }}>
              <span>Dead {DEAD_M} m</span><span>Empty {Math.max(0, capacity - pool.live).toFixed(2)} Mcum</span><span>FRL {FRL_M} m</span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
            <button className="pr-btn pr-off" onClick={() => move(Array(NUM_GATES).fill(0))}>All {NUM_GATES} off</button>
            <button className="pr-btn pr-mid" onClick={() => move([0, 50, 75, 50, 0])}>Gates 2–4</button>
            <button className="pr-btn pr-all" onClick={() => move(Array(NUM_GATES).fill(100))}>All 100%</button>
          </div>

          <span style={label}>Radial gates {GATE_W_M} × {GATE_H_M} m</span>
          {gates.map((pct, i) => (
            <div key={i} style={card}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: pct ? '#34d399' : '#f43f5e' }} />
                <strong style={{ flex: 1 }}>GATE 0{i + 1}</strong>
                <span style={{ color: '#7dd3fc' }}>{discharges[i].toFixed(1)} m³/s</span>
                <button className="pr-btn pr-mini" aria-pressed={pct > 0} style={{ width: 40 }}
                  onClick={() => move(gates.map((v, k) => (k === i ? (v ? 0 : 50) : v)))}>{pct ? 'ON' : 'OFF'}</button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <input type="range" min={0} max={100} step={1} aria-label={`Gate ${i + 1} opening`} style={{ flex: 1 }} value={pct}
                  onChange={e => move(gates.map((v, k) => (k === i ? Number(e.target.value) : v)))} />
                <span style={{ width: 34, textAlign: 'right' }}>{pct}%</span>
              </div>
            </div>
          ))}

          <strong style={{ color: '#38bdf8', fontSize: 12 }}>LIVE WATER</strong>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <div style={card}><span style={label}>Dispatched</span><span style={figure('#fda4af')}>{pool.released.toFixed(3)}</span> Mcum<span style={label}>{total.toFixed(1)} m³/s now</span></div>
            <div style={card}><span style={label}>Remains</span><span style={figure('#67e8f9')}>{pool.live.toFixed(2)}</span> Mcum<span style={label}>{percent.toFixed(1)}% of live</span></div>
          </div>
          <div style={card}>
            <span style={label}>Empty if all {NUM_GATES} gates open</span>
            <span style={figure('#fcd34d')}>{hours > 0.05 ? hours.toFixed(1) : '—'}</span> hours
          </div>
        </>
      )}
    </aside>
  );
};
