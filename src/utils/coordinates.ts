import proj4 from 'proj4';
import { ReservoirOrigin } from '../types/reservoir';

// Define UTM Zone 43N (WGS84) for Goa (74°E, 15°N)
proj4.defs('EPSG:32643', '+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs');
// Fallback definition for legacy references
proj4.defs('EPSG:32642', '+proj=utm +zone=42 +datum=WGS84 +units=m +no_defs');

/** Metres subtracted from elevations before they are drawn, so a high plateau is not pushed into the sky. */
export function verticalDatumOf(dem: { verticalDatum_m?: number } | undefined): number {
  return dem?.verticalDatum_m ?? 0;
}

/**
 * Where the underwater basin stretch applies. 1 inside the reservoir mask (cells.inTank), 0 outside,
 * so the valley below the dam, the river and the dam's downstream face stay at landscape scale.
 * Without a field every elevation below the water reference is stretched (the old behaviour).
 */
interface BasinField {
  w: Float32Array;
  cols: number;
  rows: number;
  x0: number;
  z0: number;
  sx: number;
  sz: number;
  /** DEM elevation per node (NaN where missing) */
  e: Float32Array;
}
let basinField: BasinField | null = null;

export function setBasinFieldFromCells(
  cells: { row: number; col: number; localX: number; localZ: number; inTank?: boolean; elevation?: number | null }[] | undefined,
  cols: number,
  rows: number
): void {
  basinField = null;
  if (!cells || cells.length < cols * rows || cols < 2 || rows < 2) return;
  const c00 = cells[0];
  const c01 = cells[1];
  const c10 = cells[cols];
  const sx = c01.localX - c00.localX;
  const sz = c10.localZ - c00.localZ;
  if (!sx || !sz) return;
  const w = new Float32Array(cols * rows);
  const e = new Float32Array(cols * rows);
  for (let i = 0; i < cols * rows; i++) {
    w[i] = cells[i]?.inTank ? 1 : 0;
    const v = cells[i]?.elevation;
    e[i] = v != null && Number.isFinite(v) ? v : NaN;
  }
  basinField = { w, cols, rows, x0: c00.localX, z0: c00.localZ, sx, sz, e };
}

/** 0..1, bilinear over the reservoir mask; 1 when no field is set. */
export function basinWeightAt(x: number, z: number): number {
  const f = basinField;
  if (!f) return 1;
  const fc = (x - f.x0) / f.sx;
  const fr = (z - f.z0) / f.sz;
  if (fc < 0 || fr < 0 || fc > f.cols - 1 || fr > f.rows - 1) return 0;
  const c = Math.min(f.cols - 2, Math.floor(fc));
  const r = Math.min(f.rows - 2, Math.floor(fr));
  const tc = fc - c;
  const tr = fr - r;
  const i = r * f.cols + c;
  const a = f.w[i] * (1 - tc) + f.w[i + 1] * tc;
  const b = f.w[i + f.cols] * (1 - tc) + f.w[i + f.cols + 1] * tc;
  return a * (1 - tr) + b * tr;
}

/**
 * Display-only clearing of the ground just downstream of the dam. The DEM there still carries the
 * real embankment's downstream slope and spoil, which buries the lower dam face. On the same grid as
 * the basin field, each node holds a weight (0 upstream / far away, 1 in the band below the dam) and a
 * cap: the dam's foundation level at that chainage (foundationProfile) + 1 m, rising 1.5 cm per metre
 * away from the dam. In front of the gated river outlet (`gap`) the cap is the lowest DEM ground of the
 * outfall, so the chute and stilling area are not buried. Ground above the cap is pulled down toward it;
 * lower ground (the river) is untouched.
 * Survey values (inspector, depth, volume) still read the unmodified DEM.
 */
interface DownstreamClearField {
  w: Float32Array;
  cap: Float32Array;
}
let dsClearField: DownstreamClearField | null = null;

