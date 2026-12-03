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
 * Elevation (m MSL) → Three.js Y. Applied exactly once per vertex.
 *
 * Chapoli (no waterRef): `(elevation - datum) * exaggeration`
 *
 * Pimpalgaon (waterRef + basinExaggeration):
 * - At/above water: hills scale — `(elevation - datum) * exaggeration`
 * - Below water:    bed stretch — `waterY + (elevation - waterRef) * basinExaggeration`
 *   where waterY = (waterRef - datum) * exaggeration
 * Shoreline stays continuous: both branches meet at waterY.
 */
export function elevationToSceneY(
  elevation: number,
  exaggeration: number,
  datum: number,
  waterRef?: number | null,
  basinExaggeration?: number | null
): number {
  const landscape = exaggeration;
  if (
    waterRef != null &&
    Number.isFinite(waterRef) &&
    basinExaggeration != null &&
    basinExaggeration > 1 &&
    elevation < waterRef
  ) {
    const waterY = (waterRef - datum) * landscape;
    return waterY + (elevation - waterRef) * basinExaggeration;
  }
  return (elevation - datum) * landscape;
}

export function sceneYToElevation(
  sceneY: number,
  exaggeration: number,
  datum: number,
  waterRef?: number | null,
  basinExaggeration?: number | null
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
      return waterRef + (sceneY - waterY) / basinExaggeration;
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
