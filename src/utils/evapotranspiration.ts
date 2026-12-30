/** JalNetra Open-Meteo FAO-56 evapotranspiration for the Pimpalgaon Joga AOI. */

export const ET_AOI_KML_URL = '/pimpalgaon-joga-et.kml';
/** Local Vite / Render preview proxy. */
export const JALNETRA_ORIGIN = '/jalnetra';
/** Direct host so live sites still refresh when the proxy is not in front. */
export const JALNETRA_HOST = 'https://jalnetra-software-production.up.railway.app';

export type EtVariable = 'ET0' | 'WET0';

export interface EtPointMeta {
  point: string;
  area: string;
  lat: number;
  lon: number;
  grid_lat: number;
  grid_lon: number;
  elevation_m: number;
  timezone: string;
}

export interface EtDailyRow {
  point: string;
  date: string;
  ET0_mm_day: number;
  water_ET_mm_day: number;
}

export interface EtHourlyRow {
  point: string;
  datetime_local: string;
  ET0_mm: number;
  water_ET_mm: number;
  type?: string;
}

export interface EtMonthlyRow {
  month: string;
  days?: number;
  ET0_mm: number;
  water_ET_mm: number;
  water_area_km2?: number;
  area_source?: string;
  water_loss_m3?: number;
  water_loss_MCM?: number;
}

export interface EtAreaAverage {
  timezone: string;
  start_date: string;
  today: string;
  end_date: string;
  point_count: number;
  hourly: { datetime_local: string; ET0_mm: number; water_ET_mm: number; type?: string }[];
  daily?: { date: string; ET0_mm_day: number; water_ET_mm_day: number }[];
}

export interface EtPayload {
  data_type: string;
  source: string;
  as_of_utc: string;
  sampling_spacing_km: number;
  point_count: number;
  points: EtPointMeta[];
  hourly: EtHourlyRow[];
  daily: EtDailyRow[];
  monthly?: EtMonthlyRow[];
  area_average: EtAreaAverage[];
  kml_id: string;
  kml_download_url: string;
  excel_id: string;
  excel_download_url: string;
  excel_filename: string;
  aoi: [number, number][];
}

export interface EtCell {
  id: string;
  area: string;
  lon: number;
  lat: number;
  elevation_m: number;
  ringLonLat: [number, number][];
  et0: number;
  wet0: number;
  hourlyEt0: number;
}

const CACHE_KEY = 'pj-et-jalnetra-v2';
const POLL_MS = 5 * 60 * 1000;

export function istToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/** Newest daily date in the payload that is not after IST today (never a future forecast day). */
export function dataDateForToday(payload: EtPayload, live = istToday()): string {
  const dates = uniqueDates(payload);
  if (dates.includes(live)) return live;
  const past = dates.filter((d) => d <= live);
  return past[past.length - 1] || live;
}

export function parseKmlOuterRing(kml: string): [number, number][] {
  const m = kml.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
  if (!m) return [];
  return m[1]
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const [lon, lat] = tok.split(',').map(Number);
      return [lon, lat] as [number, number];
    })
    .filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
}

function ringCcw(ring: [number, number][]): [number, number][] {
  if (ring.length < 4) return ring;
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  return a < 0 ? [...ring].reverse() : ring;
}

function inside(p: [number, number], a: [number, number], b: [number, number]): boolean {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-14;
}

function intersect(
  p1: [number, number],
  p2: [number, number],
  a: [number, number],
  b: [number, number]
): [number, number] {
  const x1 = p1[0];
  const y1 = p1[1];
  const x2 = p2[0];
  const y2 = p2[1];
  const x3 = a[0];
  const y3 = a[1];
  const x4 = b[0];
  const y4 = b[1];
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-18) return p2;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

