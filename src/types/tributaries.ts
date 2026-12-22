import type { ReservoirOrigin } from './reservoir';

export interface TributarySegment {
  id: string;
  order: number;
  lengthM: number;
  /** KML LineStyle colour as 0–1 RGB (from AABBGGRR). */
  color?: [number, number, number];
  /** Local metres [x east, z south] */
  points: [number, number][];
}

export interface TributaryNetworkPayload {
  source: string;
  crs: string;
  origin: ReservoirOrigin;
  wgs84Bounds: {
    lonMin: number;
    lonMax: number;
    latMin: number;
    latMax: number;
  };
  stats: {
    segments: number;
    points: number;
    lengthKm: number;
    maxOrder: number;
    invalidPts: number;
    swappedPts: number;
    offGridPts: number;
  };
  segments: TributarySegment[];
}