const smoothstep = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function setDownstreamClearField(
  centreline: [number, number][] | undefined,
  foundationProfile: [number, number][] | undefined,
  crest_m: number | undefined,
  gap?: { x: number; z: number; halfLength_m: number } | null
): void {
  dsClearField = null;
  const f = basinField;
  if (!f || !centreline || centreline.length < 2 || !foundationProfile?.length || crest_m == null) return;
  const chain: number[] = [0];
  for (let i = 1; i < centreline.length; i++) {
    chain.push(chain[i - 1] + Math.hypot(centreline[i][0] - centreline[i - 1][0], centreline[i][1] - centreline[i - 1][1]));
  }
  const total = chain[chain.length - 1];
  const prof = [...foundationProfile].sort((a, b) => a[0] - b[0]);
  const foundationAt = (ch: number) => {
    if (ch <= prof[0][0]) return prof[0][1];
    for (let i = 1; i < prof.length; i++) {
      if (ch <= prof[i][0]) {
        const t = (ch - prof[i - 1][0]) / Math.max(1e-6, prof[i][0] - prof[i - 1][0]);
        return prof[i - 1][1] + (prof[i][1] - prof[i - 1][1]) * t;
      }
    }
    return prof[prof.length - 1][1];
  };
  const n = f.cols * f.rows;
  const w = new Float32Array(n);
  const cap = new Float32Array(n);
  // Gated outlet: axis tangent at the gap, and the lowest DEM ground over its outfall
  let gtx = 0;
  let gtz = 0;
  let gapFloor = NaN;
  if (gap) {
    let bi = 0;
    let bd = Infinity;
    for (let k = 0; k < centreline.length; k++) {
      const d = Math.hypot(centreline[k][0] - gap.x, centreline[k][1] - gap.z);
      if (d < bd) { bd = d; bi = k; }
    }
    const a = centreline[Math.max(0, bi - 1)];
    const b = centreline[Math.min(centreline.length - 1, bi + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    gtx = (b[0] - a[0]) / len;
    gtz = (b[1] - a[1]) / len;
    for (let i = 0; i < n; i++) {
      const ev = f.e[i];
      if (!Number.isFinite(ev)) continue;
      const x = f.x0 + (i % f.cols) * f.sx;
      const z = f.z0 + Math.floor(i / f.cols) * f.sz;
      const along = Math.abs((x - gap.x) * gtx + (z - gap.z) * gtz);
      const sd = signedDistanceToDamAxis(x, z, centreline);
      if (along <= gap.halfLength_m && sd <= -40 && sd >= -200 && !(ev >= gapFloor)) gapFloor = ev;
    }
  }
  for (let r = 0; r < f.rows; r++) {
    for (let c = 0; c < f.cols; c++) {
      const i = r * f.cols + c;
      const x = f.x0 + c * f.sx;
      const z = f.z0 + r * f.sz;
      // nearest point on the axis: distance, chainage, and how far past either end
      let best = Infinity;
      let bestCh = 0;
      let past = 0;
      let px = 0;
      let pz = 0;
      let nx = 0;
      let nz = 0;
      for (let k = 0; k < centreline.length - 1; k++) {
        const ax = centreline[k][0];
        const az = centreline[k][1];
        const abx = centreline[k + 1][0] - ax;
        const abz = centreline[k + 1][1] - az;
        const len2 = abx * abx + abz * abz;
        const tr = len2 > 0 ? ((x - ax) * abx + (z - az) * abz) / len2 : 0;
        const t = Math.max(0, Math.min(1, tr));
        const qx = ax + abx * t;
        const qz = az + abz * t;
        const d = Math.hypot(x - qx, z - qz);
        if (d < best) {
          best = d;
          px = qx;
          pz = qz;
          nx = -abz;
          nz = abx;
          const len = Math.sqrt(len2) || 1;
          bestCh = chain[k] + t * len;
          past = k === 0 && tr < 0 ? -tr * len : k === centreline.length - 2 && tr > 1 ? (tr - 1) * len : 0;
        }
      }
      // upstream = side facing the local origin (inside the reservoir), as in signedDistanceToDamAxis
      if (nx * -px + nz * -pz < 0) { nx = -nx; nz = -nz; }
      const downstream = (x - px) * nx + (z - pz) * nz < 0;
      const s = downstream ? best : 0; // distance below the axis
      const along = past > 0 ? 1 - smoothstep(0, 200, past) : 1;
      w[i] = downstream ? smoothstep(20, 70, s) * (1 - smoothstep(600, 1000, s)) * along : 0;
      const ch = Math.max(0, Math.min(total, bestCh));
      cap[i] = Math.min(crest_m - 2, foundationAt(ch) + 1 + 0.015 * Math.max(0, s - 70));
      if (gap && downstream && Number.isFinite(gapFloor)) {
        const off = Math.abs((x - gap.x) * gtx + (z - gap.z) * gtz);
        const wg = smoothstep(10, 30, s) * (1 - smoothstep(260, 450, s)) * (1 - smoothstep(gap.halfLength_m + 30, gap.halfLength_m + 110, off));
        if (wg > 0) {
          const cg = gapFloor + 0.5 + 0.01 * Math.max(0, s - 150);
          if (cg < cap[i]) cap[i] += (cg - cap[i]) * wg; // blend so the low outfall floor stays local
          w[i] = Math.max(w[i], wg);
        }
      }
    }
  }
  dsClearField = { w, cap };
}

/** Ground elevation as drawn: pulled down toward the cap in the band below the dam (see setDownstreamClearField). */
export function displayGroundElevation(elevation: number, x: number, z: number): number {
  const d = dsClearField;
  const f = basinField;
  if (!d || !f) return elevation;
  const fc = (x - f.x0) / f.sx;
  const fr = (z - f.z0) / f.sz;
  if (fc < 0 || fr < 0 || fc > f.cols - 1 || fr > f.rows - 1) return elevation;
  const c = Math.min(f.cols - 2, Math.floor(fc));
  const r = Math.min(f.rows - 2, Math.floor(fr));
  const tc = fc - c;
  const tr = fr - r;
  const i = r * f.cols + c;
  const bl = (a: Float32Array) =>
    (a[i] * (1 - tc) + a[i + 1] * tc) * (1 - tr) + (a[i + f.cols] * (1 - tc) + a[i + f.cols + 1] * tc) * tr;
  const w = bl(d.w);
  if (w <= 0) return elevation;
  const cap = bl(d.cap);
  return elevation > cap ? elevation - w * (elevation - cap) : elevation;
}

/**
 * Elevation (m MSL) → Three.js Y. Applied exactly once per vertex.
 *
 * Chapoli (no waterRef): `(elevation - datum) * exaggeration`
 *
 * Pimpalgaon (waterRef + basinExaggeration):
 * - At/above water: hills scale — `(elevation - datum) * exaggeration`
 * - Below water:    bed stretch — `waterY + (elevation - waterRef) * basinExaggeration`
 *   where waterY = (waterRef - datum) * exaggeration
 * Shoreline stays continuous: both branches meet at waterY.
 * Pass (x, z) to fade the stretch to landscape scale outside the reservoir mask (see setBasinFieldFromCells);
 * a number in `x` with `z` undefined is used directly as the 0..1 weight.
 */
export function elevationToSceneY(
  elevation: number,
  exaggeration: number,
  datum: number,
  waterRef?: number | null,
  basinExaggeration?: number | null,
  x?: number,
  z?: number
): number {
  const landscape = exaggeration;
  if (x !== undefined && z !== undefined) elevation = displayGroundElevation(elevation, x, z);
  if (
    waterRef != null &&
    Number.isFinite(waterRef) &&
    basinExaggeration != null &&
    basinExaggeration > 1 &&
    elevation < waterRef
  ) {
    const w = x === undefined ? 1 : z === undefined ? Math.min(1, Math.max(0, x)) : basinWeightAt(x, z);
    const scale = landscape + (basinExaggeration - landscape) * w;
    const waterY = (waterRef - datum) * landscape;
    return waterY + (elevation - waterRef) * scale;
  }
  return (elevation - datum) * landscape;
}

export function sceneYToElevation(
  sceneY: number,
  exaggeration: number,
  datum: number,
  waterRef?: number | null,
  basinExaggeration?: number | null,
  x?: number,
  z?: number
): number {
  const landscape = exaggeration;
  if (
    waterRef != null &&
    Number.isFinite(waterRef) &&
    basinExaggeration != null &&
    basinExaggeration > 1 &&
    landscape !== 0
  ) {
    const waterY = (waterRef - datum) * landscape;
    if (sceneY < waterY) {
      const w = x === undefined ? 1 : z === undefined ? Math.min(1, Math.max(0, x)) : basinWeightAt(x, z);
      const scale = landscape + (basinExaggeration - landscape) * w;
      return waterRef + (sceneY - waterY) / scale;
    }
  }
  return landscape !== 0 ? sceneY / landscape + datum : datum;
}

export class GeoTransform {
  private origin: ReservoirOrigin;
  private crs: string;

  constructor(origin: ReservoirOrigin) {
    this.origin = origin;
    this.crs = origin.crs || 'EPSG:32643';
  }

  /**
   * Convert WGS84 Lon/Lat to UTM EPSG:32643
   */
  wgs84ToUTM(lon: number, lat: number): [number, number] {
    return proj4('EPSG:4326', this.crs, [lon, lat]);
  }

  /**
   * Convert UTM EPSG:32643 to WGS84 Lon/Lat
   */
  utmToWgs84(easting: number, northing: number): [number, number] {
    return proj4(this.crs, 'EPSG:4326', [easting, northing]);
  }

  /**
   * Convert UTM Easting/Northing to Three.js World (X, Z)
   * Local metric system: X is East (+), Z is South (+), -Z is North (+)
   */
  utmToLocal(easting: number, northing: number): [number, number] {
    const localX = easting - this.origin.x;
    const localZ = -(northing - this.origin.y);
    return [localX, localZ];
  }

  /**
   * Convert Three.js World (X, Z) to UTM Easting/Northing
   */
  localToUTM(localX: number, localZ: number): [number, number] {
    const easting = localX + this.origin.x;
    const northing = -localZ + this.origin.y;
    return [easting, northing];
  }

  /**
   * Convert Three.js World (X, Z) to WGS84 Lon/Lat
   */
  localToWGS84(localX: number, localZ: number): [number, number] {
    const [easting, northing] = this.localToUTM(localX, localZ);
    return proj4(this.crs, 'EPSG:4326', [easting, northing]);
  }

  /**
   * Format decimal degrees into human-readable DMS
   */
  static toDMS(val: number, isLat: boolean): string {
    const absVal = Math.abs(val);
    const deg = Math.floor(absVal);
    const min = Math.floor((absVal - deg) * 60);
    const sec = ((absVal - deg - min / 60) * 3600).toFixed(2);
    const dir = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
    return `${deg}°${min}'${sec}" ${dir}`;
  }

  /** Format a geographic coordinate as decimal degrees with its hemisphere. */
  static toDD(val: number, isLat: boolean): string {
    const dir = isLat ? (val >= 0 ? 'N' : 'S') : (val >= 0 ? 'E' : 'W');
    return `${Math.abs(val).toFixed(6)}° ${dir}`;
  }
}

/** Shortest distance from a point to a polyline in local XZ metres. */
export function distanceToPolyline(x: number, z: number, line: [number, number][]): number {
  if (!line.length) return Infinity;
  if (line.length === 1) return Math.hypot(x - line[0][0], z - line[0][1]);
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = line[i][0];
    const az = line[i][1];
    const bx = line[i + 1][0];
    const bz = line[i + 1][1];
    const abx = bx - ax;
    const abz = bz - az;
    const len2 = abx * abx + abz * abz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / len2)) : 0;
    const d = Math.hypot(x - (ax + abx * t), z - (az + abz * t));
    if (d < best) best = d;
  }
  return best;
}