/** Keep the side of the segment closer to site `p` than to site `q`. */
function clipCloserToSite(
  subject: [number, number][],
  p: [number, number],
  q: [number, number]
): [number, number][] {
  const closer = (v: [number, number]) => {
    const dp = (v[0] - p[0]) ** 2 + (v[1] - p[1]) ** 2;
    const dq = (v[0] - q[0]) ** 2 + (v[1] - q[1]) ** 2;
    return dp <= dq + 1e-18;
  };
  const hit = (a: [number, number], b: [number, number]): [number, number] => {
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const mx = (p[0] + q[0]) / 2;
    const my = (p[1] + q[1]) / 2;
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const den = abx * dx + aby * dy;
    if (Math.abs(den) < 1e-18) return b;
    const t = ((mx - a[0]) * dx + (my - a[1]) * dy) / den;
    return [a[0] + t * abx, a[1] + t * aby];
  };
  if (subject.length < 3) return subject;
  const out: [number, number][] = [];
  let s = subject[subject.length - 1];
  for (const e of subject) {
    const ein = closer(e);
    const sin = closer(s);
    if (ein) {
      if (!sin) out.push(hit(s, e));
      out.push(e);
    } else if (sin) {
      out.push(hit(s, e));
    }
    s = e;
  }
  return out;
}

export function clipPolygon(
  subject: [number, number][],
  clip: [number, number][]
): [number, number][] {
  let out = subject;
  const n = clip.length;
  if (n < 3) return subject;
  for (let i = 0; i < n; i++) {
    const a = clip[i];
    const b = clip[(i + 1) % n];
    const inp = out;
    out = [];
    if (!inp.length) break;
    let s = inp[inp.length - 1];
    for (const e of inp) {
      if (inside(e, a, b)) {
        if (!inside(s, a, b)) out.push(intersect(s, e, a, b));
        out.push(e);
      } else if (inside(s, a, b)) {
        out.push(intersect(s, e, a, b));
      }
      s = e;
    }
  }
  return out;
}

/** Told apart easily on water and on the dark panel */
const ET_COLOURS = [
  '#2ee6c7', '#38a0ff', '#9e7aff', '#ff8a5b', '#ffd23f', '#ff5d8f', '#7ed957', '#e05cff',
  '#c0844a', '#f04e3e', '#b7e3ff', '#3f7d5a'
];

/** One class of polygons sharing a value */
export interface EtClass {
  /** The value as shown, mm/day to two places */
  value: string;
  count: number;
  colour: string;
  /** Difference from the average of all polygons, % */
  change: number;
}

