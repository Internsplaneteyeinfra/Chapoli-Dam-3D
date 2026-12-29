import React, { useEffect, useRef } from 'react';
import loaderVideo from '../../assets/pimpalgaon-loading.mp4';

export type PimpalgaonLoadPhase = 'data' | 'scene';

interface PimpalgaonSceneLoaderProps {
  phase: PimpalgaonLoadPhase;
  sceneReady?: boolean;
  onDone?: () => void;
  /** Fired once the video is really moving, so heavy work can start behind it. */
  onPlaying?: () => void;
}

export const PimpalgaonSceneLoader: React.FC<PimpalgaonSceneLoaderProps> = ({
  phase,
  sceneReady = false,
  onDone,
  onPlaying
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playedOnceRef = useRef(false);
  const doneRef = useRef(false);
  const sceneReadyRef = useRef(sceneReady);
  const onDoneRef = useRef(onDone);

  sceneReadyRef.current = sceneReady;
  onDoneRef.current = onDone;

  useEffect(() => {
    if (doneRef.current || phase !== 'scene') return;
    // Do not let autoplay policy or a late WebGL ready event hold the whole app
    // behind the intro. The scene keeps rendering underneath the short fade.
    if (sceneReady) {
      doneRef.current = true;
      onDoneRef.current?.();
      return;
    }
    const revealTimer = window.setTimeout(() => {
      doneRef.current = true;
      onDoneRef.current?.();
    }, 5000);
    return () => window.clearTimeout(revealTimer);
  }, [phase, sceneReady]);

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

  return (
    <div className="pj-loader" role="status" aria-label="Loading Pimpalgaon Joge Dam" aria-busy="true">
      <video
        ref={videoRef}
        className="pj-loader-video"
        src={loaderVideo}
        poster="/pimpalgaon-loading-poster.jpg"
        onPlaying={onPlaying}
        autoPlay
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        aria-hidden
      />
    </div>
  );
};