/**
 * Distance to the dam axis, positive on the reservoir (upstream) side and negative downstream.
 * Upstream is the side facing the local origin, which sits inside the reservoir (same rule as DamEmbankment).
 */
export function signedDistanceToDamAxis(x: number, z: number, line: [number, number][]): number {
  if (line.length < 2) return Infinity;
  let best = Infinity;
  let sign = 1;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = line[i][0];
    const az = line[i][1];
    const abx = line[i + 1][0] - ax;
    const abz = line[i + 1][1] - az;
    const len2 = abx * abx + abz * abz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / len2)) : 0;
    const px = ax + abx * t;
    const pz = az + abz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best) {
      best = d;
      let nx = -abz;
      let nz = abx;
      if (nx * -px + nz * -pz < 0) { nx = -nx; nz = -nz; }
      sign = (x - px) * nx + (z - pz) * nz >= 0 ? 1 : -1;
    }
  }
  return best * sign;
}

/** Terrain is cleared this far downstream of the dam axis; the dam's toe apron reaches past DAM_DS_CLEAR_M + one diagonal cell. */
export const DAM_DS_CLEAR_M = 30;

/** Index of the DEM cell nearest (x, z), or -1 (needs setBasinFieldFromCells). */
export function nearestCellIndex(x: number, z: number): number {
  const f = basinField;
  if (!f) return -1;
  const c = Math.round((x - f.x0) / f.sx);
  const r = Math.round((z - f.z0) / f.sz);
  if (c < 0 || r < 0 || c >= f.cols || r >= f.rows) return -1;
  return r * f.cols + c;
}

/** Half-width of the earthfill + gated bay so terrain/trees do not cover the dam. */
export function damCorridorHalfWidthM(g: {
  crestWidth_m?: number;
  upstreamSlope?: number;
  downstreamSlope?: number;
  structuralHeight_m?: number;
}): number {
  const hw = Math.max(4, (g.crestWidth_m ?? 8) / 2);
  const h = g.structuralHeight_m ?? 28;
  const run = Math.max(g.upstreamSlope ?? 2.5, g.downstreamSlope ?? 2) * h;
  return Math.max(72, hw + run);
}
