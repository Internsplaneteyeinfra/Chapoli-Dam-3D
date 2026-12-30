/**
 * Pimpalgaon Joge gate hydraulics: the same figures and formulas as
 * public/pimpalgaon-dam-simulator.html, so both screens show the same numbers.
 */
export const DEAD_M = 682.29;
export const FRL_M = 686.93;
export const SILL_M = 681.93;
const DEAD_MCM = 125.19;
export const NUM_GATES = 5;
export const GATE_W_M = 12;
export const GATE_H_M = 5;
const GATE_CD = 0.6;

/** Gross storage (Mcum) against water level, dead storage to full */
const CURVE: [elevation: number, mcm: number][] = [
  [682.29, 125.149], [682.5, 129.319], [682.75, 134.373], [683, 139.522], [683.25, 144.761], [683.5, 150.085],
  [683.75, 155.476], [684, 160.926], [684.25, 166.441], [684.5, 172.023], [684.75, 178.375], [685, 184.781],
  [685.25, 191.229], [685.5, 197.713], [685.75, 204.232], [686, 210.776], [686.25, 217.347], [686.5, 223.944],
  [686.75, 230.575], [686.93, 235.37]
];

export function elevationFor(liveMcm: number): number {
  const v = DEAD_MCM + Math.max(0, liveMcm);
  const i = CURVE.findIndex(p => p[1] >= v);
  if (i === 0) return CURVE[0][0];
  if (i < 0) return CURVE[CURVE.length - 1][0];
  const [a, b] = [CURVE[i - 1], CURVE[i]];
  return a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
}

/** Radial-gate orifice at an opening (0–1) and water level. Nothing below the sill. */
export function gateDischarge(open: number, elevation: number): number {
  const head = elevation - SILL_M;
  if (!(open > 0.004) || head <= 0.05) return 0;
  return GATE_CD * GATE_W_M * Math.min(Math.min(1, open) * GATE_H_M, head) * Math.sqrt(2 * 9.80665 * head);
}

/** Water out, and left in the live pool, after the gates stand at these openings for a time */
export function drain(liveMcm: number, seconds: number, open: number[]): { out: number; remain: number } {
  let remain = Math.max(0, liveMcm);
  let out = 0;
  const steps = Math.max(1, Math.min(400, Math.round(seconds / 30) || 1));
  for (let i = 0; i < steps && remain > 0.001 && seconds > 0; i++) {
    const elevation = elevationFor(remain);
    const q = open.reduce((sum, o) => sum + gateDischarge(o, elevation), 0);
    const step = Math.min(remain, (q * (seconds / steps)) / 1e6);
    out += step;
    remain -= step;
  }
  return { out, remain };
}

/** Hours until the live pool is gone with every gate fully open */
export function hoursToEmpty(liveMcm: number): number {
  let live = Math.max(0, liveMcm);
  let hours = 0;
  for (let i = 0; i < 500 && live > 0.04; i++) {
    const q = NUM_GATES * gateDischarge(1, elevationFor(live));
    if (q < 0.8) break;
    const step = Math.min(live, Math.max(0.04, live * 0.025));
    hours += (step * 1e6) / q / 3600;
    live -= step;
  }
  return hours;
}
