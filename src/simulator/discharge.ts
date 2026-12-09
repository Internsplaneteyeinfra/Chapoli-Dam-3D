/**
 * Standalone demo discharge module for the Dam Discharge Simulator.
 *
 * Mode: free-flow sluice / orifice approximation (SIMULATED).
 * Q = Cd * b * a * sqrt(2 * g * H1) when free-flow conditions are met.
 *
 * Replace `computeGateDischarge` with validated per-gate rating curves/tables
 * for a real dam (see config.hydraulics.ratingCurveHook).
 */

export interface GateHydroInput {
  /** Gate clear opening height a (m) — from animated lift */
  opening_m: number;
  /** Bay width b (m) */
  width_m: number;
  /** Sill elevation (m, shared datum) */
  sillElevation_m: number;
  /** Upstream water surface elevation (m) */
  upstreamWaterLevel_m: number;
  /** Downstream / tailwater elevation (m) */
  downstreamWaterLevel_m: number;
  /** Discharge coefficient Cd (dimensionless) */
  Cd: number;
  /** Gravity (m/s²) */
  g_m_s2: number;
  /** Treat openings below this as closed */
  minOpening_m: number;
  /** Max y_t / y1 for free-flow demo; above → unsupported */
  submergenceLimit: number;
}

export type FlowRegime = 'closed' | 'free_flow' | 'unsupported_submerged' | 'invalid';

export interface GateHydroResult {
  Q_m3s: number;
  regime: FlowRegime;
  /** Head on orifice H1 = upstream − sill (m) */
  H1_m: number;
  /** Tailwater depth above sill (m) */
  yt_m: number;
  message: string;
}

function finite(n: number): boolean {
  return Number.isFinite(n);
}

/**
 * Demo free-flow sluice calculation. Returns exactly 0 when opening ≤ minOpening.
 * Does not invent submerged-flow formulas — flags unsupported cases.
 */
export function computeGateDischarge(input: GateHydroInput): GateHydroResult {
  const {
    opening_m,
    width_m,
    sillElevation_m,
    upstreamWaterLevel_m,
    downstreamWaterLevel_m,
    Cd,
    g_m_s2,
    minOpening_m,
    submergenceLimit
  } = input;

  const invalid = (...vals: number[]) => vals.some((v) => !finite(v) || v < 0);

  if (invalid(width_m, Cd, g_m_s2, minOpening_m) || !finite(opening_m) || opening_m < 0) {
    return {
      Q_m3s: 0,
      regime: 'invalid',
      H1_m: 0,
      yt_m: 0,
      message: 'Invalid inputs — discharge set to 0'
    };
  }

  const H1 = upstreamWaterLevel_m - sillElevation_m;
  const yt = Math.max(0, downstreamWaterLevel_m - sillElevation_m);

  if (!finite(H1) || H1 <= 0) {
    return {
      Q_m3s: 0,
      regime: 'invalid',
      H1_m: H1,
      yt_m: yt,
      message: 'Upstream level at or below sill — no free-flow head'
    };
  }

  if (opening_m <= minOpening_m) {
    return {
      Q_m3s: 0,
      regime: 'closed',
      H1_m: H1,
      yt_m: yt,
      message: 'Gate closed (SIMULATED)'
    };
  }

  const a = Math.min(opening_m, H1);
  const subRatio = yt / H1;
  if (subRatio > submergenceLimit) {
    return {
      Q_m3s: 0,
      regime: 'unsupported_submerged',
      H1_m: H1,
      yt_m: yt,
      message: `Submerged ratio ${(subRatio * 100).toFixed(0)}% exceeds demo free-flow limit — use rated curve`
    };
  }

  const Q = Cd * width_m * a * Math.sqrt(2 * g_m_s2 * H1);
  if (!finite(Q) || Q < 0) {
    return {
      Q_m3s: 0,
      regime: 'invalid',
      H1_m: H1,
      yt_m: yt,
      message: 'Computation produced non-finite discharge'
    };
  }

  return {
    Q_m3s: Q,
    regime: 'free_flow',
    H1_m: H1,
    yt_m: yt,
    message: 'Free-flow sluice demo (SIMULATED)'
  };
}

export function sumDischarge(values: number[]): number {
  let s = 0;
  for (const v of values) {
    if (finite(v) && v > 0) s += v;
  }
  return s;
}

/** Opening fraction 0–1 → vertical lift (m). At 0.5 returns exactly travel/2. */
export function liftFromOpeningPct(opening_pct: number, travel_m: number): number {
  const t = Math.min(100, Math.max(0, opening_pct)) / 100;
  return t * travel_m;
}

export function openingPctFromLift(lift_m: number, travel_m: number): number {
  if (travel_m <= 0) return 0;
  return Math.min(100, Math.max(0, (lift_m / travel_m) * 100));
}
