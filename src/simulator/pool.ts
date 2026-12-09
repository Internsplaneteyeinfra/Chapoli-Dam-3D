/**
 * Demo sheet sizing and downstream stage–storage (SIMULATED).
 * Does not replace rated hydraulic curves.
 */

export interface SheetSizeInput {
  Q_m3s: number;
  /** Bay / wetted width (m) */
  width_m: number;
  /** Local mean velocity (m/s) */
  velocity_m_s: number;
  /** Gate gap at the outlet (m) — upper bound at the nappe */
  gap_m: number;
  minThickness_m?: number;
  maxThickness_m?: number;
}

export interface SheetSize {
  area_m2: number;
  thickness_m: number;
  width_m: number;
}

export function localVelocity_m_s(
  drop_m: number,
  g_m_s2: number,
  min_m_s = 4,
  max_m_s = 14
): number {
  const v = Math.sqrt(Math.max(0, 2 * g_m_s2 * Math.max(0, drop_m)));
  return Math.min(max_m_s, Math.max(min_m_s, v * 0.55 + min_m_s * 0.45));
}

/**
 * Flow area A = Q / v, thickness = A / width, clamped to the gate gap at the outlet.
 */
export function sheetSizeFromDischarge(input: SheetSizeInput): SheetSize {
  const minT = input.minThickness_m ?? 0.04;
  const maxT = input.maxThickness_m ?? 2.8;
  const width = Math.max(0.5, input.width_m);
  const v = Math.max(0.5, input.velocity_m_s);
  if (!(input.Q_m3s > 0)) {
    return { area_m2: 0, thickness_m: 0, width_m: width };
  }
  const area = input.Q_m3s / v;
  let thickness = area / width;
  const gap = Math.max(0, input.gap_m);
  if (gap > 0) thickness = Math.min(thickness, gap);
  thickness = Math.min(maxT, Math.max(minT, thickness));
  return { area_m2: area, thickness_m: thickness, width_m: width };
}

export interface PoolConfig {
  bedElevation_m: number;
  minElevation_m: number;
  maxElevation_m: number;
  /** Horizontal water-surface area used for stage–storage (m²) */
  surfaceArea_m2: number;
  /** Outflow Q = k * (stage − bed)^1.5  (m³/s) */
  outflowK: number;
  /** Demo time acceleration so the pool moves in seconds, not hours */
  timeScale: number;
}

export interface PoolState {
  volume_m3: number;
  elevation_m: number;
  outflow_m3s: number;
}

export function volumeFromStage(elev_m: number, cfg: PoolConfig): number {
  const h = Math.max(0, elev_m - cfg.bedElevation_m);
  return h * cfg.surfaceArea_m2;
}

export function stageFromVolume(volume_m3: number, cfg: PoolConfig): number {
  const h = Math.max(0, volume_m3) / Math.max(1, cfg.surfaceArea_m2);
  return Math.min(cfg.maxElevation_m, cfg.bedElevation_m + h);
}

export function poolOutflow_m3s(elev_m: number, cfg: PoolConfig): number {
  const h = Math.max(0, elev_m - cfg.bedElevation_m);
  return cfg.outflowK * Math.pow(h, 1.5);
}

/** Steady stage where channel outflow matches arriving discharge. */
export function equilibriumStage_m(Qin_m3s: number, cfg: PoolConfig): number {
  if (!(Qin_m3s > 1e-6)) return cfg.minElevation_m;
  const h = Math.pow(Qin_m3s / Math.max(1e-6, cfg.outflowK), 1 / 1.5);
  const elev = cfg.bedElevation_m + h;
  return Math.min(cfg.maxElevation_m, Math.max(cfg.minElevation_m, elev));
}

/** Forward-Euler pool step. Returns a new state. */
export function stepPool(state: PoolState, dt_s: number, inflow_m3s: number, cfg: PoolConfig): PoolState {
  const dt = Math.max(0, dt_s) * Math.max(0.1, cfg.timeScale);
  const Qin = Math.max(0, inflow_m3s);
  const Qout = poolOutflow_m3s(state.elevation_m, cfg);
  let vol = state.volume_m3 + (Qin - Qout) * dt;
  const minV = volumeFromStage(cfg.minElevation_m, cfg);
  const maxV = volumeFromStage(cfg.maxElevation_m, cfg);
  vol = Math.min(maxV, Math.max(minV, vol));
  const elev = stageFromVolume(vol, cfg);
  return {
    volume_m3: vol,
    elevation_m: elev,
    outflow_m3s: poolOutflow_m3s(elev, cfg)
  };
}

export function initialPool(cfg: PoolConfig): PoolState {
  const elev = cfg.minElevation_m;
  return {
    volume_m3: volumeFromStage(elev, cfg),
    elevation_m: elev,
    outflow_m3s: poolOutflow_m3s(elev, cfg)
  };
}

/** Chute travel speed in path-parameter units per second (0–1 over the sheet). */
export function pathAdvancePerSecond(length_m: number, velocity_m_s: number, min_s = 1.1, max_s = 2.6): number {
  const t = length_m / Math.max(1, velocity_m_s);
  const dur = Math.min(max_s, Math.max(min_s, t * 0.35));
  return 1 / dur;
}
