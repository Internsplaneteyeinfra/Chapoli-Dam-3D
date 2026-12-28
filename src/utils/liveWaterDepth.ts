/** Live JalNetra Sentinel-2 water depth for the Pimpalgaon reservoir. */

import { JALNETRA_HOST, JALNETRA_ORIGIN } from './evapotranspiration';

export const WATER_DEPTH_KML_URL = '/pimpalgaon-joga-reservoir.kml';
const CACHE_KEY = 'pj-water-depth-live-v1';
const REQUEST_TIMEOUT_MS = 4 * 60 * 1000;
/** Re-check the satellite depth through the day; the image itself changes every few days. */
export const WATER_DEPTH_POLL_MS = 6 * 60 * 60 * 1000;

export interface LiveWaterDepth {
  analysisDate: string;
  imageDate: string;
  waterAreaHa: number;
  minDepthM: number;
  maxDepthM: number;
  meanDepthM: number;
  /** Scale sent to the API. The API stretches its relative depth onto this range. */
  requestedMinM: number;
  requestedMaxM: number;
  fetchTimestamp: string;
}

interface WaterDepthApiResponse {
  analysis_date?: string;
  image_date?: string;
  sentinel2_image_date?: string;
  water_area_ha?: number;
  input_depth_range_m?: { min?: number; max?: number };
  depth?: { min_m?: number; max_m?: number; mean_m?: number };
}

export function readCachedWaterDepth(): LiveWaterDepth | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LiveWaterDepth;
    if (!parsed?.imageDate || !Number.isFinite(parsed.maxDepthM)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(depth: LiveWaterDepth): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(depth));
  } catch {
    /* quota */
  }
}

async function postDepth(kml: Blob, origin: string, minM: number, maxM: number, signal: AbortSignal): Promise<Response> {
  const form = new FormData();
  form.append('kml', kml, 'Pimpalgaon joga reservoir.kml');
  form.append('depth_min_m', String(minM));
  form.append('depth_max_m', String(maxM));
  return fetch(`${origin}/api/water-depth`, { method: 'POST', body: form, signal });
}

/**
 * Ask JalNetra for the latest clear Sentinel-2 depth.
 * depth_min_m / depth_max_m are the scale. Today's WRD depth is sent as the max so the
 * returned map is scaled to the live reservoir, not the API default of 1.5–2.0 m.
 */
export async function fetchLiveWaterDepth(requestedMinM: number, requestedMaxM: number): Promise<LiveWaterDepth> {
  const kmlRes = await fetch(WATER_DEPTH_KML_URL);
  if (!kmlRes.ok) throw new Error('Reservoir KML missing');
  const kml = await kmlRes.blob();
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await postDepth(kml, JALNETRA_ORIGIN, requestedMinM, requestedMaxM, ctrl.signal);
    if (!res.ok) res = await postDepth(kml, JALNETRA_HOST, requestedMinM, requestedMaxM, ctrl.signal);
  } finally {
    window.clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`Water depth API ${res.status}`);
  const json = (await res.json()) as WaterDepthApiResponse;
  const maxDepthM = Number(json.depth?.max_m);
  const minDepthM = Number(json.depth?.min_m);
  const meanDepthM = Number(json.depth?.mean_m);
  if (!Number.isFinite(maxDepthM) || !Number.isFinite(minDepthM)) {
    throw new Error('Water depth API returned no depth range');
  }
  const depth: LiveWaterDepth = {
    analysisDate: json.analysis_date ?? '',
    imageDate: json.sentinel2_image_date || json.image_date || '',
    waterAreaHa: Number(json.water_area_ha) || 0,
    minDepthM,
    maxDepthM,
    meanDepthM: Number.isFinite(meanDepthM) ? meanDepthM : 0,
    requestedMinM,
    requestedMaxM,
    fetchTimestamp: new Date().toISOString()
  };
  writeCache(depth);
  return depth;
}

/**
 * The water-depth API stretches relative depth onto the min/max we send, so its max
 * is only a measurement when it differs from that request. Use it only when the image
 * is recent and the returned max agrees with today's WRD depth.
 */
export function apiDepthIsAccurate(api: LiveWaterDepth | null, wrdDepthM: number, todayIso: string): boolean {
  if (!api || !Number.isFinite(wrdDepthM) || wrdDepthM <= 0) return false;
  if (!api.imageDate) return false;
  const ageDays = (Date.parse(todayIso) - Date.parse(api.imageDate)) / 86_400_000;
  if (!Number.isFinite(ageDays) || ageDays < 0 || ageDays > 30) return false;
  const echoed =
    Math.abs(api.maxDepthM - api.requestedMaxM) < 0.05 && Math.abs(api.minDepthM - api.requestedMinM) < 0.05;
  if (echoed) return false;
  const tolerance = Math.max(2, wrdDepthM * 0.12);
  return Math.abs(api.maxDepthM - wrdDepthM) <= tolerance;
}