/** A colour for each different value, lowest first: polygons match only when their values do */
export function etClasses(cells: EtCell[], variable: EtVariable): EtClass[] {
  const counts = new Map<string, number>();
  for (const cell of cells) {
    const value = valueForCell(cell, variable).toFixed(2);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const mean = cells.reduce((sum, cell) => sum + valueForCell(cell, variable), 0) / (cells.length || 1);
  return [...counts.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([value, count], i) => ({
      value,
      count,
      // Past the list, hues a golden angle apart stay distinct
      colour: ET_COLOURS[i] ?? `hsl(${Math.round((i * 137.5) % 360)}, 75%, 58%)`,
      change: mean ? (Number(value) / mean - 1) * 100 : 0
    }));
}

export function valueForCell(cell: EtCell, variable: EtVariable): number {
  return variable === 'WET0' ? cell.wet0 : cell.et0;
}

export function buildEtCells(payload: EtPayload, date: string): EtCell[] {
  const useDate = dataDateForToday(payload, date);
  const dailyByPoint = new Map<string, EtDailyRow>();
  for (const row of payload.daily) {
    if (row.date === useDate) dailyByPoint.set(row.point, row);
  }
  const hourlyByPoint = new Map<string, EtHourlyRow>();
  for (const row of payload.hourly) {
    if (!row.datetime_local.startsWith(useDate)) continue;
    hourlyByPoint.set(row.point, row);
  }

  const aoi = ringCcw(
    payload.aoi.filter(
      (_, i, arr) => i === 0 || arr[i][0] !== arr[i - 1][0] || arr[i][1] !== arr[i - 1][1]
    )
  );
  const clip = aoi.length > 2 && aoi[0][0] === aoi[aoi.length - 1][0] && aoi[0][1] === aoi[aoi.length - 1][1]
    ? aoi.slice(0, -1)
    : aoi;

  const cells: EtCell[] = [];
  for (const p of payload.points) {
    const d = dailyByPoint.get(p.point);
    const h = hourlyByPoint.get(p.point);
    let ring: [number, number][] = clip.length >= 3 ? clip.map((c) => [c[0], c[1]] as [number, number]) : [];
    const site: [number, number] = [p.lon, p.lat];
    if (ring.length >= 3) {
      for (const o of payload.points) {
        if (o.point === p.point) continue;
        ring = clipCloserToSite(ring, site, [o.lon, o.lat]);
        if (ring.length < 3) break;
      }
    }
    cells.push({
      id: p.point,
      area: p.area || 'Untitled polygon_1',
      lon: p.lon,
      lat: p.lat,
      elevation_m: p.elevation_m,
      ringLonLat: ring.length >= 3 ? ring : [site],
      et0: d?.ET0_mm_day ?? 0,
      wet0: d?.water_ET_mm_day ?? 0,
      hourlyEt0: h?.ET0_mm ?? 0
    });
  }
  return cells;
}

export function etKpis(payload: EtPayload, cells: EtCell[]) {
  const avg = payload.area_average?.[0];
  const today = dataDateForToday(payload);
  const et0 = cells.length ? cells.reduce((s, c) => s + c.et0, 0) / cells.length : 0;
  const wet0 = cells.length ? cells.reduce((s, c) => s + c.wet0, 0) / cells.length : 0;
  const hours = (avg?.hourly ?? []).filter((h) => h.datetime_local.startsWith(today));
  const latest = hours.length ? hours[hours.length - 1].ET0_mm : cells[0]?.hourlyEt0 ?? 0;
  return {
    today,
    area: cells[0]?.area || 'Untitled polygon_1',
    avgEt0: et0,
    avgWet0: wet0,
    latestHourlyEt0: latest,
    source: payload.source,
    timezone: avg?.timezone || 'Asia/Kolkata'
  };
}

export function uniqueDates(payload: EtPayload): string[] {
  return [...new Set(payload.daily.map((r) => r.date))].sort();
}

export function pointIds(payload: EtPayload): string[] {
  const fromPoints = payload.points.map((p) => p.point);
  const fromDaily = payload.daily.map((r) => r.point);
  return [...new Set([...fromPoints, ...fromDaily])].filter(Boolean).sort();
}

export function dailySeries(
  payload: EtPayload,
  pointId?: string | null
): { date: string; et0: number; wet0: number }[] {
  if (!pointId) return areaDailySeries(payload);
  const dates = uniqueDates(payload);
  return dates.map((date) => {
    const row = payload.daily.find((r) => r.point === pointId && r.date === date);
    return {
      date,
      et0: row?.ET0_mm_day ?? 0,
      wet0: row?.water_ET_mm_day ?? 0
    };
  });
}

export function areaDailySeries(payload: EtPayload): { date: string; et0: number; wet0: number }[] {
  const avg = payload.area_average?.[0]?.daily;
  if (avg?.length) {
    return avg.map((r) => ({ date: r.date, et0: r.ET0_mm_day, wet0: r.water_ET_mm_day }));
  }
  const dates = uniqueDates(payload);
  return dates.map((date) => {
    const rows = payload.daily.filter((r) => r.date === date);
    const n = rows.length || 1;
    return {
      date,
      et0: rows.reduce((s, r) => s + r.ET0_mm_day, 0) / n,
      wet0: rows.reduce((s, r) => s + r.water_ET_mm_day, 0) / n
    };
  });
}

export function hourlySeries(
  payload: EtPayload,
  date: string,
  pointId?: string | null
): { t: string; et0: number; wet0: number }[] {
  if (pointId) {
    return payload.hourly
      .filter((r) => r.point === pointId && r.datetime_local.startsWith(date))
      .map((r) => ({
        t: r.datetime_local.slice(11, 16),
        et0: r.ET0_mm,
        wet0: r.water_ET_mm
      }));
  }
  const avg = payload.area_average?.[0]?.hourly ?? [];
  return avg
    .filter((r) => r.datetime_local.startsWith(date))
    .map((r) => ({
      t: r.datetime_local.slice(11, 16),
      et0: r.ET0_mm,
      wet0: r.water_ET_mm
    }));
}

export function monthlySeries(payload: EtPayload): {
  month: string;
  short: string;
  days?: number;
  et0: number;
  wet0: number;
  waterAreaKm2?: number;
  waterLossMcm?: number;
  areaSource?: string;
}[] {
  const rows = payload.monthly ?? [];
  return rows
    .filter((r) => r && r.month && !/^total|annual/i.test(r.month.trim()))
    .map((r) => ({
      month: r.month,
      short: r.month.replace(/-\d{4}$/, ''),
      days: r.days,
      et0: Number(r.ET0_mm) || 0,
      wet0: Number(r.water_ET_mm) || 0,
      waterAreaKm2: r.water_area_km2,
      waterLossMcm: r.water_loss_MCM,
      areaSource: r.area_source
    }));
}

function readCache(): EtPayload | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as EtPayload;
  } catch {
    return null;
  }
}

