/**
 * River stage profile and hydrograph for Pimpalgaon Joga, worked out the way NadiTwin's own river page does it:
 *   levels (stage, bed, bank crest, stage series, rain) = NadiTwin server
 *   discharge = Open-Meteo GloFAS, taken in the browser from the grid cell each 10 m chainage falls in
 * Nothing is estimated here when a source does not answer: the value stays empty.
 */
import { nadiJson } from './basinLive';

const RIVER = 'river=Pimpalgaon%20Joga%20Dam';
const CELL_DEG = 0.05;

export interface RiverMeta {
  chainageKm: number[];
  chainageLabel: string[];
  lat: number[];
  lon: number[];
  bed: number[];
  crest: number[];
  segBoundsKm: [number, number][];
  segMidCell: number[];
  freeboard: number;
  zoneWatch: number;
  zoneWarning: number;
}

export interface RiverState {
  /** False when NadiTwin could not reach Open-Meteo: its levels are then not real and are not shown */
  live: boolean;
  wse: number[];
  at: string;
}

export interface StationRange {
  i0: number;
  i1: number;
  /** Station the four single values are read at */
  cell: number;
}

export interface HydroYear {
  year: number;
  complete: boolean;
  peakStage: number;
  rainTotal: number | null;
  aboveWatch: number;
  aboveWarning: number;
  aboveDanger: number;
}

export interface Hydro {
  t: number[];
  /** Index of the first forecast point */
  nObserved: number;
  stage: (number | null)[];
  stageLo: (number | null)[];
  stageHi: (number | null)[];
  q: (number | null)[];
  rain: (number | null)[];
  levels: { watch: number; warning: number; danger: number; minDanger: number; maxDanger: number };
  datum: string;
  fromLabel: string;
  toLabel: string;
  nChainages: number;
  nUsed: number;
  stepH: number;
  daily: boolean;
  fcHours: number;
  year: HydroYear | null;
  dischargeError: string | null;
}

const list = (v: unknown): (number | null)[] =>
  Array.isArray(v) ? v.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)) : [];

let metaJob: Promise<RiverMeta> | null = null;

export function fetchRiverMeta(): Promise<RiverMeta> {
  metaJob ??= (async () => {
    const m = (await nadiJson(`/api/meta?${RIVER}`)) as Record<string, any> | null;
    if (!m?.chainage_km?.length) throw new Error('NadiTwin did not send the river geometry');
    return {
      chainageKm: m.chainage_km,
      chainageLabel: m.chainage_label,
      lat: m.lat,
      lon: m.lon,
      bed: m.bed,
      crest: m.crest,
      segBoundsKm: m.seg_bounds_km,
      segMidCell: m.seg_mid_cell,
      freeboard: m.freeboard_m ?? 0.8,
      zoneWatch: m.zone_watch_m ?? 1.7,
      zoneWarning: m.zone_warning_m ?? 0.7
    };
  })().catch((e) => {
    metaJob = null;
    throw e;
  });
  return metaJob;
}

export async function fetchRiverState(at?: string): Promise<RiverState> {
  const s = (await nadiJson(`/api/state?${RIVER}${at ? `&at=${encodeURIComponent(at)}` : ''}`)) as Record<string, any> | null;
  if (!s?.wse) throw new Error('NadiTwin did not send the water levels');
  return { live: s.mode === 'live', wse: s.wse, at: s.at };
}

/** `segment` < 0 means the whole river */
export function stationRange(meta: RiverMeta, segment: number): StationRange {
  const n = meta.chainageKm.length;
  const bounds = meta.segBoundsKm[segment];
  if (!bounds) return { i0: 0, i1: n - 1, cell: Math.floor((n - 1) / 2) };
  const [a, b] = bounds;
  let i0 = meta.chainageKm.findIndex((v) => v >= a - 1e-9);
  if (i0 < 0) i0 = 0;
  let i1 = i0;
  for (let i = i0; i < n && meta.chainageKm[i] <= b + 1e-9; i++) i1 = i;
  if (i1 <= i0) i1 = Math.min(n - 1, i0 + 1);
  return { i0, i1, cell: meta.segMidCell[segment] ?? Math.floor((i0 + i1) / 2) };
}

