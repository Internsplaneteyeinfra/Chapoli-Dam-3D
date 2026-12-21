import React, { useEffect, useState } from 'react';

export type PimpalgaonLoadPhase = 'data' | 'scene';

const DATA_STEPS = [
  'Fetching basin survey and DEM…',
  'Loading Sentinel-2 water depth…',
  'Reading vegetation and OSM layers…'
];

const SCENE_STEPS = [
  'Building the 3D terrain mesh…',
  'Carving the reservoir basin…',
  'Placing Pimpalgaon Joga Dam…',
  'Lighting water, roads and catchment…'
];

interface PimpalgaonSceneLoaderProps {
  phase: PimpalgaonLoadPhase;
}

export const PimpalgaonSceneLoader: React.FC<PimpalgaonSceneLoaderProps> = ({ phase }) => {
  const steps = phase === 'data' ? DATA_STEPS : SCENE_STEPS;
  const [step, setStep] = useState(0);

  useEffect(() => {
    setStep(0);
    const id = window.setInterval(() => {
      setStep((s) => (s + 1) % steps.length);
    }, 2200);
    return () => window.clearInterval(id);
  }, [phase, steps.length]);

  const progress = phase === 'data' ? 28 + step * 10 : 58 + step * 9;

  return (
    <div className="pj-loader" role="status" aria-live="polite" aria-busy="true">
      <div className="pj-loader-glow" />
      <div className="pj-loader-card">
        <svg className="pj-loader-logo" viewBox="0 0 64 64" fill="none" aria-hidden>
          <path
            d="M8 34 H18 L22 22 L28 44 L34 28 L40 36 H56"
            stroke="rgba(248, 250, 252, 0.95)"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <div className="pj-loader-ring" aria-hidden>
          <span />
        </div>
        <h1 className="pj-loader-title">Pimpalgaon Joga Dam</h1>
        <p className="pj-loader-kicker">3D digital twin · ~10 km basin</p>
        <div className="pj-loader-bar">
          <div className="pj-loader-bar-fill" style={{ width: `${Math.min(96, progress)}%` }} />
        </div>
        <p className="pj-loader-step">{steps[step]}</p>
        <p className="pj-loader-hint">This can take a little while on first load. The scene stays covered until the dam is ready.</p>
      </div>
    </div>
  );
};
