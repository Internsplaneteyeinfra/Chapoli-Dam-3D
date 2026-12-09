import React, { useEffect, useRef, useState } from 'react';
import damConfig from '@dam-config';
import type { DamConfig, GateRuntimeState, SimFrameExtras } from './types';
import { DamScene } from './DamScene';
import './simulator.css';

const cfg = damConfig as unknown as DamConfig;

function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

export const SimulatorApp: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<DamScene | null>(null);
  const [selected, setSelected] = useState(1); // Gate 2 default (matches preview)
  const [states, setStates] = useState<GateRuntimeState[]>([]);
  const [totalQ, setTotalQ] = useState(0);
  const [downSim, setDownSim] = useState(cfg.geometry.tailwaterElevation_m);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [slider, setSlider] = useState(cfg.gates[1].defaultOpening_pct);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let scene: DamScene | null = null;
    let alive = true;

    const boot = async () => {
      try {
        scene = new DamScene(canvas, cfg);
        sceneRef.current = scene;
        const resize = () => {
          const parent = canvas.parentElement;
          if (!parent || !scene) return;
          scene.resize(parent.clientWidth, parent.clientHeight);
        };
        resize();
        window.addEventListener('resize', resize);

        // The scene reports every frame; the panel only needs ~10 updates per second.
        // Re-rendering React on every animation frame competed with camera input.
        let hudAt = 0;
        scene.onFrame = (s, total, extras: SimFrameExtras) => {
          if (!alive) return;
          const now = performance.now();
          if (now - hudAt < 100) return;
          hudAt = now;
          setStates(s);
          setTotalQ(total);
          if (extras) setDownSim(extras.downstreamSim_m);
        };

        await scene.load('/models/dam.glb');
        if (!alive) {
          scene.dispose();
          return;
        }
        (window as unknown as { __damScene?: DamScene }).__damScene = scene;
        setLoading(false);
        scene.start();

        return () => window.removeEventListener('resize', resize);
      } catch (err) {
        console.error(err);
        if (alive) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load dam model');
          setLoading(false);
        }
      }
    };

    void boot();
    return () => {
      alive = false;
      scene?.dispose();
      sceneRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (states[selected]) setSlider(Math.round(states[selected].currentOpening_pct));
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const applySlider = (pct: number) => {
    setSlider(pct);
    sceneRef.current?.setTarget(selected, pct);
  };

  const sel = states[selected];

  return (
    <div className="dds-root">
      <header className="dds-header">
        <div className="dds-brand">
          <span className="dds-wave" aria-hidden />
          <h1>Dam Discharge Simulator</h1>
        </div>
        <p className="dds-badge">SIMULATED estimates · demo geometry</p>
      </header>

      <div className="dds-body">
        <section className="dds-viewport" aria-label="3D dam view">
          <canvas ref={canvasRef} className="dds-canvas" />
          {loading && !loadError && <div className="dds-overlay">Loading dam model…</div>}
          {loadError && (
            <div className="dds-overlay dds-error" role="alert">
              <strong>Model / WebGL error</strong>
              <p>{loadError}</p>
              <p>Generate the GLB with <code>node scripts/generate_dam_glb.mjs</code> or Blender, then reload.</p>
            </div>
          )}
          <div className="dds-sim-tag">Simulation preview</div>
          <div className="dds-cam-presets" role="group" aria-label="Camera presets">
            {(
              [
                ['front', 'Front'],
                ['side', 'Side'],
                ['riverLevel', 'River level'],
                ['overview', 'Overview'],
                ['reset', 'Reset']
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" onClick={() => sceneRef.current?.setPreset(id)}>
                {label}
              </button>
            ))}
          </div>
        </section>

        <aside className="dds-panel" aria-label="Gate controls">
          <h2>Gate Controls</h2>

          <label className="dds-field">
            <span>Selected gate</span>
            <select
              value={selected}
              onChange={(e) => setSelected(Number(e.target.value))}
              aria-label="Select gate"
            >
              {cfg.gates.map((g, i) => (
                <option key={g.id} value={i}>{g.label}</option>
              ))}
            </select>
          </label>

          <label className="dds-field">
            <span>Gate opening</span>
            <div className="dds-slider-row">
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={slider}
                onChange={(e) => applySlider(Number(e.target.value))}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={slider}
                aria-label={`${cfg.gates[selected].label} opening percent`}
              />
              <output className="dds-pct">{slider}%</output>
            </div>
          </label>

          <div className="dds-actions">
            <button type="button" className="dds-btn ghost" onClick={() => applySlider(0)}>Close</button>
            <button type="button" className="dds-btn primary" onClick={() => applySlider(100)}>Open</button>
          </div>

          <div className="dds-cards">
            <div className="dds-card">
              <span className="dds-card-label">Reservoir level</span>
              <strong>{fmt(cfg.hydraulics.upstreamWaterLevel_m, 1)} m</strong>
              <small>{cfg.meta.elevationDatum}</small>
            </div>
            <div className="dds-card">
              <span className="dds-card-label">Estimated discharge</span>
              <strong>{fmt(sel?.discharge_m3s ?? 0, 2)} m³/s</strong>
              <small>selected gate · SIMULATED</small>
            </div>
          </div>

          <h3>All gates</h3>
          <ul className="dds-status-list">
            {states.map((s, i) => (
              <li key={s.id} className={i === selected ? 'active' : ''}>
                <button type="button" className="dds-status-btn" onClick={() => setSelected(i)}>
                  <span className="dds-num">{i + 1}</span>
                  <span className="dds-status-main">
                    <strong>{s.label}</strong>
                    <em>{fmt(s.currentOpening_pct, 0)}% · {fmt(s.lift_m, 2)} m lift</em>
                  </span>
                  <span className="dds-q">{fmt(s.discharge_m3s, 1)} m³/s</span>
                </button>
                {s.regime === 'unsupported_submerged' && (
                  <p className="dds-warn">{s.message}</p>
                )}
              </li>
            ))}
          </ul>

          <div className="dds-total">
            <span>Total discharge</span>
            <strong>{fmt(totalQ, 2)} m³/s</strong>
          </div>

          <div className="dds-levels">
            <div>
              <span>Upstream</span>
              <strong>{fmt(cfg.hydraulics.upstreamWaterLevel_m, 2)} m</strong>
            </div>
            <div>
              <span>Downstream</span>
              <strong>{fmt(downSim, 2)} m</strong>
              <em className="dds-sim-label">SIMULATED</em>
            </div>
            <div>
              <span>Sill</span>
              <strong>{fmt(cfg.geometry.sillElevation_m, 2)} m</strong>
            </div>
          </div>

          <p className="dds-note">{cfg.meta.note}</p>
        </aside>
      </div>
    </div>
  );
};
