export type DataProvenance = 
  | 'OBSERVED' 
  | 'DERIVED' 
  | 'MODELLED' 
  | 'INTERPOLATED' 
  | 'SIMULATED' 
  | 'ASSUMED' 
  | 'UNAVAILABLE';

export interface ReservoirOrigin {
  x: number; // UTM Easting (EPSG:32643)
  y: number; // UTM Northing (EPSG:32643)
  lon: number;
  lat: number;
  crs: string;
}

export interface TankBoundary {
  area_m2: number;
  area_ha: number;
  perimeter_m: number;
  bounds_32643?: [number, number, number, number] | number[];
  bounds_32642?: [number, number, number, number] | number[];
  coords_wgs84: [number, number][];
  coords_local: [number, number][];
}

export interface DamGeometry {
  name: string;
  type: string;
  topOfDam_m: number;
  crestLength_m: number;
  calculatedCrestLength_m: number;
  crestWidth_m: number;
  structuralHeight_m: number;
  deepestBedLevel_m: number;
  spillwayCrest_m: number;
  spillwayType: string;
  maxHeadOverSpillway_m: number;
  maxWaterLevel_m: number;
  fullReservoirLevel_m: number;
  minDrawdownLevel_m: number;
  northAbutmentLocal: [number, number];
  southAbutmentLocal: [number, number];
  /**
   * Densified dam crest centreline in local scene metres [x, z], north→south.
   * DERIVED from OSM way 1302226048 (satellite-aligned footprint).
   */
  centreline_local?: [number, number][];
  /** Cumulative chainage (m) matching centreline_local */
  centreline_chainage_m?: number[];
  upstreamSlope: number;
  downstreamSlope: number;
  status: string;
  /** Height as documented, when the model uses a rounded design height */
  documentedHeight_m?: number;
  /** Lowest foundation level along the axis (m MSL) */
  foundationLevel_m?: number;
  /** Natural ground under the axis: [chainage from the north abutment (m), elevation (m MSL)] */
  foundationProfile?: [number, number][];
  /** Height check at the deepest point of each third of the axis */
  heightSections?: DamHeightSection[];
  /**
   * Spillway / crest-gate metadata. Gate count and bay placement are ASSUMED from visual
   * reference when no surveyed spillway drawing exists. Chainages are metres along centreline.
   */
  spillway?: {
    chainageFrom_m: number;
    chainageTo_m: number;
    crest_m: number;
    gates: number;
    pierWidth_m: number;
    chuteLength_m: number;
    stillingLength_m: number;
    provenance: DataProvenance;
    note?: string;
  };
  /** Provenance of each dam dimension (crest width and slopes are drawing assumptions where not published) */
  provenance?: Partial<Record<string, DataProvenance>>;
  /** Official map pin often sits inside the pool; axis uses OSM way / survey, not that pin. */
  officialReference?: { lat: number; lon: number; note: string };
  /** Length published by WRD / CWC when different from the OSM centreline length */
  length_m?: number;
}

export interface DamHeightSection {
  name: string;
  chainageFrom_m: number;
  chainageTo_m: number;
  chainage_m: number;
  x: number;
  z: number;
  foundation_m: number;
  crest_m: number;
  height_m: number;
}

export interface LiveTelemetry {
  damId: string;
  reportedLevel_m: number;
  reportedStorage_Hamts: number;
  reportedStorage_MCM: number;
  deadLevel_m: number;
  fullLevel_m: number;
  maxStorage_Hamts: number;
  discharge_cumecs: number;
  lastObservation: string;
  source: string;
  status: string;
  fetchTimestamp: string;
  /** Live (usable) storage reported today, Mcum */
  liveStorage_MCM?: number;
  /** Designed live capacity from the same bulletin, Mcum */
  designedLive_MCM?: number;
  /** Designed gross capacity from the same bulletin, Mcum */
  designedGross_MCM?: number;
  /** Live storage as % of designed live capacity */
  livePercent?: number;
  /** Live storage % on the same date last year */
  lastYearLivePercent?: number;
  /** How reportedLevel_m was obtained when the source reports volume only */
  levelNote?: string;
  /** Deepest water today, m: live water level minus the deepest bed */
  maxDepth_m?: number;
}

export interface DEMCell {
  row: number;
  col: number;
  x: number;
  y: number;
  localX: number;
  localZ: number;
  elevation: number | null;
  rawFabdemElevation?: number | null;
  f30Elevation?: number | null;
  isValid: boolean;
  inTank: boolean;
  /** Per-cell source of the elevation, where the site records it */
  provenance?: DataProvenance;
}

export type DtmSurfaceMode = 'bathymetric' | 'f30_dtm' | 'raw_fabdem';

