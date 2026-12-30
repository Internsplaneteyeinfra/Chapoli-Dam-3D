/* The KML AOI radar in a React view. The drawing lives in public/kml-radar.js, which the
   stand-alone 3D pages use too, so every view shows the same one. */
import { useEffect, useRef, type CSSProperties, type SyntheticEvent } from 'react';

export interface RadarView {
  lon: number; lat: number; camLon: number; camLat: number;
  /** Water level in the view, metres; NaN when there is no real figure. */
  level: number;
}

declare global {
  interface Window { createKmlRadar?: (host: HTMLElement, getView: () => RadarView | null) => () => void }
}

const keep = (e: SyntheticEvent) => e.stopPropagation();

export function KmlRadar({ getView, style, className }: { getView: () => RadarView | null; style?: CSSProperties; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(getView);
  latest.current = getView;

  useEffect(() => {
    if (!host.current) return;
    return window.createKmlRadar?.(host.current, () => latest.current());
  }, []);

  // Pointer events stay here, so using the radar never picks or drags the scene under it
  return <div ref={host} className={className} style={style} onClick={keep} onPointerDown={keep} onMouseMove={keep} onWheel={keep} />;
}
