import React, { useEffect, useState } from 'react';
import pimpalgaonLogo from '../../assets/pimpalgaon-logo.png';

export type PimpalgaonLoadPhase = 'data' | 'scene';

const DATA_STEPS = [
  'Fetching basin survey and DEM',
  'Loading Sentinel-2 water depth',
  'Reading vegetation and OSM layers'
];

const SCENE_STEPS = [
  'Building the 3D terrain mesh',
  'Carving the reservoir basin',
  'Placing Pimpalgaon Joga Dam',
  'Lighting water, roads and catchment'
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
      setStep((s) => Math.min(s + 1, steps.length - 1));
    }, 2400);
    return () => window.clearInterval(id);
  }, [phase, steps.length]);

  const base = phase === 'data' ? 18 : 52;
  const progress = Math.min(96, base + ((step + 1) / steps.length) * (phase === 'data' ? 28 : 42));
  const waterY = 112 - (progress / 100) * 70;

  return (
    <div className="pj-loader" role="status" aria-live="polite" aria-busy="true">
      <div className="pj-loader-sky" aria-hidden />
      <div className="pj-loader-ridge" aria-hidden />
      <div className="pj-loader-card">
        <img className="pj-loader-mark" src={pimpalgaonLogo} alt="" />
        <svg className="pj-loader-basin" viewBox="0 0 320 168" aria-hidden>
          <defs>
            <linearGradient id="pjWater" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#b8ecff" />
              <stop offset="55%" stopColor="#2b9fd0" />
              <stop offset="100%" stopColor="#0b4a66" />
            </linearGradient>
            <linearGradient id="pjWall" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#9a8060" />
              <stop offset="50%" stopColor="#e7d7b8" />
              <stop offset="100%" stopColor="#7d6548" />
            </linearGradient>
            <clipPath id="pjPool">
              <path d="M36 36 C92 28 228 28 284 36 L248 118 H72 Z" />
            </clipPath>
          </defs>
          <path d="M0 70 C48 18 92 22 128 52 L72 118 H0 Z" fill="#1c3d2a" />
          <path d="M320 70 C272 16 226 22 192 52 L248 118 H320 Z" fill="#234833" />
          <g clipPath="url(#pjPool)">
            <rect className="pj-loader-water" x="30" y={waterY} width="260" height="100" fill="url(#pjWater)" />
            <ellipse className="pj-loader-ripple" cx="160" cy={waterY + 6} rx="70" ry="8" />
            <ellipse className="pj-loader-ripple pj-loader-ripple-2" cx="160" cy={waterY + 6} rx="70" ry="8" />
          </g>
          <path d="M72 102 L88 154 H232 L248 102 Z" fill="url(#pjWall)" />
          <path d="M68 98 H252 L244 106 H76 Z" fill="#f3ead6" />
          <path d="M112 112 v28 M160 110 v32 M208 112 v28" stroke="rgba(70,48,24,0.28)" strokeWidth="2" />
          <path d="M160 102 v-10" stroke="#f8fafc" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
        </svg>
        <h1 className="pj-loader-title">Pimpalgaon Joga Dam</h1>
        <p className="pj-loader-kicker">Junnar reservoir, Kukadi basin</p>
        <div className="pj-loader-meter">
          <div className="pj-loader-bar">
            <div className="pj-loader-bar-fill" style={{ width: `${progress}%` }} />
          </div>
          <span className="pj-loader-pct">{Math.round(progress)}%</span>
        </div>
        <ol className="pj-loader-steps">
          {steps.map((label, i) => (
            <li key={label} className={i === step ? 'is-now' : i < step ? 'is-done' : undefined}>
              {label}
            </li>
          ))}
        </ol>
        <p className="pj-loader-hint">The scene stays covered until the dam and basin are ready.</p>
      </div>
    </div>
  );
};