/* ---------- GloFAS discharge ---------- */

interface Cell {
  lat: string;
  lon: string;
  q: Record<string, number | null>;
  lo: Record<string, number | null>;
  hi: Record<string, number | null>;
}

let cellSet: { cells: Cell[]; ofStation: Cell[] } | null = null;
const jobs = new Map<string, { at: number; done: Promise<void> }>();

function cellsOf(meta: RiverMeta) {
  if (cellSet) return cellSet;
  const byKey = new Map<string, Cell>();
  const ofStation = meta.lat.map((la, i) => {
    const a = Math.floor(la / CELL_DEG);
    const b = Math.floor(meta.lon[i] / CELL_DEG);
    const key = `${a}_${b}`;
    let cell = byKey.get(key);
    if (!cell) {
      cell = { lat: ((a + 0.5) * CELL_DEG).toFixed(3), lon: ((b + 0.5) * CELL_DEG).toFixed(3), q: {}, lo: {}, hi: {} };
      byKey.set(key, cell);
    }
    return cell;
  });
  cellSet = { cells: [...byKey.values()], ofStation };
  return cellSet;
}

const istDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(ms);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

/** Fetch once and keep for 30 minutes (finished years: for good) */
function once(key: string, keep: boolean, run: () => Promise<void>): Promise<void> {
  const held = jobs.get(key);
  if (held && (keep || Date.now() - held.at < 30 * 60_000)) return held.done;
  const done = run().catch((e) => {
    jobs.delete(key);
    throw e;
  });
  jobs.set(key, { at: Date.now(), done });
  return done;
}

