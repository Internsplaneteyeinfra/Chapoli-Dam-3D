/** Open-Meteo weather + GloFAS river discharge for the Pimpalgaon reach. */

import { addDays, dayIST, loadDischarge } from './nadiDischarge';

/** Same upstream GloFAS cell NADITWIN uses for Pimpalgaon Joga. */
export const PIMPALGAON_RIVER = { lat: 19.325005, lon: 73.875015 };

const NADITWIN_RIVER = encodeURIComponent('Pimpalgaon Joga Dam');
const NADITWIN_HOST = 'https://naditwin-production.up.railway.app';
const NADITWIN_PATHS = {
  live: `/api/live?river=${NADITWIN_RIVER}`,
  stations: `/api/stations?river=${NADITWIN_RIVER}`,
  hydrograph: `/api/hydrograph?river=${NADITWIN_RIVER}`
};

/** Picker date + hour on the India clock (`…T11:00:00+05:30`), same as the twin. */
export function nadiAtIso(dateYmd: string, hourHmm: string): string {
  const hh = hourHmm.slice(0, 2).padStart(2, '0');
  const mm = /^\d{2}:\d{2}/.test(hourHmm) ? hourHmm.slice(3, 5) : '00';
  return `${dateYmd}T${hh}:${mm}:00+05:30`;
}

export interface BasinClimate {
  ok: boolean;
  fetchedAt: string;
  mode: 'live' | 'historic';
  date: string;
  temperatureC: number | null;
  humidityPct: number | null;
  windKmh: number;
  et0MmH: number | null;
  rainNowMmH: number;
  rainPast24Mm: number;
  rainNext24Mm: number;
  source: string;
}

export interface GlofasReach {
  ok: boolean;
  fetchedAt: string;
  qNow: number | null;
  q24: number | null;
  q72: number | null;
  peak72: number | null;
  p10_24: number | null;
  p90_24: number | null;
  p10_72: number | null;
  p90_72: number | null;
  members: number;
  source: string;
  climate?: BasinClimate | null;
  chainageM?: number[];
  qAlong?: number[];
  q24Along?: number[];
  q72Along?: number[];
  peakAlong?: number[];
  stageAlong?: number[];
  depthAlong?: number[];
  dangerAlong?: number[];
  widthAlong?: number[];
  velAlong?: number[];
  marginAlong?: number[];
  rainAlong?: number[];
  q24p10Along?: number[];
  q24p90Along?: number[];
  q72p10Along?: number[];
  q72p90Along?: number[];
  qUp?: number | null;
  qOutlet?: number | null;
}

function sumSlice(arr: number[], from: number, to: number): number {
  let s = 0;
  for (let i = from; i < to && i < arr.length; i++) s += Number(arr[i]) || 0;
  return s;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export async function fetchBasinClimate(lat: number, lon: number): Promise<BasinClimate> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    '&current=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,et0_fao_evapotranspiration' +
    '&hourly=precipitation,et0_fao_evapotranspiration' +
    '&forecast_days=3&past_days=1&timezone=auto';
  const now = new Date();
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
    const json = await res.json();
    const cur = json.current ?? {};
    const hourly = json.hourly ?? {};
    const precip: number[] = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
    const times: string[] = Array.isArray(hourly.time) ? hourly.time : [];
    let idx = times.length ? times.length - 1 : 0;
    const nowIso = now.toISOString().slice(0, 13);
    for (let i = 0; i < times.length; i++) {
      if (String(times[i]).replace('T', ' ').startsWith(nowIso.replace('T', ' ').slice(0, 13)) ||
          String(times[i]).slice(0, 13) === nowIso) {
        idx = i;
        break;
      }
    }
    const closest = times.reduce((best, t, i) => {
      const d = Math.abs(Date.parse(t) - now.getTime());
      return d < best.d ? { i, d } : best;
    }, { i: idx, d: Infinity });
    idx = Number.isFinite(closest.i) ? closest.i : idx;
    return {
      ok: true,
      fetchedAt: now.toISOString(),
      mode: 'live',
      date: now.toISOString().slice(0, 10),
      temperatureC: num(cur.temperature_2m),
      humidityPct: num(cur.relative_humidity_2m),
      windKmh: num(cur.wind_speed_10m) ?? 0,
      et0MmH: num(cur.et0_fao_evapotranspiration),
      rainNowMmH: num(cur.precipitation) ?? 0,
      rainPast24Mm: sumSlice(precip, Math.max(0, idx - 23), idx + 1),
      rainNext24Mm: sumSlice(precip, idx + 1, idx + 25),
      source: 'live (Open-Meteo)'
    };
  } catch {
    return {
      ok: false,
      fetchedAt: now.toISOString(),
      mode: 'live',
      date: now.toISOString().slice(0, 10),
      temperatureC: null,
      humidityPct: null,
      windKmh: 0,
      et0MmH: null,
      rainNowMmH: 0,
      rainPast24Mm: 0,
      rainNext24Mm: 0,
      source: 'Open-Meteo offline'
    };
  }
}

