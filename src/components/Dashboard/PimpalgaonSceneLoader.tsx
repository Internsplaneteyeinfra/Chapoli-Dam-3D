import React, { useEffect, useRef, useState } from 'react';
import pimpalgaonLogo from '../../assets/pimpalgaon-logo.png';
import loaderVideo from '../../assets/pimpalgaon-loading.mp4';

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
  sceneReady?: boolean;
  onDone?: () => void;
}

export const PimpalgaonSceneLoader: React.FC<PimpalgaonSceneLoaderProps> = ({
  phase,
  sceneReady = false,
  onDone
}) => {
  const steps = phase === 'data' ? DATA_STEPS : SCENE_STEPS;
  const [step, setStep] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playedOnceRef = useRef(false);
  const doneRef = useRef(false);
  const sceneReadyRef = useRef(sceneReady);
  const onDoneRef = useRef(onDone);

  sceneReadyRef.current = sceneReady;
  onDoneRef.current = onDone;

  useEffect(() => {
    setStep(0);
    const id = window.setInterval(() => {
      setStep((s) => Math.min(s + 1, steps.length - 1));
    }, 2400);
    return () => window.clearInterval(id);
  }, [phase, steps.length]);

  useEffect(() => {
    if (doneRef.current) return;
    if (sceneReady && playedOnceRef.current) {
      doneRef.current = true;
      onDoneRef.current?.();
    }
  }, [sceneReady]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    el.muted = true;
    el.defaultMuted = true;
    el.loop = false;
    el.playsInline = true;

    const finishIfReady = () => {
      playedOnceRef.current = true;
      if (doneRef.current) return;
      if (!sceneReadyRef.current) return;
      doneRef.current = true;
      onDoneRef.current?.();
    };

    const play = () => {
      if (doneRef.current) return;
      el.muted = true;
      const run = el.play();
      if (run) void run.catch(() => undefined);
    };

    const onEnded = () => {
      finishIfReady();
      if (!doneRef.current) {
        el.currentTime = 0;
        play();
      }
    };

    const onPause = () => {
      if (doneRef.current) return;
      if (el.ended || (el.duration > 0 && el.currentTime >= el.duration - 0.05)) return;
      play();
    };

    play();
    el.addEventListener('canplay', play);
    el.addEventListener('ended', onEnded);
    el.addEventListener('pause', onPause);
    el.addEventListener('stalled', play);
    document.addEventListener('visibilitychange', play);
    window.addEventListener('focus', play);

    const keep = window.setInterval(() => {
      if (doneRef.current) return;
      if (el.ended) {
        onEnded();
        return;
      }
      if (el.paused) play();
    }, 400);

    return () => {
      window.clearInterval(keep);
      el.removeEventListener('canplay', play);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('stalled', play);
      document.removeEventListener('visibilitychange', play);
      window.removeEventListener('focus', play);
    };
  }, []);

  const base = phase === 'data' ? 18 : 52;
  const progress = sceneReady
    ? 100
    : Math.min(96, base + ((step + 1) / steps.length) * (phase === 'data' ? 28 : 42));

  return (
    <div className="pj-loader" role="status" aria-live="polite" aria-busy="true">
      <video
        ref={videoRef}
        className="pj-loader-video"
        src={loaderVideo}
        autoPlay
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        aria-hidden
      />
      <div className="pj-loader-veil" aria-hidden />
      <div className="pj-loader-card">
        <img className="pj-loader-mark" src={pimpalgaonLogo} alt="" />
        <h1 className="pj-loader-title">Pimpalgaon Joga Dam</h1>
        <p className="pj-loader-kicker">{sceneReady ? 'Opening the basin' : steps[step]}</p>
        <div className="pj-loader-meter">
          <div className="pj-loader-bar">
            <div className="pj-loader-bar-fill" style={{ width: `${progress}%` }} />
          </div>
          <span className="pj-loader-pct">{Math.round(progress)}%</span>
        </div>
      </div>
    </div>
  );
};
