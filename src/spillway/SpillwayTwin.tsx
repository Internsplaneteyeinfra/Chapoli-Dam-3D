import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LiveTelemetry } from '../types/reservoir';
import { SpillwayCanvas, type CamPreset } from './SpillwayScene';
import {
  AOI_BOUNDS,
  DAM_LAT,
  DAM_LON,
  DEAD_M,
  DEFAULT_LIVE_MCM,
  FRL_M,
  LIVE_CAP_MCM,
  drainForSeconds,
  elevFromLiveMcm,
  gateDischarge_m3s,
  hoursToEmptyAlongCurve,
  m3sToCfs
} from './hydro';
import './spillway.css';

const CAMS: { id: CamPreset; label: string }[] = [
  { id: 'panorama', label: '01 Dam Panorama' },
  { id: 'spillway', label: '02 5-Gate Spillway' },
  { id: 'crest', label: '03 Crest Bridge Road' },
  { id: 'reservoir', label: '04 Pushpavati Basin' },
  { id: 'aerial', label: '05 Full KML AOI' }
];

function wrdStamp(tel: LiveTelemetry | null): string {
  const obs = tel?.lastObservation || '';
  const dm = obs.match(/(\d{1,2}\/\d{1,2}\/\d{4})/);
  const tm = obs.match(/(\d{1,2}:\d{2}\s*[AP]M)/i);
  if (dm && tm) return `${dm[1]} ${tm[1].toUpperCase()} IST · auto`;
  return '23/12/2026 07:50 AM IST · auto';
}

function aoiPath(): string {
  const pts = AOI_BOUNDS;
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const w = 220;
  const h = 124;
  const pad = 10;
  const sx = (w - pad * 2) / (maxLon - minLon);
  const sy = (h - pad * 2) / (maxLat - minLat);
  const s = Math.min(sx, sy);
  const to = (lon: number, lat: number) => {
    const x = pad + (lon - minLon) * s;
    const y = h - pad - (lat - minLat) * s;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  };
  const closed = [...pts, pts[0]];
  return closed.map(([lon, lat]) => to(lon, lat)).join(' ');
}