export async function fetchBasinClimateHistoric(
  lat: number,
  lon: number,
  date: string,
  hourIst = 11
): Promise<BasinClimate> {
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&start_date=${date}&end_date=${date}` +
    '&hourly=temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,et0_fao_evapotranspiration' +
    '&timezone=Asia%2FKolkata';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`archive ${res.status}`);
    const json = await res.json();
    const h = json.hourly ?? {};
    const times: string[] = Array.isArray(h.time) ? h.time : [];
    const t: number[] = Array.isArray(h.temperature_2m) ? h.temperature_2m : [];
    const rh: number[] = Array.isArray(h.relative_humidity_2m) ? h.relative_humidity_2m : [];
    const p: number[] = Array.isArray(h.precipitation) ? h.precipitation : [];
    const w: number[] = Array.isArray(h.wind_speed_10m) ? h.wind_speed_10m : [];
    const e: number[] = Array.isArray(h.et0_fao_evapotranspiration) ? h.et0_fao_evapotranspiration : [];
    const want = `${date}T${String(hourIst).padStart(2, '0')}`;
    let idx = times.findIndex((s) => String(s).startsWith(want));
    if (idx < 0) idx = Math.min(times.length - 1, Math.max(0, hourIst));
    const n = Math.max(t.length, p.length);
    const rain = sumSlice(p, Math.max(0, idx - 23), idx + 1);
    return {
      ok: n > 0,
      fetchedAt: new Date().toISOString(),
      mode: 'historic',
      date,
      temperatureC: num(t[idx]),
      humidityPct: num(rh[idx]),
      windKmh: num(w[idx]) ?? 0,
      et0MmH: num(e[idx]),
      rainNowMmH: num(p[idx]) ?? 0,
      rainPast24Mm: rain,
      rainNext24Mm: 0,
      source: `historic · ${date}`
    };
  } catch {
    return {
      ok: false,
      fetchedAt: new Date().toISOString(),
      mode: 'historic',
      date,
      temperatureC: null,
      humidityPct: null,
      windKmh: 0,
      et0MmH: null,
      rainNowMmH: 0,
      rainPast24Mm: 0,
      rainNext24Mm: 0,
      source: 'archive offline'
    };
  }
}

function ymdIST(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function addDaysISO(iso: string, days: number): string {
  const t = Date.parse(`${iso}T00:00:00+05:30`);
  return ymdIST(new Date(t + days * 86400000));
}

function pickDayIndex(times: string[], day: string): number {
  const i = times.findIndex((t) => String(t).slice(0, 10) === day);
  if (i >= 0) return i;
  return Math.max(0, times.length - 1);
}

export async function fetchGlofas(
  lat: number,
  lon: number,
  pastDaysOrDate: number | string = 1
): Promise<GlofasReach> {
  const isDate = typeof pastDaysOrDate === 'string';
  const day = isDate ? pastDaysOrDate : ymdIST(new Date());
  const start = addDaysISO(day, -2);
  const end = addDaysISO(day, 5);
  const url =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    '&daily=river_discharge,river_discharge_mean,river_discharge_median,river_discharge_p25,river_discharge_p75' +
    '&cell_selection=nearest' +
    `&start_date=${start}&end_date=${end}`;
  const stamp = new Date().toISOString();
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`flood ${res.status}`);
    const json = await res.json();
    const d = json.daily ?? {};
    const times: string[] = Array.isArray(d.time) ? d.time : [];
    const q: number[] = Array.isArray(d.river_discharge) ? d.river_discharge.map(Number) : [];
    const med: number[] = Array.isArray(d.river_discharge_median) ? d.river_discharge_median.map(Number) : q;
    const p25: number[] = Array.isArray(d.river_discharge_p25) ? d.river_discharge_p25.map(Number) : [];
    const p75: number[] = Array.isArray(d.river_discharge_p75) ? d.river_discharge_p75.map(Number) : [];
    const today = pickDayIndex(times, day);
    const i24 = Math.min(q.length - 1, today + 1);
    const i72 = Math.min(q.length - 1, today + 3);
    const window = med.slice(today, today + 4).filter((v) => Number.isFinite(v));
    return {
      ok: q.length > 0,
      fetchedAt: stamp,
      qNow: num(q[today] ?? med[today]),
      q24: num(q[i24] ?? med[i24]),
      q72: num(q[i72] ?? med[i72]),
      peak72: window.length ? Math.max(...window) : null,
      p10_24: num(p25[i24]),
      p90_24: num(p75[i24]),
      p10_72: num(p25[i72]),
      p90_72: num(p75[i72]),
      members: 51,
      source: 'reach discharge'
    };
  } catch {
    return {
      ok: false,
      fetchedAt: stamp,
      qNow: null,
      q24: null,
      q72: null,
      peak72: null,
      p10_24: null,
      p90_24: null,
      p10_72: null,
      p90_72: null,
      members: 0,
      source: 'offline'
    };
  }
}

function asQ(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function numList(v: unknown): number[] {
  return Array.isArray(v) ? v.map(Number).map((n) => (Number.isFinite(n) ? n : 0)) : [];
}

export async function nadiJson(path: string): Promise<unknown | null> {
  for (const url of [`/naditwin${path}`, `${NADITWIN_HOST}${path}`]) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      return await res.json();
    } catch {
      /* try next */
    }
  }
  return null;
}

function climateFromNadi(
  w: Record<string, unknown> | null | undefined,
  stamp: string,
  mode: BasinClimate['mode'] = 'live'
): BasinClimate | null {
  if (!w) return null;
  return {
    ok: true,
    fetchedAt: stamp,
    mode,
    date: stamp.slice(0, 10),
    temperatureC: asQ(w.temperature_c),
    humidityPct: asQ(w.humidity_pct),
    windKmh: asQ(w.wind_kmh) ?? 0,
    et0MmH: asQ(w.et0_mmh),
    rainNowMmH: asQ(w.rain_now_mmh) ?? 0,
    rainPast24Mm: asQ(w.rain_past_24h_mm) ?? 0,
    rainNext24Mm: asQ(w.rain_next_24h_mm) ?? 0,
    source: mode === 'historic' ? `historic · ${stamp.slice(0, 10)}` : 'live'
  };
}

let nadiCache: { at: number; key: string; value: GlofasReach } | null = null;

/** Position of every 10 m station, needed to pick its GloFAS cell. */
let stationPos: { lat: number[]; lon: number[] } | null = null;

async function stationPositions(): Promise<{ lat: number[]; lon: number[] } | null> {
  if (!stationPos) {
    const st = (await nadiJson(NADITWIN_PATHS.stations)) as Record<string, unknown> | null;
    if (st) stationPos = { lat: numList(st.lat), lon: numList(st.lon) };
  }
  return stationPos;
}

export function qAtChainage(feed: GlofasReach | null | undefined, chainageM: number): number {
  const qs = feed?.qAlong;
  const ch = feed?.chainageM;
  if (qs?.length && ch?.length) {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < ch.length; i++) {
      const d = Math.abs(ch[i] - chainageM);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    const v = qs[best];
    if (Number.isFinite(v)) return v;
  }
  return Number.isFinite(feed?.qNow) ? (feed?.qNow as number) : 0;
}

/** Live or historic Q / weather / 10 m chainage from NADITWIN (`at` = their historic clock). */
export async function fetchNadiTwinReach(opts?: { at?: string }): Promise<GlofasReach> {
  const at = opts?.at;
  const cacheKey = at ?? 'live';
  if (!at && nadiCache && nadiCache.key === cacheKey && Date.now() - nadiCache.at < 20_000 && nadiCache.value.ok) {
    return nadiCache.value;
  }
  const stamp = at ?? new Date().toISOString();
  const empty: GlofasReach = {
    ok: false,
    fetchedAt: stamp,
    qNow: null,
    q24: null,
    q72: null,
    peak72: null,
    p10_24: null,
    p90_24: null,
    p10_72: null,
    p90_72: null,
    members: 0,
    source: 'offline'
  };
  const atQ = at ? `&at=${encodeURIComponent(at)}` : '';
  const [live, stations] = await Promise.all([
    nadiJson(`${NADITWIN_PATHS.live}${atQ}`),
    nadiJson(`${NADITWIN_PATHS.stations}${atQ}`)
  ]);
  const json = (live ?? {}) as Record<string, unknown>;
  const st = (stations ?? {}) as Record<string, unknown>;
  const segs: Array<{
    q_now?: number;
    q_peak_72h_median?: number;
    forecast?: Record<string, { p10?: number; p50?: number; p90?: number }>;
  }> = Array.isArray(json.segments) ? (json.segments as typeof segs) : [];
  const first = segs[0];
  const last = segs[segs.length - 1];
  const chainageM = numList(st.chainage_m);
  stationPos = { lat: numList(st.lat), lon: numList(st.lon) };
  const today = dayIST(new Date(stamp));
  const flow = await loadDischarge(stationPos.lat, stationPos.lon, today, addDays(today, 3));
  const n = stationPos.lat.length;
  const along = (offset: number, band: 'q' | 'lo' | 'hi' = 'q') =>
    flow ? Array.from({ length: n }, (_, i) => flow.onDay(i, addDays(today, offset), band)) : [];
  const qAlong = along(0);
  const q24Along = along(1);
  const q72Along = along(3);
  const peakAlong = flow
    ? Array.from({ length: n }, (_, i) =>
        Math.max(...[0, 1, 2, 3].map((d) => flow.onDay(i, addDays(today, d))).filter(Number.isFinite))
      )
    : [];
  const qUp = asQ(qAlong[0]);
  const qOutlet = asQ(qAlong[qAlong.length - 1]);
  const qNow = qUp ?? qOutlet;
  if (qNow == null) {
    if (nadiCache?.key === cacheKey && nadiCache.value.ok && Date.now() - nadiCache.at <= 120_000) {
      return { ...nadiCache.value, source: 'stale · NadiTwin' };
    }
    return empty;
  }
  const tail = (values: number[]) => asQ(values[values.length - 1]);
  const value: GlofasReach = {
    ok: true,
    fetchedAt: stamp,
    qNow,
    q24: tail(q24Along) ?? qNow,
    q72: tail(q72Along) ?? qNow,
    peak72: tail(peakAlong) ?? qNow,
    p10_24: tail(along(1, 'lo')),
    p90_24: tail(along(1, 'hi')),
    p10_72: tail(along(3, 'lo')),
    p90_72: tail(along(3, 'hi')),
    members: 51,
    source: at ? 'historic' : 'live',
    climate: climateFromNadi(json.weather as Record<string, unknown> | undefined, stamp, at ? 'historic' : 'live'),
    chainageM,
    qAlong,
    q24Along,
    q72Along,
    peakAlong,
    stageAlong: numList(st.stage),
    depthAlong: numList(st.depth_m),
    dangerAlong: numList(st.danger_level),
    widthAlong: numList(st.width_m),
    velAlong: numList(st.velocity_ms),
    marginAlong: numList(st.margin_m),
    rainAlong: numList(st.rain_now_mmh),
    q24p10Along: along(1, 'lo'),
    q24p90Along: along(1, 'hi'),
    q72p10Along: along(3, 'lo'),
    q72p90Along: along(3, 'hi'),
    qUp,
    qOutlet
  };
  nadiCache = { at: Date.now(), key: cacheKey, value };
  return value;
}

export interface HydroPoint {
  t: number;
  label: string;
  rain: number;
  q: number;
  qLo: number;
  qHi: number;
  stage: number;
  stageLo: number;
  stageHi: number;
  forecast: boolean;
}

export type HydroWindow = {
  id: string;
  label: string;
  group: 'rolling' | 'year';
  pastDays?: number;
  forecastDays: number;
  year?: number;
  since?: string;
};

export function buildHydroWindows(asOf = new Date()): HydroWindow[] {
  const y = Number(ymdIST(asOf).slice(0, 4));
  const rolling: HydroWindow[] = [
    { id: '1d', label: 'past 1 day + 24 h forecast', group: 'rolling', pastDays: 1, forecastDays: 1 },
    { id: '72h', label: 'past 72 h + 72 h forecast', group: 'rolling', pastDays: 3, forecastDays: 3 },
    { id: '7d', label: 'past 7 days + 72 h forecast', group: 'rolling', pastDays: 7, forecastDays: 3 },
    { id: '30d', label: 'past 30 days + 72 h forecast', group: 'rolling', pastDays: 30, forecastDays: 3 },
    { id: '90d', label: 'past 90 days + 72 h forecast', group: 'rolling', pastDays: 90, forecastDays: 3 },
    { id: '1y', label: 'past 1 year + 72 h forecast', group: 'rolling', pastDays: 365, forecastDays: 3 },
    {
      id: 'all',
      label: 'all history since 1 Jan 2021 + 72 h forecast',
      group: 'rolling',
      since: '2021-01-01',
      forecastDays: 3
    }
  ];
  const years: HydroWindow[] = [];
  for (let yr = 2021; yr <= y; yr++) {
    const current = yr === y;
    years.push({
      id: `y${yr}`,
      label: current ? `Year ${yr} (1 Jan – today + 72 h forecast)` : `Year ${yr} (1 Jan – 31 Dec)`,
      group: 'year',
      year: yr,
      forecastDays: current ? 3 : 0
    });
  }
  return [...rolling, ...years];
}

export const HYDRO_WINDOWS = buildHydroWindows();

export function hydroWindowRange(
  w: HydroWindow,
  asOf = new Date()
): { start: string; end: string; asOfDay: string } {
  const asOfDay = ymdIST(asOf);
  if (w.since) return { start: w.since, end: addDaysISO(asOfDay, w.forecastDays), asOfDay };
  if (w.year) {
    const start = `${w.year}-01-01`;
    const end = w.year === Number(asOfDay.slice(0, 4)) ? addDaysISO(asOfDay, w.forecastDays) : `${w.year}-12-31`;
    return { start, end, asOfDay };
  }
  const past = w.pastDays ?? 3;
  return { start: addDaysISO(asOfDay, -past), end: addDaysISO(asOfDay, w.forecastDays), asOfDay };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function spanDays(start: string, end: string): number {
  return Math.max(1, Math.round((Date.parse(`${end}T00:00:00+05:30`) - Date.parse(`${start}T00:00:00+05:30`)) / 86400000));
}

function ratingStage(q: number, bed: number, width: number): number {
  const k = 10;
  const depth = Math.pow(Math.max(0.05, q) / Math.max(8, width * k), 0.6);
  return bed + depth;
}

function downsample<T>(rows: T[], max = 420): T[] {
  if (rows.length <= max) return rows;
  const step = rows.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(rows[Math.min(rows.length - 1, Math.round(i * step))]);
  return out;
}

function parseNadiTime(s: string): number {
  const t = Date.parse(s.endsWith('Z') || s.includes('+') ? s.replace('Z', 'Z') : `${s}Z`);
  return Number.isFinite(t) ? t : Date.parse(s);
}

function nadiHydroQuery(w: HydroWindow): { hours?: string; year?: number; fh: number; agg?: string } {
  const fh = Math.max(0, Math.round((w.forecastDays ?? 0) * 24)) || (w.year ? 0 : 72);
  if (w.year) return { year: w.year, fh };
  if (w.since || w.id === 'all') return { hours: 'all', fh: 72 };
  const hours = Math.max(24, Math.round((w.pastDays ?? 3) * 24));
  const agg = hours >= 72 && hours <= 720 ? 'daily' : undefined;
  return { hours: String(hours), fh: w.id === '1d' ? 24 : fh, agg };
}

function hydroPointsFromNadi(json: Record<string, unknown>, window: HydroWindow): HydroPoint[] {
  const times = Array.isArray(json.times) ? json.times.map(String) : [];
  const obsS = numList(json.observed);
  const obsQ = numList(json.observed_q);
  const obsR = numList(json.observed_rain);
  const fc = (json.forecast ?? {}) as Record<string, unknown>;
  const fcTimes = Array.isArray(fc.times) ? fc.times.map(String) : [];
  const fcS = numList(fc.median);
  const fcSlo = numList(fc.p10);
  const fcShi = numList(fc.p90);
  const fcQ = numList(fc.q_median);
  const fcQlo = numList(fc.q_p10);
  const fcQhi = numList(fc.q_p90);
  const fcR = numList(fc.rain);
  const days = (window.pastDays ?? 3) + (window.forecastDays ?? 0);
  const labelOf = (ms: number) =>
    new Date(ms).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: days > 40 ? '2-digit' : undefined,
      hour: days <= 14 ? '2-digit' : undefined,
      minute: days <= 14 ? '2-digit' : undefined,
      hour12: false
    });

  const out: HydroPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = parseNadiTime(times[i]);
    if (!Number.isFinite(t)) continue;
    const q = obsQ[i] ?? 0;
    const s = obsS[i] ?? 0;
    out.push({
      t,
      label: labelOf(t),
      rain: obsR[i] ?? 0,
      q,
      qLo: q,
      qHi: q,
      stage: s,
      stageLo: s,
      stageHi: s,
      forecast: false
    });
  }
  for (let i = 0; i < fcTimes.length; i++) {
    const t = parseNadiTime(fcTimes[i]);
    if (!Number.isFinite(t)) continue;
    const q = fcQ[i] ?? 0;
    const s = fcS[i] ?? 0;
    out.push({
      t,
      label: labelOf(t),
      rain: fcR[i] ?? 0,
      q,
      qLo: fcQlo[i] ?? q,
      qHi: fcQhi[i] ?? q,
      stage: s,
      stageLo: fcSlo[i] ?? s,
      stageHi: fcShi[i] ?? s,
      forecast: true
    });
  }
  out.sort((a, b) => a.t - b.t);
  return downsample(out, days <= 4 ? 96 : days <= 40 ? 280 : 420);
}

export async function fetchNadiHydroSeries(opts: {
  window: HydroWindow;
  at?: string;
  i0?: number;
  i1?: number;
}): Promise<HydroPoint[]> {
  const q = nadiHydroQuery(opts.window);
  const tz = -new Date().getTimezoneOffset();
  const parts = [
    NADITWIN_PATHS.hydrograph,
    `i0=${opts.i0 ?? 0}`,
    `i1=${opts.i1 ?? 1984}`,
    `fh=${q.fh}`,
    q.year != null ? `year=${q.year}` : `hours=${q.hours}`,
    q.agg ? `agg=${q.agg}` : '',
    `tz=${tz}`,
    opts.at ? `at=${encodeURIComponent(opts.at)}` : ''
  ].filter(Boolean);
  const path = parts[0] + '&' + parts.slice(1).join('&').replace(/&&+/g, '&');
  const json = (await nadiJson(path)) as Record<string, unknown> | null;
  if (!json || (!Array.isArray(json.times) && !json.forecast)) return [];
  await applyDischarge(json, opts.i0 ?? 0, opts.i1 ?? 1984);
  return hydroPointsFromNadi(json, opts.window);
}

/** Swap the API's modelled discharge for the GloFAS values, averaged over stations i0…i1. */
async function applyDischarge(json: Record<string, unknown>, i0: number, i1: number): Promise<void> {
  const times = Array.isArray(json.times) ? json.times.map(String) : [];
  const fc = json.forecast as Record<string, unknown> | undefined;
  const fcTimes = Array.isArray(fc?.times) ? (fc.times as unknown[]).map(String) : [];
  const all = [...times, ...fcTimes].map(parseNadiTime).filter(Number.isFinite);
  const pos = await stationPositions();
  const flow =
    pos && all.length
      ? await loadDischarge(
          pos.lat,
          pos.lon,
          addDays(dayIST(Math.min(...all)), -1),
          addDays(dayIST(Math.max(...all)), 1)
        )
      : null;
  const daily = json.agg === 'daily' || Number(json.step_h) >= 24;
  const series = (stamps: string[], band: 'q' | 'lo' | 'hi' = 'q') =>
    stamps.map((s) => {
      if (!flow) return NaN;
      const ms = parseNadiTime(s);
      const day = dayIST(ms);
      let sum = 0;
      let count = 0;
      for (let i = i0; i <= i1; i++) {
        const v = daily ? flow.onDay(i, day, band) : flow.atTime(i, ms, band);
        if (Number.isFinite(v)) {
          sum += v;
          count++;
        }
      }
      return count ? Math.round((sum / count) * 1000) / 1000 : NaN;
    });
  json.observed_q = series(times);
  if (fc) {
    fc.q_median = series(fcTimes);
    fc.q_p10 = series(fcTimes, 'lo');
    fc.q_p90 = series(fcTimes, 'hi');
  }
}

export async function fetchHydroSeries(opts: {
  lat: number;
  lon: number;
  waterLevel: number;
  qNow: number;
  window: HydroWindow;
  asOf?: string;
  bed?: number | null;
  width?: number;
}): Promise<HydroPoint[]> {
  const asOf = opts.asOf ? new Date(`${opts.asOf}T12:00:00+05:30`) : new Date();
  const { start, end, asOfDay } = hydroWindowRange(opts.window, asOf);
  const days = spanDays(start, end);
  const lat = opts.lat.toFixed(4);
  const lon = opts.lon.toFixed(4);
  const useHourly = days <= 14;
  const floodUrl =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${lat}&longitude=${lon}` +
    '&daily=river_discharge,river_discharge_median,river_discharge_p25,river_discharge_p75' +
    `&start_date=${start}&end_date=${end}`;
  const rainUrl = useHourly
    ? days <= 90
      ? `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=precipitation&start_date=${start}&end_date=${end}&timezone=Asia%2FKolkata`
      : `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&hourly=precipitation&start_date=${start}&end_date=${end}&timezone=Asia%2FKolkata`
    : `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&daily=precipitation_sum&start_date=${start}&end_date=${end}&timezone=Asia%2FKolkata`;

  try {
    const [fw, rw0] = await Promise.all([fetch(floodUrl), fetch(rainUrl)]);
    let rw = rw0;
    if (!rw.ok && rainUrl.includes('api.open-meteo.com/v1/forecast')) {
      rw = await fetch(
        `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&${
          useHourly ? 'hourly=precipitation' : 'daily=precipitation_sum'
        }&start_date=${start}&end_date=${end}&timezone=Asia%2FKolkata`
      );
    }
    const flood = fw.ok ? await fw.json() : {};
    const rainJ = rw.ok ? await rw.json() : {};
    const dTimes: string[] = Array.isArray(flood.daily?.time) ? flood.daily.time : [];
    const dQ: number[] = Array.isArray(flood.daily?.river_discharge_median)
      ? flood.daily.river_discharge_median.map(Number)
      : Array.isArray(flood.daily?.river_discharge)
        ? flood.daily.river_discharge.map(Number)
        : [];
    const dLo: number[] = Array.isArray(flood.daily?.river_discharge_p25) ? flood.daily.river_discharge_p25.map(Number) : dQ;
    const dHi: number[] = Array.isArray(flood.daily?.river_discharge_p75) ? flood.daily.river_discharge_p75.map(Number) : dQ;

    let tRain: string[] = [];
    let vRain: number[] = [];
    if (useHourly && Array.isArray(rainJ.hourly?.time)) {
      tRain = rainJ.hourly.time;
      vRain = (rainJ.hourly.precipitation ?? []).map(Number);
    } else if (Array.isArray(rainJ.daily?.time)) {
      tRain = rainJ.daily.time;
      vRain = (rainJ.daily.precipitation_sum ?? []).map(Number);
    }

    const q0 =
      Number.isFinite(opts.qNow) && opts.qNow > 0
        ? opts.qNow
        : dQ.find((v) => Number.isFinite(v) && v > 0) ?? 0.4;
    const bed = opts.bed != null && Number.isFinite(opts.bed) ? opts.bed : opts.waterLevel - 5;
    const width = opts.width && opts.width > 4 ? opts.width : 40;
    const rawNow = ratingStage(q0, bed, width);
    const stageOff = opts.waterLevel - rawNow;

    const qAt = (ms: number, arr: number[]) => {
      if (!dTimes.length || !arr.length) return q0;
      const day = ymdIST(new Date(ms));
      let i = dTimes.findIndex((t) => String(t).slice(0, 10) === day);
      if (i < 0) i = Math.max(0, Math.min(arr.length - 1, Math.round((ms - Date.parse(dTimes[0] + 'T00:00:00Z')) / 86400000)));
      const a = arr[Math.max(0, Math.min(arr.length - 1, i))];
      const b = arr[Math.max(0, Math.min(arr.length - 1, i + 1))];
      const av = Number.isFinite(a) ? a : q0;
      const bv = Number.isFinite(b) ? b : av;
      return Math.max(0, lerp(av, bv, 0.25));
    };

    const rainAt = (ms: number) => {
      if (!tRain.length) return 0;
      const key = useHourly
        ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 13).replace(' ', 'T')
        : ymdIST(new Date(ms));
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < tRain.length; i++) {
        const ti = Date.parse(useHourly ? tRain[i] : `${tRain[i]}T12:00:00+05:30`);
        const d = Math.abs(ti - ms);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      void key;
      return Number(vRain[best]) || 0;
    };

    const asOfMs = Date.parse(`${asOfDay}T12:00:00+05:30`);
    const ticks: number[] = [];
    if (useHourly && tRain.length) {
      for (const s of tRain) {
        const t = Date.parse(s);
        if (Number.isFinite(t)) ticks.push(t);
      }
    } else {
      for (const s of dTimes.length ? dTimes : tRain) {
        const t = Date.parse(`${String(s).slice(0, 10)}T12:00:00+05:30`);
        if (Number.isFinite(t)) ticks.push(t);
      }
    }
    ticks.sort((a, b) => a - b);
    const sampled = downsample(ticks, days <= 4 ? 96 : days <= 40 ? 280 : 420);
    const nowMs = Date.now();
    const out: HydroPoint[] = [];
    for (const t of sampled) {
      const q = qAt(t, dQ);
      const qLo = qAt(t, dLo);
      const qHi = Math.max(q, qAt(t, dHi));
      const r = rainAt(t);
      const stage = ratingStage(q, bed, width) + stageOff + r * (useHourly ? 0.012 : 0.004);
      const stageLo = ratingStage(qLo, bed, width) + stageOff;
      const stageHi = ratingStage(qHi, bed, width) + stageOff + r * 0.006;
      out.push({
        t,
        label: new Date(t).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: '2-digit',
          year: days > 40 ? '2-digit' : undefined,
          hour: days <= 14 ? '2-digit' : undefined,
          minute: days <= 14 ? '2-digit' : undefined,
          hour12: false
        }),
        rain: r,
        q,
        qLo,
        qHi,
        stage,
        stageLo,
        stageHi,
        forecast: t > Math.min(nowMs, asOfMs) + 18 * 3600 * 1000
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function fmtClock(d = new Date()): string {
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}
