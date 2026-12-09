export interface DamConfig {
  meta: {
    name: string;
    version: string;
    units: string;
    elevationDatum: string;
    note: string;
    glbCacheKey?: string;
  };
  geometry: {
    crestElevation_m: number;
    sillElevation_m: number;
    foundationElevation_m: number;
    crestLength_m: number;
    crestWidth_m: number;
    upstreamFaceRun_m: number;
    downstreamFaceRun_m: number;
    pierThickness_m: number;
    abutmentWidth_m: number;
    deckClearance_m: number;
    chuteLength_m: number;
    chuteDrop_m: number;
    tailwaterElevation_m: number;
    reservoirElevation_m: number;
    bankHeight_m: number;
    riverLength_m?: number;
    reservoirLength_m?: number;
  };
  gates: Array<{
    id: string;
    label: string;
    bayIndex: number;
    width_m: number;
    height_m: number;
    travel_m: number;
    thickness_m: number;
    defaultOpening_pct: number;
  }>;
  hydraulics: {
    mode: string;
    assumptions: string[];
    g_m_s2: number;
    Cd: number;
    upstreamWaterLevel_m: number;
    downstreamWaterLevel_m: number;
    minOpening_m: number;
    submergenceLimit: number;
    ratingCurveHook: string;
    pool?: {
      bedElevation_m: number;
      minElevation_m: number;
      maxElevation_m: number;
      surfaceArea_m2: number;
      outflowK: number;
      timeScale: number;
    };
    sheet?: {
      visualScale: number;
      minThickness_m: number;
      maxThickness_m: number;
      wettedWidthFactor: number;
    };
  };
  animation: {
    gateTravelSpeed_pct_per_s: number;
    foamFade_s: number;
  };
  camera: {
    position: [number, number, number];
    target: [number, number, number];
    presets: Record<string, { position: [number, number, number]; target: [number, number, number] }>;
  };
  nodes: {
    structure: string;
    gates: string[];
    outlets: string[];
    chuteStarts: string[];
    chuteEnds: string[];
    reservoir: string;
    tailwater: string;
  };
}

export interface GateRuntimeState {
  id: string;
  label: string;
  targetOpening_pct: number;
  currentOpening_pct: number;
  lift_m: number;
  discharge_m3s: number;
  regime: string;
  message: string;
}

export interface SimFrameExtras {
  downstreamSim_m: number;
  poolOutflow_m3s: number;
}