export function SpillwayTwin({
  wrdLive,
  onClose
}: {
  wrdLive: LiveTelemetry | null;
  onClose: () => void;
}) {
  const [dusk, setDusk] = useState(true);
  const [cam, setCam] = useState<CamPreset>('spillway');
  const [liveMcm, setLiveMcm] = useState(() => wrdLive?.liveStorage_MCM ?? DEFAULT_LIVE_MCM);
  const [gatePcts, setGatePcts] = useState([32, 0, 0, 0, 0]);
  const [hours, setHours] = useState(0);
  const [mins, setMins] = useState(0);
  const [secs, setSecs] = useState(0);
  const [waterOut, setWaterOut] = useState(0);
  const [dispatched, setDispatched] = useState(0);
  const [wrdOpen, setWrdOpen] = useState(true);
  const lastTs = useRef(performance.now());

  useEffect(() => {
    if (wrdLive?.liveStorage_MCM != null && Number.isFinite(wrdLive.liveStorage_MCM)) {
      setLiveMcm(wrdLive.liveStorage_MCM);
    }
  }, [wrdLive?.liveStorage_MCM]);

  const elev = elevFromLiveMcm(liveMcm);
  const designed = wrdLive?.designedLive_MCM ?? LIVE_CAP_MCM;
  const emptyMcm = Math.max(0, designed - liveMcm);
  const livePct = designed > 0 ? (liveMcm / designed) * 100 : 0;
  const fracs = gatePcts.map((p) => p / 100);
  const gateQs = fracs.map((f) => gateDischarge_m3s(f, elev));
  const totalQ = gateQs.reduce((a, b) => a + b, 0);
  const openCount = gatePcts.filter((p) => p > 0.5).length;
  const emptyHours = hoursToEmptyAlongCurve(liveMcm);

  useEffect(() => {
    lastTs.current = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(0.08, (now - lastTs.current) / 1000);
      lastTs.current = now;
      if (totalQ > 0.2) {
        setDispatched((d) => d + (totalQ * dt) / 1e6);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [totalQ]);

  const setPct = (i: number, pct: number) => {
    const next = Math.max(0, Math.min(100, pct));
    setGatePcts((prev) => {
      const copy = [...prev];
      copy[i] = next;
      return copy;
    });
    if (next > 0) setCam('spillway');
  };

  const applyTimer = () => {
    const seconds = hours * 3600 + mins * 60 + secs;
    setWaterOut(drainForSeconds(liveMcm, seconds, fracs));
  };

  const aoi = useMemo(aoiPath, []);
  const marker = useMemo(() => {
    const pts = AOI_BOUNDS;
    const lons = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const w = 220;
    const h = 124;
    const pad = 10;
    const s = Math.min((w - pad * 2) / (maxLon - minLon), (h - pad * 2) / (maxLat - minLat));
    return {
      x: pad + (DAM_LON - minLon) * s,
      y: h - pad - (DAM_LAT - minLat) * s
    };
  }, []);

  const glass = 'spillway-glass backdrop-blur-md bg-slate-950/45 border border-white/10 text-slate-100';

  return (
    <div className="spillway-twin fixed inset-0 z-[2000] bg-[#0b111a] overflow-hidden">
      <SpillwayCanvas dusk={dusk} camPreset={cam} liveMcm={liveMcm} gatePcts={gatePcts} gateFlows={gateQs} />

      <button
        type="button"
        onClick={onClose}
        className={`${glass} absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-xl px-3.5 py-2 text-xs font-semibold`}
      >
        ✕ Back to twin
      </button>

      <div className="absolute top-3 right-3 z-30 flex w-[min(92vw,240px)] flex-col items-end gap-2">
        <button
          type="button"
          onClick={() => setDusk((d) => !d)}
          className={`${glass} flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-mono-tech font-semibold`}
        >
          <span className={`h-2.5 w-2.5 rounded-full ${dusk ? 'bg-amber-300 shadow-[0_0_8px_#fcd34d]' : 'bg-sky-400 shadow-[0_0_8px_#38bdf8]'}`} />
          {dusk ? '● DUSK MODE' : '○ DAY MODE'}
        </button>
        <div className={`${glass} flex w-full flex-col gap-2.5 rounded-2xl p-3`}>
          <div className="font-mono-tech text-[10px] font-bold uppercase tracking-widest text-sky-400">Live water</div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-xl border border-rose-500/25 bg-slate-900/75 p-2.5">
              <div className="font-mono-tech text-[10px] uppercase text-slate-400">Dispatched</div>
              <div className="mt-0.5 font-mono-tech text-lg font-bold text-rose-300">
                {dispatched.toFixed(3)} <span className="text-[10px] font-normal text-slate-400">Mcum</span>
              </div>
            </div>
            <div className="rounded-xl border border-cyan-500/25 bg-slate-900/75 p-2.5">
              <div className="font-mono-tech text-[10px] uppercase text-slate-400">Remains</div>
              <div className="mt-0.5 font-mono-tech text-lg font-bold text-cyan-300">
                {liveMcm.toFixed(2)} <span className="text-[10px] font-normal text-slate-400">Mcum</span>
              </div>
            </div>
          </div>
          <div className="rounded-xl border border-amber-400/25 bg-slate-900/75 p-2.5">
            <div className="font-mono-tech text-[10px] uppercase text-slate-400">Empty in</div>
            <div className="mt-0.5 font-mono-tech text-lg font-bold text-amber-300">
              {emptyHours.toFixed(1)} <span className="text-[10px] font-normal text-slate-400">hours</span>
            </div>
          </div>
        </div>
        <div className={`${glass} hidden w-60 flex-col gap-1.5 rounded-2xl p-2.5 sm:flex`}>
          <div className="flex items-center justify-between font-mono-tech text-[10px]">
            <span className="font-bold text-amber-300">KML AOI RADAR</span>
            <span className="text-slate-400">WGS84</span>
          </div>
          <svg viewBox="0 0 220 124" className="h-28 w-full rounded-xl border border-slate-700/70 bg-slate-950/90">
            <polygon points={aoi} fill="rgba(14,116,144,0.28)" stroke="rgba(251,191,36,0.7)" strokeWidth="1.4" />
            <circle cx={marker.x} cy={marker.y} r="4" fill="#facc15" />
          </svg>
          <div className="flex items-center justify-between font-mono-tech text-[10px] text-slate-300">
            <span>
              {DAM_LAT.toFixed(4)}°N, {DAM_LON.toFixed(4)}°E
            </span>
            <span className="text-emerald-400">{elev.toFixed(2)} m</span>
          </div>
        </div>
      </div>

      {!wrdOpen && (
        <button
          type="button"
          onClick={() => setWrdOpen(true)}
          title="Open Live Reservoir (WRD)"
          className={`${glass} absolute top-14 left-3 z-30 flex items-center gap-2 rounded-2xl px-3 py-2 sm:top-3`}
        >
          <span className="font-mono-tech text-[11px] font-bold uppercase tracking-widest text-sky-400">LIVE RESERVOIR (WRD)</span>
          <span className="font-mono-tech text-[10px] text-slate-300">{openCount}/5</span>
          <span className="font-mono-tech text-[11px] text-sky-300">▢</span>
        </button>
      )}

      {wrdOpen && (
      <aside
        className={`${glass} custom-scroll absolute top-14 bottom-20 left-3 z-30 flex w-[calc(100vw-1.5rem)] max-w-[345px] flex-col gap-3 overflow-y-auto overscroll-contain rounded-2xl p-3.5 sm:top-3 sm:bottom-16`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-700/70 pb-2">
          <span className="font-mono-tech text-[11px] font-bold uppercase tracking-widest text-sky-400">LIVE RESERVOIR (WRD)</span>
          <div className="flex items-center gap-2">
            <span className="font-mono-tech text-[11px] text-slate-300">
              {openCount} / 5 GATES OPEN
            </span>
            <button
              type="button"
              onClick={() => setWrdOpen(false)}
              title="Minimize Live Reservoir (WRD)"
              className="flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-slate-900/70 font-mono-tech text-[13px] leading-none text-slate-200 hover:bg-slate-800 hover:text-white"
            >
              –
            </button>
          </div>
        </div>
        <div className="font-mono-tech text-[10px] text-emerald-400/90">{wrdStamp(wrdLive)}</div>

        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-xl border border-slate-700/60 bg-slate-900/80 p-2.5">
            <div className="font-mono-tech text-[10px] uppercase text-slate-400">Total Outflow</div>
            <div className="mt-1 font-mono-tech text-base font-bold text-sky-300">
              {totalQ.toFixed(1)} <span className="text-[10px] font-normal text-slate-400">m³/s</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-700/60 bg-slate-900/80 p-2.5">
            <div className="font-mono-tech text-[10px] uppercase text-slate-400">Cusecs</div>
            <div className="mt-1 font-mono-tech text-base font-bold text-cyan-300">
              {Math.round(m3sToCfs(totalQ)).toLocaleString()} <span className="text-[10px] font-normal text-slate-400">cfs</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-700/60 bg-slate-900/80 p-2.5">
            <div className="font-mono-tech text-[10px] uppercase text-slate-400">Live / FRL</div>
            <div className="mt-1 font-mono-tech text-base font-bold text-emerald-400">{livePct.toFixed(2)}%</div>
          </div>
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-sky-500/30 bg-slate-900/80 p-2.5">
          <div className="font-mono-tech text-[10px] uppercase text-slate-400">Gate timer</div>
          <div className="flex items-center gap-1.5 font-mono-tech">
            <label className="flex flex-col items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={999}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value) || 0)}
                className="w-12 rounded-md border border-slate-600 bg-slate-800 py-1 text-center text-sm font-bold text-sky-200"
              />
              <span className="text-[9px] text-slate-500">h</span>
            </label>
            <span className="pb-3 text-slate-500">:</span>
            <label className="flex flex-col items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={59}
                value={mins}
                onChange={(e) => setMins(Number(e.target.value) || 0)}
                className="w-12 rounded-md border border-slate-600 bg-slate-800 py-1 text-center text-sm font-bold text-sky-200"
              />
              <span className="text-[9px] text-slate-500">min</span>
            </label>
            <span className="pb-3 text-slate-500">:</span>
            <label className="flex flex-col items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={59}
                value={secs}
                onChange={(e) => setSecs(Number(e.target.value) || 0)}
                className="w-12 rounded-md border border-slate-600 bg-slate-800 py-1 text-center text-sm font-bold text-sky-200"
              />
              <span className="text-[9px] text-slate-500">s</span>
            </label>
            <button
              type="button"
              onClick={applyTimer}
              className="mb-3 ml-auto cursor-pointer rounded-md bg-sky-600/80 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-sky-500"
            >
              Apply
            </button>
          </div>
          <div className="flex items-baseline justify-between border-t border-slate-700/50 pt-2">
            <span className="font-mono-tech text-[10px] uppercase text-slate-400">Water out in that time</span>
            <span className="font-mono-tech text-base font-bold text-rose-300">
              {waterOut.toFixed(3)} <span className="text-[10px] font-normal text-slate-400">Mcum</span>
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-slate-700/60 bg-slate-900/80 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-sky-300">Live water</span>
            <span className="font-mono-tech text-[11px] font-semibold text-slate-200">
              {elev.toFixed(2)} m
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={0.01}
            value={Math.min(100, (liveMcm / designed) * 100)}
            onChange={(e) => setLiveMcm((Number(e.target.value) / 100) * designed)}
          />
          <div className="flex justify-between font-mono-tech text-[10px] text-slate-400">
            <span>Dead {DEAD_M.toFixed(2)}m</span>
            <span>Min {DEAD_M.toFixed(2)}m</span>
            <span>FRL {FRL_M.toFixed(2)}m</span>
          </div>
          <div className="flex justify-between border-t border-slate-700/50 pt-1 font-mono-tech text-[11px]">
            <span className="text-cyan-300">
              Live <b>{liveMcm.toFixed(2)}</b> Mcum
            </span>
            <span className="text-amber-200">
              Empty <b>{emptyMcm.toFixed(2)}</b> Mcum
            </span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => setGatePcts([0, 0, 0, 0, 0])}
            className="cursor-pointer rounded-xl border border-rose-500/40 bg-rose-950/75 px-2 py-2 font-mono-tech text-[11px] font-bold tracking-wide text-rose-200 hover:bg-rose-900/90"
          >
            ALL 5 OFF
          </button>
          <button
            type="button"
            onClick={() => {
              setGatePcts([0, 50, 50, 50, 0]);
              setCam('spillway');
            }}
            className="cursor-pointer rounded-xl border border-amber-500/40 bg-amber-950/75 px-2 py-2 font-mono-tech text-[11px] font-bold tracking-wide text-amber-200 hover:bg-amber-900/90"
          >
            GATES 2–4 ON
          </button>
          <button
            type="button"
            onClick={() => {
              setGatePcts([100, 100, 100, 100, 100]);
              setCam('spillway');
            }}
            className="cursor-pointer rounded-xl border border-emerald-500/40 bg-emerald-950/75 px-2 py-2 font-mono-tech text-[11px] font-bold tracking-wide text-emerald-200 hover:bg-emerald-900/90"
          >
            ALL 5 100%
          </button>
        </div>

        <div className="flex shrink-0 flex-col gap-2.5 pb-1">
          {gatePcts.map((pct, i) => {
            const on = pct > 0.5;
            const q = gateQs[i];
            return (
              <div key={i} className="shrink-0 rounded-xl border border-slate-700/60 bg-slate-900/80 p-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${on ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-slate-500'}`} />
                    <span className="font-mono-tech text-[11px] font-bold text-slate-100">Gate {String(i + 1).padStart(2, '0')}</span>
                  </div>
                  <span className="font-mono-tech text-[10px] text-slate-300">
                    {q.toFixed(1)} m³/s | {on ? `ON ${Math.round(pct)}%` : 'OFF 0%'}
                  </span>
                </div>
                <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full ${on ? 'bg-sky-400' : 'bg-slate-600'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <input type="range" min={0} max={100} step={1} value={pct} onChange={(e) => setPct(i, Number(e.target.value))} />
              </div>
            );
          })}
        </div>
      </aside>
      )}

      <nav className={`${glass} absolute bottom-3 left-1/2 z-30 flex max-w-[96vw] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-2xl p-1.5`}>
        {CAMS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCam(c.id)}
            className={`whitespace-nowrap rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
              cam === c.id
                ? 'border-sky-400/50 bg-sky-500/25 text-sky-200'
                : 'border-transparent text-slate-300 hover:bg-slate-800/80'
            }`}
          >
            {c.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
