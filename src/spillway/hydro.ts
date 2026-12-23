export const DEAD_M = 682.29;
export const FRL_M = 686.93;
export const SILL_M = 681.93;
export const DEAD_MCM = 125.19;
export const LIVE_CAP_MCM = 110.15;
export const GATE_W_M = 12;
export const GATE_H_M = 5;
export const GATE_CD = 0.6;
export const G_MS2 = 9.80665;
export const NUM_GATES = 5;
export const DEFAULT_LIVE_MCM = 65.17;
export const DAM_LAT = 19.3148;
export const DAM_LON = 73.8848;

export const STORAGE_CURVE: { e: number; v: number }[] = [
  { e: 682.29, v: 125.149 }, { e: 682.5, v: 129.319 }, { e: 682.75, v: 134.373 },
  { e: 683.0, v: 139.522 }, { e: 683.25, v: 144.761 }, { e: 683.5, v: 150.085 },
  { e: 683.75, v: 155.476 }, { e: 684.0, v: 160.926 }, { e: 684.25, v: 166.441 },
  { e: 684.5, v: 172.023 }, { e: 684.75, v: 178.375 }, { e: 685.0, v: 184.781 },
  { e: 685.25, v: 191.229 }, { e: 685.5, v: 197.713 }, { e: 685.75, v: 204.232 },
  { e: 686.0, v: 210.776 }, { e: 686.25, v: 217.347 }, { e: 686.5, v: 223.944 },
  { e: 686.75, v: 230.575 }, { e: 686.93, v: 235.37 }
];

function lerpCurve(x: number, keyIn: 'e' | 'v', keyOut: 'e' | 'v'): number {
  const pts = STORAGE_CURVE;
  if (x <= pts[0][keyIn]) return pts[0][keyOut];
  const last = pts[pts.length - 1];
  if (x >= last[keyIn]) return last[keyOut];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (x >= a[keyIn] && x <= b[keyIn]) {
      const t = (x - a[keyIn]) / Math.max(1e-9, b[keyIn] - a[keyIn]);
      return a[keyOut] + t * (b[keyOut] - a[keyOut]);
    }
  }
  return last[keyOut];
}

export function elevFromLiveMcm(liveMcm: number): number {
  return lerpCurve(DEAD_MCM + Math.max(0, liveMcm), 'v', 'e');
}

export function liveMcmFromElev(elev: number): number {
  return Math.max(0, lerpCurve(elev, 'e', 'v') - DEAD_MCM);
}

/** Radial-gate orifice. Q = 0 if closed or below sill. */
export function gateDischarge_m3s(openFrac: number, elevM: number): number {
  const H = elevM - SILL_M;
  if (!(openFrac > 0.004) || H <= 0.05) return 0;
  const a = Math.min(Math.max(0, openFrac) * GATE_H_M, H);
  return GATE_CD * GATE_W_M * a * Math.sqrt(2 * G_MS2 * H);
}

export function hoursToEmptyAlongCurve(liveMcm: number): number {
  let live = Math.max(0, liveMcm);
  let hours = 0;
  for (let i = 0; i < 500 && live > 0.04; i++) {
    const q = NUM_GATES * gateDischarge_m3s(1, elevFromLiveMcm(live));
    if (q < 0.8) break;
    const step = Math.min(live, Math.max(0.04, live * 0.025));
    hours += (step * 1e6) / q / 3600;
    live -= step;
  }
  return hours;
}

export function drainForSeconds(liveStart: number, seconds: number, fracs: number[]): number {
  let live = Math.max(0, liveStart);
  let out = 0;
  const steps = Math.max(40, Math.min(400, Math.round(seconds / 30)));
  const dt = seconds / Math.max(1, steps);
  for (let i = 0; i < steps && live > 0.001; i++) {
    const elev = elevFromLiveMcm(live);
    let q = 0;
    for (const f of fracs) q += gateDischarge_m3s(f, elev);
    const dV = (q * dt) / 1e6;
    const take = Math.min(live, dV);
    out += take;
    live -= take;
  }
  return out;
}

export const m3sToCfs = (q: number) => q * 35.3147;

export const AOI_BOUNDS: [number, number][] = [
  [73.79526777565314, 19.37381065529257],
  [73.79583750890041, 19.32626781789419],
  [73.79796261118939, 19.28730646077045],
  [73.89042943195633, 19.29130391871035],
  [73.88239080779975, 19.37447101636715]
];
