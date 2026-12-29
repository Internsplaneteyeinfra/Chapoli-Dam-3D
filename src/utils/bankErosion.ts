/** JalNetra bank-erosion hotspots (Landsat 8/9 MNDWI, fixed 2016–2026) for the Pimpalgaon Joga reservoir. */

import { JALNETRA_HOST, JALNETRA_ORIGIN } from './evapotranspiration';

export const BANK_EROSION_KML_URL = '/pimpalgaon-joga-reservoir.kml';
const BANK_EROSION_SNAPSHOT_URL = '/pimpalgaon-bank-erosion.json';

export interface BankErosionCategory {
  id: number;
  name: string;
  erosion_years_range: string;
  color: string;
  area_ha: number;
  percent: number;
}

export interface BankErosionPeriod {
  period: string;
  erosion_ha: number;
  accretion_ha: number;
  net_change_ha: number;
}

export interface BankErosionOverlay {
  imageUrl: string;
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface BankErosionPayload {
  start_year: number;
  end_year: number;
  satellite: string;
  resolution_m: number;
  analysis_area_ha: number;
  categories: BankErosionCategory[];
  period_statistics?: BankErosionPeriod[];
  kml_id: string;
  overlay: BankErosionOverlay;
  fetchedAt: string;
  /** Last day of imagery, when the saved analysis states it. */
  data_through?: string;
}

const CACHE_KEY = 'pj-bank-erosion-v1';
// JalNetra's 2016–2026 Landsat analysis is expensive and changes slowly.
// Keep a completed result for 30 days so opening this layer does not rerun it daily.
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** The 10-year Landsat run takes several minutes on the server. */
const REQUEST_TIMEOUT_MS = 15 * 60 * 1000;

function readCache(): BankErosionPayload | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const payload = JSON.parse(raw) as BankErosionPayload;
    if (Date.now() - new Date(payload.fetchedAt).getTime() > CACHE_TTL_MS) return null;
    return payload;
  } catch {
    return null;
  }
}

function writeCache(payload: BankErosionPayload): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    /* quota */
  }
}

export function cachedBankErosion(): BankErosionPayload | null {
  return readCache();
}

async function withFallback(path: string, init: RequestInit): Promise<Response> {
  try {
    const res = await fetch(`${JALNETRA_ORIGIN}${path}`, init);
    if (res.ok) return res;
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
  }
  return fetch(`${JALNETRA_HOST}${path}`, init);
}

function parseOverlay(kml: string): BankErosionOverlay {
  const doc = new DOMParser().parseFromString(kml, 'application/xml');
  const text = (tag: string) => doc.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim() ?? '';
  const overlay = {
    imageUrl: text('href'),
    north: Number(text('north')),
    south: Number(text('south')),
    east: Number(text('east')),
    west: Number(text('west'))
  };
  if (!overlay.imageUrl || ![overlay.north, overlay.south, overlay.east, overlay.west].every(Number.isFinite)) {
    throw new Error('Bank erosion KML has no ground overlay');
  }
  return overlay;
}

export async function fetchBankErosion(): Promise<BankErosionPayload> {
  const kmlRes = await fetch(BANK_EROSION_KML_URL);
  if (!kmlRes.ok) throw new Error('Reservoir KML missing');
  const kmlBlob = await kmlRes.blob();

  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const form = new FormData();
    form.append('kml', kmlBlob, 'Pimpalgaon joga reservoir.kml');
    const res = await withFallback('/api/bank-erosion', { method: 'POST', body: form, signal: ctrl.signal });
    if (!res.ok) throw new Error(`Bank erosion API ${res.status}`);
    const json = await res.json();
    if (!json?.kml_id) throw new Error('Bank erosion API returned no overlay');

    const overlayRes = await withFallback(`/api/bank-erosion/kml/${json.kml_id}`, { signal: ctrl.signal });
    if (!overlayRes.ok) throw new Error(`Bank erosion overlay ${overlayRes.status}`);
    const overlay = parseOverlay(await overlayRes.text());

    const payload: BankErosionPayload = {
      start_year: json.start_year,
      end_year: json.end_year,
      satellite: json.satellite,
      resolution_m: json.resolution_m,
      analysis_area_ha: json.analysis_area_ha,
      categories: json.categories ?? [],
      period_statistics: json.period_statistics,
      kml_id: json.kml_id,
      overlay,
      fetchedAt: new Date().toISOString()
    };
    writeCache(payload);
    return payload;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Result saved by scripts/fetch_pimpalgaon_bank_erosion.py and shipped with the site.
 * The whole reservoir in one request exceeds JalNetra's 5-minute gateway limit.
 */
async function loadSnapshot(): Promise<BankErosionPayload | null> {
  try {
    const res = await fetch(BANK_EROSION_SNAPSHOT_URL, { cache: 'no-store' });
    if (!res.ok) return null;
    const payload = (await res.json()) as BankErosionPayload;
    return payload?.overlay?.imageUrl ? payload : null;
  } catch {
    return null;
  }
}

export async function loadBankErosion(force = false): Promise<BankErosionPayload> {
  const snapshot = await loadSnapshot();
  if (snapshot) return snapshot;
  if (!force) {
    const cached = readCache();
    if (cached) return cached;
  }
  return fetchBankErosion();
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Nearest legend class for an overlay pixel colour. */
export function categoryForRgb(
  categories: BankErosionCategory[],
  r: number,
  g: number,
  b: number
): BankErosionCategory | null {
  let best: BankErosionCategory | null = null;
  let bestD = Infinity;
  for (const c of categories) {
    const [cr, cg, cb] = hexToRgb(c.color);
    const d = (cr - r) ** 2 + (cg - g) ** 2 + (cb - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return bestD <= 90 ** 2 ? best : null;
}