export interface DEMSummary {
  width: number;
  height: number;
  crs: string;
  bounds: { left: number; bottom: number; right: number; top: number };
  dx: number;
  dy: number;
  nodata: number;
  totalCells: number;
  validCells: number;
  nodataCells: number;
  minElevation: number;
  maxElevation: number;
  meanElevation: number;
  medianElevation: number;
  rawDemValidCells: number;
  rawDemTotalCells: number;
  contourLevels: number;
  /** Subtracted before vertical exaggeration so high plateaus stay near the ground plane. 0 for Chapoli. */
  verticalDatum_m?: number;
  sourceDtm?: string;
  f30Summary?: {
    source: string;
    validPoints: number;
    minElevation: number;
    maxElevation: number;
    originalCrs: string;
    projectedCrs: string;
    datumNote: string;
  };
}

export interface MeshData {
  vertices: number[];
  colors: number[];
  indices: number[];
}

export interface ContourSegment {
  wgs84: [number, number][];
  proj: [number, number][];
  local: [number, number][];
  isClosed: boolean;
  lengthM: number;
}

export interface ContourLineData {
  elevation: number;
  fid?: string;
  segments: ContourSegment[];
}

export interface StoragePoint {
  elevation: number;
  submergedCells: number;
  area_m2: number;
  area_ha: number;
  volume_m3: number;
  volume_mcm: number;
}

export interface BaselineSpecs {
  reservoirName: string;
  location: string;
  river?: string;
  catchmentArea_km2: number;
  meanAnnualRainfall_mm?: number;
  designFlood_cumecs?: number;
  grossStorage_MCM: number;
  grossStorage_Hamts: number;
  liveStorage_MCM: number;
  liveStorage_Hamts: number;
  deadStorage_MCM: number;
  deadStorage_Hamts: number;
  frl_m: number;
  mddl_m: number;
  mwl_m?: number;
  topOfDam_m?: number;
  damLength_m?: number;
  damHeight_m?: number;
  /** Year the dam was completed (CWC / project record) */
  completionYear?: number;
  /** Lowest foundation level (top of dam minus structural height) */
  foundationLevel_m?: number;
  deepestBedLevel_m?: number;
  spillwayType?: string;
  spillwayCrest_m?: number;
  maxHeadOverSpillway_m?: number;
  submergenceArea_ha?: number;
  waterSupplyComponent_MLD?: number;
  canalDischarge_cumecs?: number;
  canalLength_km?: number;
  culturableCommandArea_ha?: number;
  sourceAttribution: string;
  liveMonitoringUrl?: string;
  /** Provenance of each spec value, keyed by field name */
  provenance?: Partial<Record<string, DataProvenance>>;
}

export interface ChapoliData {
  origin: ReservoirOrigin;
  tank: TankBoundary;
  dam_geometry?: DamGeometry;
  dem: DEMSummary;
  dem_grid: (number | null)[][];
  raw_fabdem_grid?: (number | null)[][];
  cells: DEMCell[];
  mesh_data: MeshData;
  raw_mesh_data?: MeshData;
  f30_mesh_data?: MeshData;
  contours: ContourLineData[];
  storage_curve: StoragePoint[];
  baseline_specs: BaselineSpecs;
  live_telemetry?: LiveTelemetry;
  /** Per-cell terrain RGB (0-1), same order as cells; overrides the elevation colour ramp. */
  landcover_colors?: number[];
  /** Supplied area-of-interest outline in local metres, when it differs from the tank shoreline. */
  aoi_local?: [number, number][];
  /** Site-specific default cross-section. */
  default_transect?: { start: [number, number]; end: [number, number]; name: string };
}

export interface InspectionResult {
  x: number;
  z: number;
  easting: number;
  northing: number;
  lon: number;
  lat: number;
  elevation: number | null;
  waterLevel: number;
  waterDepth: number | null;
  waterDepthSource?: 'satellite-relative' | 'level-to-bed';
  originalBedElev: number | null;
  sedimentThickness: number | null;
  inTank: boolean;
  provenance: DataProvenance;
  qualityNote: string;
  siltClass?: string;
  siltClassColor?: string;
  siltTextureU?: number;
  siltTextureV?: number;
  siltVolumeScore?: number;
  siltVolumeM3?: number;
  siltThicknessM?: number;
  siltMonthName?: string;
}

export interface CrossSectionPoint {
  distanceM: number;
  originalBed: number | null;
  presentBed: number | null;
  waterSurface: number;
  sedimentThickness: number | null;
  isSurveyed: boolean;
}

export interface SedimentVolumeStats {
  surveyedAreaM2: number;
  surveyedAreaHa: number;
  volumeM3: number;
  volumeMCM: number;
  meanThicknessM: number;
  maxThicknessM: number;
  coveragePercent: number;
  capacityLossPercent: number;
  provenance: DataProvenance;
}

export interface ImportedSurvey {
  id: string;
  name: string;
  surveyDate: string;
  surveyor: string;
  pointCount: number;
  meanElevation: number;
  isCustom: boolean;
}
