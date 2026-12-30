import type { LiveTelemetry, StoragePoint } from '../types/reservoir';
import { parsePimpalgaonFromTokens, WRD_DAILY_REPORT_URL } from './wrdPdfParse';

export { WRD_DAILY_REPORT_URL };
export const WRD_API_PATH = '/api/wrd-daily-report';

export interface WrdPimpalgaonRow {
  damName: string;
  district: string;
  srNo: number;
  date: string;
  time: string;
  designedDead_mcm: number;
  designedLive_mcm: number;
  designedGross_mcm: number;
  todayLive_mcm: number;
  todayGross_mcm: number;
  todayLivePercent: number;
  lastYearLivePercent: number;
  sourceUrl: string;
  fetchTimestamp: string;
}

function lerpCurve(
  curve: StoragePoint[] | undefined,
  key: 'volume_mcm',
  x: number,
  pick: (p: StoragePoint) => number
): number | null {
  if (!curve?.length || !Number.isFinite(x)) return null;
  const pts = [...curve].sort((a, b) => a[key] - b[key]);
  if (x <= pts[0][key]) return pick(pts[0]);
  const last = pts[pts.length - 1];
  if (x >= last[key]) return pick(last);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (x >= a[key] && x <= b[key]) {
      const t = (x - a[key]) / Math.max(1e-9, b[key] - a[key]);
      return pick(a) + t * (pick(b) - pick(a));
    }
  }
  return pick(last);
}

export function levelFromGrossMcm(curve: StoragePoint[] | undefined, grossMcm: number): number | null {
  return lerpCurve(curve, 'volume_mcm', grossMcm, (p) => p.elevation);
}

/** Lake area on the model storage curve at today's WRD gross storage. */
export function areaFromGrossMcm(curve: StoragePoint[] | undefined, grossMcm: number): number | null {
  const ha = lerpCurve(curve, 'volume_mcm', grossMcm, (p) => p.area_ha);
  return ha == null ? null : Math.round(ha * 100) / 100;
}

export function wrdRowToTelemetry(
  row: WrdPimpalgaonRow,
  curve: StoragePoint[] | undefined,
  fallback: LiveTelemetry | undefined,
  deepestBed_m?: number
): LiveTelemetry {
  // Gross from WRD is dead + live; level is the storage-curve elevation for that volume
  // so 3D water height matches capacity, today's depth, and empty live storage.
  const volumeMcm = Number.isFinite(row.todayGross_mcm)
    ? row.todayGross_mcm
    : row.designedDead_mcm + row.todayLive_mcm;
  const level =
    levelFromGrossMcm(curve, volumeMcm) ??
    fallback?.reportedLevel_m ??
    0;
  const deadLevel =
    levelFromGrossMcm(curve, row.designedDead_mcm) ??
    fallback?.deadLevel_m ??
    0;
  const fullLevel =
    levelFromGrossMcm(curve, row.designedGross_mcm) ??
    fallback?.fullLevel_m ??
    0;
  return {
    damId: 'pimpalgaon',
    reportedLevel_m: Math.round(level * 100) / 100,
    reportedStorage_Hamts: Math.round(row.todayGross_mcm * 10000) / 100,
    reportedStorage_MCM: row.todayGross_mcm,
    liveStorage_MCM: row.todayLive_mcm,
    designedLive_MCM: row.designedLive_mcm,
    designedGross_MCM: row.designedGross_mcm,
    livePercent: row.todayLivePercent,
    lastYearLivePercent: row.lastYearLivePercent,
    deadLevel_m: Math.round(deadLevel * 100) / 100,
    fullLevel_m: Math.round(fullLevel * 100) / 100,
    maxStorage_Hamts: Math.round(row.designedGross_mcm * 10000) / 100,
    discharge_cumecs: fallback?.discharge_cumecs ?? 0,
    lastObservation: `${row.date} ${row.time} IST`,
    source: 'Maharashtra WRD daily reservoir storage report (pdfLatestReportEng)',
    status: 'WRD_DAILY_REPORT',
    levelNote: `Gross ${row.todayGross_mcm} Mcum and live ${row.todayLive_mcm} Mcum from WRD; level from the model storage curve`,
    fetchTimestamp: row.fetchTimestamp,
    maxDepth_m:
      deepestBed_m != null && Number.isFinite(deepestBed_m)
        ? Math.round(Math.max(0, level - deepestBed_m) * 100) / 100
        : undefined
  };
}

const WRD_SNAPSHOT_PATH = '/wrd-pimpalgaon.json';
const WRD_LIVE_STORE = 'pimpalgaon-wrd-live-v1';

export function readStoredWrdLive(): LiveTelemetry | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WRD_LIVE_STORE);
    if (!raw) return null;
    const t = JSON.parse(raw) as LiveTelemetry;
    if (t?.damId !== 'pimpalgaon' || !Number.isFinite(t.reportedLevel_m) || !t.lastObservation) return null;
    return t;
  } catch {
    /* ignore */
  }
  return null;
}

export function writeStoredWrdLive(t: LiveTelemetry) {
  try {
    window.localStorage.setItem(WRD_LIVE_STORE, JSON.stringify(t));
  } catch {
    /* ignore */
  }
}

