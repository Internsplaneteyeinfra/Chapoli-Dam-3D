export interface ChainagePoint {
  chainage_m: number;
  lon: number;
  lat: number;
  x: number;
  z: number;
}

export interface ChainagePayload {
  source: string;
  datum: string;
  origin: { x: number; y: number; lon: number; lat: number; crs: string };
  step_m: number;
  length_m: number;
  count: number;
  points: ChainagePoint[];
}