async function flood(cells: Cell[], query: string): Promise<any[]> {
  const url =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${cells.map((c) => c.lat)}&longitude=${cells.map((c) => c.lon)}&${query}`;
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(body.reason || `Open-Meteo HTTP ${res.status}`);
  return ([] as any[]).concat(body);
}

function loadYear(cells: Cell[], year: string): Promise<void> {
  const today = istDay(Date.now());
  const past = year < today.slice(0, 4);
  const end = past ? `${year}-12-31` : today;
  return once(`y${year}${end}`, past, async () => {
    const data = await flood(cells, `daily=river_discharge&start_date=${year}-01-01&end_date=${end}`);
    data.forEach((d, i) => d.daily.time.forEach((t: string, k: number) => (cells[i].q[t] = d.daily.river_discharge[k])));
  });
}

function loadForecast(cells: Cell[]): Promise<void> {
  const today = istDay(Date.now());
  return once(`fc${today}`, false, async () => {
    const data = await flood(
      cells,
      `daily=river_discharge,river_discharge_p25,river_discharge_p75&start_date=${addDays(today, 1)}&end_date=${addDays(today, 5)}`
    );
    data.forEach((d, i) =>
      d.daily.time.forEach((t: string, k: number) => {
        cells[i].q[t] = d.daily.river_discharge[k];
        cells[i].lo[t] = d.daily.river_discharge_p25?.[k] ?? null;
        cells[i].hi[t] = d.daily.river_discharge_p75?.[k] ?? null;
      })
    );
  });
}

/** Daily GloFAS values placed at 12:00 UTC and joined linearly */
function atHour(q: Record<string, number | null>, ms: number): number | null {
  const x = (ms - 43200000) / 86400000;
  const k = Math.floor(x);
  const d0 = new Date(k * 86400000).toISOString().slice(0, 10);
  const a = q[d0] ?? null;
  const b = q[addDays(d0, 1)] ?? null;
  return a == null ? b : b == null ? a : a + (b - a) * (x - k);
}

/** Discharge at each time, averaged over the stations i0…i1 */
async function discharge(meta: RiverMeta, times: number[], daily: boolean, i0: number, i1: number): Promise<(number | null)[]> {
  const { cells, ofStation } = cellsOf(meta);
  const thisYear = istDay(Date.now()).slice(0, 4);
  const years = new Set(times.map((t) => istDay(t).slice(0, 4)).filter((y) => y <= thisYear));
  await Promise.all([...[...years].map((y) => loadYear(cells, y)), loadForecast(cells)]);
  const weight = new Map<Cell, number>();
  // NadiTwin reads each station's cell at its chainage rounded to 10 m; done the same so the averages agree
  for (let i = i0; i <= i1; i++) {
    const cell = ofStation[Math.max(0, Math.min(ofStation.length - 1, Math.round(meta.chainageKm[i] * 100)))];
    weight.set(cell, (weight.get(cell) ?? 0) + 1);
  }
  return times.map((t) => {
    let sum = 0;
    let n = 0;
    weight.forEach((count, cell) => {
      const v = daily ? cell.q[istDay(t)] ?? null : atHour(cell.q, t);
      if (v != null) {
        sum += v * count;
        n += count;
      }
    });
    return n ? Math.round((sum / n) * 1000) / 1000 : null;
  });
}

/* ---------- hydrograph ---------- */

const WINDOW_HOURS: Record<string, string> = { '1d': '24', '72h': '72', '7d': '168', '30d': '720', '90d': '2160', '1y': '8760', all: 'all' };

export async function fetchHydro(opts: { windowId: string; i0: number; i1: number; at?: string }): Promise<Hydro> {
  const { windowId, i0, i1, at } = opts;
  const year = /^y\d{4}$/.test(windowId) ? windowId.slice(1) : null;
  const path =
    `/api/hydrograph?${RIVER}&i0=${i0}&i1=${i1}&fh=${windowId === '1d' ? 24 : 72}` +
    (year ? `&year=${year}` : `&hours=${WINDOW_HOURS[windowId] ?? '24'}`) +
    (at ? `&at=${encodeURIComponent(at)}` : '');
  const [meta, state, raw] = await Promise.all([fetchRiverMeta(), fetchRiverState(at), nadiJson(path)]);
  const h = raw as Record<string, any> | null;
  if (!h?.times || !h.levels) throw new Error('NadiTwin did not send the hydrograph');

  const fc = h.forecast ?? {};
  const obsT: number[] = h.times.map((s: string) => Date.parse(s));
  const fcT: number[] = (fc.times ?? []).map((s: string) => Date.parse(s));
  const t = [...obsT, ...fcT];
  const empty = (n: number) => Array<number | null>(n).fill(null);
  const daily = h.agg === 'daily' || (h.step_h || 1) >= 24;

  let q = empty(t.length);
  let dischargeError: string | null = null;
  try {
    q = await discharge(meta, t, daily, i0, i1);
  } catch (e) {
    dischargeError = e instanceof Error ? e.message : 'Open-Meteo did not answer';
  }

  const observed = state.live ? list(h.observed) : empty(obsT.length);
  const fcBand = (key: string) => (state.live ? list(fc[key]) : empty(fcT.length));
  const ys = h.year_summary;
  return {
    t,
    nObserved: obsT.length,
    stage: [...observed, ...fcBand('median')],
    stageLo: [...empty(obsT.length), ...fcBand('p10')],
    stageHi: [...empty(obsT.length), ...fcBand('p90')],
    q,
    rain: [
      ...(h.observed_rain ? list(h.observed_rain) : empty(obsT.length)),
      ...(fc.rain ? list(fc.rain) : empty(fcT.length))
    ],
    levels: {
      watch: h.levels.watch,
      warning: h.levels.warning,
      danger: h.levels.danger,
      minDanger: h.levels.min_danger,
      maxDanger: h.levels.max_danger
    },
    datum: h.datum || 'm',
    fromLabel: h.from_label,
    toLabel: h.to_label,
    nChainages: h.n_chainages,
    nUsed: h.n_used,
    stepH: h.step_h,
    daily: h.agg === 'daily',
    fcHours: h.fc_hours,
    year: ys
      ? {
          year: ys.year,
          complete: !!ys.complete,
          peakStage: ys.peak_stage,
          rainTotal: ys.rain_total_mm ?? null,
          aboveWatch: ys.hours_above?.watch ?? 0,
          aboveWarning: ys.hours_above?.warning ?? 0,
          aboveDanger: ys.hours_above?.danger ?? 0
        }
      : null,
    dischargeError
  };
}