async function readWrdJson(url: string): Promise<WrdPimpalgaonRow> {
  const res = await fetch(url, { cache: 'no-store' });
  const ctype = res.headers.get('content-type') || '';
  if (!res.ok) {
    const msg = await res.text().catch(() => res.statusText);
    throw new Error(`WRD daily report ${res.status}: ${msg.slice(0, 180)}`);
  }
  if (ctype.includes('text/html')) {
    throw new Error('WRD API returned HTML instead of JSON');
  }
  const row = (await res.json()) as WrdPimpalgaonRow & { error?: string };
  if (!row?.date || row.error) {
    throw new Error(row?.error || 'WRD row missing date');
  }
  return row;
}

function isLiveToday(row: WrdPimpalgaonRow): boolean {
  return wrdReportDateIso(row.date) === wrdTodayIso();
}

async function fetchWrdPdfDirect(): Promise<WrdPimpalgaonRow> {
  const res = await fetch(WRD_DAILY_REPORT_URL, {
    cache: 'no-store',
    mode: 'cors'
  });
  if (!res.ok) throw new Error(`WRD PDF ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const getDocument = pdfjs.getDocument as (opts: {
    data: Uint8Array;
    disableWorker?: boolean;
    isEvalSupported?: boolean;
    useSystemFonts?: boolean;
  }) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: unknown[] }> }> }> };
  const doc = await getDocument({
    data: buf,
    disableWorker: true,
    isEvalSupported: false,
    useSystemFonts: true
  }).promise;
  const tokens: { page: number; x: number; y: number; t: string }[] = [];
  const prefer = [7, 6, 8, 5, 9].filter((p) => p >= 1 && p <= doc.numPages);
  const pages = prefer.length ? prefer : Array.from({ length: doc.numPages }, (_, i) => i + 1);
  const pull = async (list: number[]) => {
    tokens.length = 0;
    for (const i of list) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      for (const rawItem of content.items) {
        const item = rawItem as { str?: unknown; transform?: unknown };
        const text = typeof item.str === 'string' ? item.str.trim() : '';
        const transform = Array.isArray(item.transform) ? item.transform as number[] : null;
        if (!text || !transform || transform.length < 6) continue;
        tokens.push({ page: i, x: transform[4], y: transform[5], t: text });
      }
    }
  };
  await pull(pages);
  try {
    return parsePimpalgaonFromTokens(tokens, new Date().toISOString());
  } catch {
    await pull(Array.from({ length: doc.numPages }, (_, i) => i + 1));
    return parsePimpalgaonFromTokens(tokens, new Date().toISOString());
  }
}

/** The last bulletin the server saved: a real entry, to show while today's is being fetched */
export function fetchSavedWrdRow(): Promise<WrdPimpalgaonRow | null> {
  return readWrdJson(WRD_SNAPSHOT_PATH).catch(() => null);
}

export async function fetchWrdPimpalgaonRow(opts?: {
  refresh?: boolean;
  minDateIso?: string;
}): Promise<WrdPimpalgaonRow> {
  const q = opts?.refresh ? '?refresh=1' : '';
  const api = await readWrdJson(`${WRD_API_PATH}${q}`).catch(() => null);
  if (api && isLiveToday(api)) return api;
  const pdf = await fetchWrdPdfDirect().catch(() => null);
  if (pdf && isLiveToday(pdf)) return pdf;
  const snap = await readWrdJson(WRD_SNAPSHOT_PATH).catch(() => null);
  if (snap && isLiveToday(snap)) return snap;
  if (api) return api;
  if (pdf) return pdf;
  if (snap) return snap;
  throw new Error('WRD daily report unavailable');
}

export function wrdReportDateIso(date: string): string {
  const m = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

export function wrdTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

/** Whether a bulletin (by its "dd/mm/yyyy …" text) is today's */
export function isTodaysBulletin(obs?: string | null): boolean {
  return wrdObservationIso(obs) === wrdTodayIso();
}

export function wrdObservationIso(obs?: string | null): string {
  if (!obs) return '';
  const slash = obs.match(/(\d{1,2}\/\d{1,2}\/\d{4})/);
  if (slash) return wrdReportDateIso(slash[1]);
  return obs.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? '';
}

/** Keep a newer bulletin; still apply same-day revisions. */
export function shouldApplyWrdRow(next: WrdPimpalgaonRow, current: LiveTelemetry | null): boolean {
  if (!current) return true;
  const n = wrdReportDateIso(next.date);
  const c = wrdObservationIso(current.lastObservation);
  if (n && c && n < c) return false;
  return true;
}

function istHour(): number {
  return Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hour12: false
    }).format(new Date())
  );
}

/**
 * Keep pulling until today's WRD PDF is on screen, then keep checking for revisions.
 * Never stops — the depth chart must follow the bulletin without anyone refreshing.
 */
export function wrdPollIntervalMs(row: WrdPimpalgaonRow | null, failStreak = 0): number {
  if (failStreak > 0) {
    return Math.min(5 * 60 * 1000, 15_000 * 2 ** Math.min(failStreak - 1, 5));
  }
  const today = !!row?.date && wrdReportDateIso(row.date) === wrdTodayIso();
  if (!today) {
    const h = istHour();
    if (h >= 7 && h <= 13) return 45_000;
    return 2 * 60 * 1000;
  }
  return 15 * 60 * 1000;
}
