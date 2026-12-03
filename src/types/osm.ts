/** OpenStreetMap features prepared for a site by scripts/build_pimpalgaon.py (local metres, elevations in m MSL). */

export interface OsmBuilding {
  id: number;
  kind: string;
  name: string | null;
  /** Lowest ground elevation under the footprint */
  base: number;
  height: number;
  roof: string;
  footprint: [number, number][];
}

/** [x, z, groundElevation, drawn] – `drawn` is false where the line runs under the reservoir */
export type OsmLinePoint = [number, number, number, boolean];

export interface OsmRoad {
  id: number;
  kind: string;
  name: string | null;
  width: number;
  color: string;
  onDam: boolean;
  points: OsmLinePoint[];
}

export interface OsmWaterway {
  id: number;
  kind: string;
  name: string | null;
  width: number;
  points: OsmLinePoint[];
}

export interface OsmDamLine {
  id: number;
  kind: string;
  name: string;
  points: [number, number, number][];
}

/** [x, z, deckElevation, groundElevation] */
export type OsmBridgePoint = [number, number, number, number];

export interface OsmBridge {
  id: number;
  kind: string;
  name: string | null;
  width: number;
  color: string;
  lengthM: number;
  overReservoir: boolean;
  points: OsmBridgePoint[];
}

export interface OsmPlace {
  name: string;
  kind: string;
  x: number;
  z: number;
  elevation: number;
}

/** DEM-derived drainage line (MERIT Hydro via JalNetra /api/drainage), draped on the terrain / bed. */
export interface Tributary {
  id: string;
  kind: 'main_stream' | 'sub_stream';
  name: string;
  lengthM: number;
  points: OsmLinePoint[];
}

/** Water-release structure located from OSM, with its downstream channel on the terrain grid. */
export interface ReleaseOutlet {
  id: string;
  name: string;
  kind: 'river_outlet' | 'canal_head';
  evidence: string;
  provenance: 'DERIVED';
  x: number;
  z: number;
  ground: number;
  channelLengthOnGridM: number;
  /** Not published: always null for now */
  sillLevel_m: number | null;
  designDischarge_cumecs: number | null;
  /** [x, z, groundElevation] from the release point downstream */
  channel: [number, number, number][];
}

export interface OsmFeaturesPayload {
  source: string;
  origin: { x: number; y: number; lon: number; lat: number; crs: string };
  buildings: OsmBuilding[];
  roads: OsmRoad[];
  waterways: OsmWaterway[];
  dams: OsmDamLine[];
  bridges?: OsmBridge[];
  places: OsmPlace[];
  tributaries?: Tributary[];
  outlets?: ReleaseOutlet[];
  drainageSource?: string | null;
}