function writeCache(payload: EtPayload): void {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    /* quota */
  }
}

async function loadAoi(): Promise<[number, number][]> {
  const txt = await fetch(ET_AOI_KML_URL).then((r) => r.text());
  return parseKmlOuterRing(txt);
}

async function postEvapotranspiration(kmlBlob: Blob, origin: string, signal: AbortSignal): Promise<Response> {
  const form = new FormData();
  form.append('kml', kmlBlob, 'Pimpalgaon joga Dam.kml');
  return fetch(`${origin}/api/evapotranspiration`, {
    method: 'POST',
    body: form,
    signal
  });
}

export async function fetchEvapotranspiration(): Promise<EtPayload> {
  const kmlRes = await fetch(ET_AOI_KML_URL);
  if (!kmlRes.ok) throw new Error('Study-area KML missing');
  const kmlBlob = await kmlRes.blob();
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 180_000);
  let res: Response;
  try {
    res = await postEvapotranspiration(kmlBlob, JALNETRA_ORIGIN, ctrl.signal);
    if (!res.ok) {
      res = await postEvapotranspiration(kmlBlob, JALNETRA_HOST, ctrl.signal);
    }
  } finally {
    window.clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`Evapotranspiration API ${res.status}`);
  const json = (await res.json()) as Omit<EtPayload, 'aoi'>;
  const aoi = await loadAoi();
  const payload: EtPayload = { ...json, aoi };
  writeCache(payload);
  return payload;
}

export async function loadEvapotranspiration(force = false): Promise<EtPayload> {
  const live = istToday();
  const cached = readCache();
  if (!force && cached?.as_of_utc) {
    const asOfIst = new Date(cached.as_of_utc).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata'
    });
    const dataDay = dataDateForToday(cached, live);
    if (asOfIst === live && dataDay === live) return cached;
  }
  return fetchEvapotranspiration();
}

export function cachedEvapotranspiration(): EtPayload | null {
  return readCache();
}

export const ET_POLL_MS = POLL_MS;

export function excelUrl(payload: EtPayload): string {
  const raw = payload.excel_download_url || '';
  if (raw.startsWith('http')) return raw.replace(/^http:\/\//i, 'https://');
  if (payload.excel_id) return `${JALNETRA_HOST}/api/evapotranspiration/excel/${payload.excel_id}`;
  return `${JALNETRA_HOST}${raw.startsWith('/') ? raw : `/${raw}`}`;
}

export function cellsToGeoJson(cells: EtCell[], variable: EtVariable) {
  return {
    type: 'FeatureCollection',
    features: cells.map((c) => ({
      type: 'Feature',
      properties: {
        id: c.id,
        ET0_mm_day: c.et0,
        WET0_mm_day: c.wet0,
        Hourly_ET0_mm: c.hourlyEt0,
        variable,
        lat: c.lat,
        lon: c.lon
      },
      geometry: {
        type: 'Polygon',
        coordinates: [[...c.ringLonLat.map(([lon, lat]) => [lon, lat]), [c.ringLonLat[0][0], c.ringLonLat[0][1]]]]
      }
    }))
  };
}

export function cellsToCsv(cells: EtCell[]): string {
  const head = 'id,lat,lon,ET0_mm_day,WET0_mm_day,Hourly_ET0_mm';
  const rows = cells.map(
    (c) => `${c.id},${c.lat},${c.lon},${c.et0},${c.wet0},${c.hourlyEt0}`
  );
  return [head, ...rows].join('\n');
}
