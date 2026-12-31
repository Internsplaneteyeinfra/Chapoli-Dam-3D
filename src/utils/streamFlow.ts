/*
 * Joining streams for one day, exactly as NadiTwin's "Pimpalgaon Joga Dam streams" page works them out.
 * The stream lines, the always-water list and the rain limits are read from that page itself;
 * rain and discharge come from the same Open-Meteo requests it makes.
 */

const NADITWIN_HOST = 'https://naditwin-production.up.railway.app';
export const NADI_STREAMS_URL = `${NADITWIN_HOST}/?view=pimpalgaon-streams`;

export type LatLon = [number, number];

export interface NadiStream {
  id: string;
  name: string;
  g: LatLon[][];
  /** Parts lying inside the dam water */
  w: LatLon[][];
  wm: number;
  len: number;
  mid: LatLon;
  cell: number;
}

export interface NadiNetwork {
  streams: NadiStream[];
  /** Dam, weirs and water body drawn on the map */
  context: Array<{ name: string; poly: boolean; g: LatLon[][] }>;
  /** Dam water picture laid over the map */
  waterPng: string;
  cells: Array<{ lat: number; lon: number; n: number }>;
  always: Set<string>;
  /** mm of rain in a day needed on dry, normal and wet ground */
  need: number[];
  /** mm in one hour that also starts flow */
  burst: number;
}

/** One line to draw in 3D */
export interface FlowLine {
  id: string;
  points: LatLon[];
  colour: string;
  radius: number;
  speed: number;
  lengthM: number;
  info: string;
}

/** The few things shown about one stream on one day */
export interface StreamSummary {
  name: string;
  rain: number | null;
  discharge: number | null;
  status: string;
  colour: string;
}

export interface StreamDay {
  date: string;
  streams: Record<string, StreamSummary>;
  lines: FlowLine[];
  total: number;
  water: number;
  noData: number;
  inWaterArea: number;
}

export const WATER = '#1668dc';
export const NO_WATER = '#f5c400';
export const NO_DATA = '#999999';

const CELL = 0.05;

let networkPromise: Promise<NadiNetwork> | null = null;

async function readPage(): Promise<string> {
  for (const url of ['/naditwin/?view=pimpalgaon-streams', NADI_STREAMS_URL]) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const html = await res.text();
      if (html.includes('id="pj-data"')) return html;
    } catch {
      /* try the next address */
    }
  }
  throw new Error('NadiTwin is not answering right now.');
}

function midpoint(line: LatLon[]): LatLon {
  const lens = [0];
  for (let i = 1; i < line.length; i++) {
    lens.push(lens[i - 1] + Math.hypot((line[i][1] - line[i - 1][1]) * 0.944, line[i][0] - line[i - 1][0]));
  }
  const half = lens[lens.length - 1] / 2;
  const i = Math.max(1, lens.findIndex((v) => v >= half));
  const f = (half - lens[i - 1]) / (lens[i] - lens[i - 1] || 1);
  return [0, 1].map((k) => line[i - 1][k] + f * (line[i][k] - line[i - 1][k])) as LatLon;
}

async function buildNetwork(): Promise<NadiNetwork> {
  const html = await readPage();
  const data = html.split('id="pj-data">')[1]?.split('</script>')[0];
  const always = html.match(/const ALWAYS=\[([^\]]*)\]/)?.[1];
  const need = html.match(/const NEED=\[([^\]]*)\]/)?.[1];
  const burst = html.match(/BURST=(\d+(?:\.\d+)?)/)?.[1];
  if (!data || !always || !need || !burst) throw new Error('The NadiTwin streams page has changed and can no longer be read.');

  const page = JSON.parse(data);
  const waterPng = html.split('id="pj-water-png">')[1]?.split('</script>')[0].trim() ?? '';
  const cellMap = new Map<string, number>();
  const cells: NadiNetwork['cells'] = [];
  const streams = (page.streams as NadiStream[]).map((s) => {
    const mid = midpoint(s.g.reduce((a, b) => (b.length > a.length ? b : a)));
    const a = Math.floor(mid[0] / CELL);
    const b = Math.floor(mid[1] / CELL);
    let cell = cellMap.get(`${a}_${b}`);
    if (cell === undefined) {
      cell = cells.push({ lat: +((a + 0.5) * CELL).toFixed(3), lon: +((b + 0.5) * CELL).toFixed(3), n: 0 }) - 1;
      cellMap.set(`${a}_${b}`, cell);
    }
    return { ...s, mid, cell };
  });

  // Cells are numbered north to south, then west to east, as on the page
  const order = cells.map((_, i) => i).sort((x, y) => cells[y].lat - cells[x].lat || cells[x].lon - cells[y].lon);
  const rank = new Map(order.map((old, i) => [old, i]));
  streams.forEach((s) => { s.cell = rank.get(s.cell)!; });
  const sorted = order.map((i) => cells[i]);
  streams.forEach((s) => { sorted[s.cell].n++; });

  return {
    streams,
    context: page.context ?? [],
    waterPng,
    cells: sorted,
    always: new Set([...always.matchAll(/'([^']+)'/g)].map((m) => m[1])),
    need: need.split(',').map(Number),
    burst: Number(burst)
  };
}

export function loadNetwork(): Promise<NadiNetwork> {
  networkPromise ??= buildNetwork().catch((cause) => {
    networkPromise = null;
    throw cause;
  });
  return networkPromise;
}

export const shiftDay = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

async function getRows(url: string, expected: number, signal?: AbortSignal): Promise<any[]> {
  const res = await fetch(url, { signal, cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`Open-Meteo: ${json.reason || `HTTP ${res.status}`}`);
  const rows = Array.isArray(json) ? json : [json];
  if (rows.length !== expected) throw new Error('Open-Meteo returned an unexpected number of locations.');
  return rows;
}

/** One data cell's daily values, keyed by date */
export interface CellSeries {
  q: Record<string, number | null>;
  r: Record<string, number | null>;
  /** 24 hourly rain values of the day */
  h: Record<string, Array<number | null>>;
}

export interface Rule {
  wet: boolean;
  why: string;
}

/** NadiTwin's rainfall-runoff test for one cell on one day; null when there is no rain figure */
export function runoff(net: NadiNetwork, cell: CellSeries, date: string): Rule | null {
  const r = cell.r[date];
  if (r == null) return null;
  let before = 0;
  for (let k = 1; k <= 5; k++) before += cell.r[shiftDay(date, -k)] || 0;
  const month = Number(date.slice(5, 7));
  const monsoon = month >= 6 && month <= 10;
  const ground = before < (monsoon ? 36 : 13) ? 0 : before > (monsoon ? 53 : 28) ? 2 : 1;
  const peaks = (cell.h[date] ?? []).filter((v): v is number => v != null);
  const peak = peaks.length ? Math.max(...peaks) : null;
  return {
    wet: r >= net.need[ground] || (peak != null && peak >= net.burst),
    why: `rain ${r.toFixed(1)} mm${peak == null ? '' : `, peak ${peak.toFixed(1)} mm/h`}; ${['dry', 'normal', 'wet'][ground]} ground (previous 5 days ${before.toFixed(1)} mm) needs ${net.need[ground]} mm or a ${net.burst} mm/h burst`
  };
}

export const rainColour = (rule: Rule | null) => (!rule ? NO_DATA : rule.wet ? WATER : NO_WATER);
/** Whether a stream counts as having water (part inside the dam water always does) */
export const streamState = (net: NadiNetwork, s: NadiStream, rule: Rule | null) => (s.wm > 0 || net.always.has(s.id) ? WATER : rainColour(rule));
/** Colour of the whole line; the part inside the water is drawn blue on top */
export const lineColour = (net: NadiNetwork, s: NadiStream, rule: Rule | null) => (net.always.has(s.id) || s.wm >= s.len ? WATER : rainColour(rule));
export const stateName = (colour: string) => (colour === WATER ? 'water' : colour === NO_WATER ? 'no water' : 'no data');
export const statusText = (net: NadiNetwork, s: NadiStream, rule: Rule | null) =>
  net.always.has(s.id)
    ? 'water (always water)'
    : s.wm > 0
      ? `water (inside dam water for ${s.wm} of ${s.len} m${s.wm < s.len ? `; rest ${rule?.wet ? 'flowing' : 'dry'}: ${rule?.why ?? 'no rain data'}` : ''})`
      : `${stateName(rainColour(rule))} (${rule?.why ?? 'no rain data'})`;

export const rainUrlFor = (date: string) =>
  date < '2026' ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://historical-forecast-api.open-meteo.com/v1/forecast';

export interface StreamYear {
  cells: CellSeries[];
  /** Grid points the two services answered for */
  qAt: string[];
  rAt: string[];
  fetchedAt: number;
}

const years = new Map<string, Promise<StreamYear>>();

function toSeries(flood: any, rain: any): CellSeries {
  const series: CellSeries = { q: {}, r: {}, h: {} };
  flood.daily.time.forEach((d: string, i: number) => { series.q[d] = flood.daily.river_discharge[i]; });
  rain.daily.time.forEach((d: string, i: number) => { series.r[d] = rain.daily.precipitation_sum[i]; });
  rain.hourly.time.forEach((t: string, i: number) => { (series.h[t.slice(0, 10)] ??= []).push(rain.hourly.precipitation[i]); });
  return series;
}

async function fetchRange(net: NadiNetwork, from: string, to: string, signal?: AbortSignal): Promise<StreamYear> {
  const where = `latitude=${net.cells.map((c) => c.lat)}&longitude=${net.cells.map((c) => c.lon)}`;
  const [flood, rain] = await Promise.all([
    getRows(`https://flood-api.open-meteo.com/v1/flood?${where}&daily=river_discharge&start_date=${from}&end_date=${to}`, net.cells.length, signal),
    // five days earlier, for the wetness of the ground on the first day
    getRows(`${rainUrlFor(from)}?${where}&daily=precipitation_sum&hourly=precipitation&timezone=Asia%2FKolkata&start_date=${shiftDay(from, -5)}&end_date=${to}`, net.cells.length, signal)
  ]);
  const at = (rows: any[]) => rows.map((x) => `${(+x.latitude).toFixed(3)}, ${(+x.longitude).toFixed(3)}`);
  return { cells: net.cells.map((_, i) => toSeries(flood[i], rain[i])), qAt: at(flood), rAt: at(rain), fetchedAt: Date.now() };
}

/** A whole calendar year up to today, kept until the day changes or "Fetch again" */
export function loadYear(net: NadiNetwork, year: string, today: string, force = false): Promise<StreamYear> {
  const end = year === today.slice(0, 4) ? today : `${year}-12-31`;
  const key = `${year}_${end}`;
  let job = force ? undefined : years.get(key);
  if (!job) {
    job = fetchRange(net, `${year}-01-01`, end).catch((cause) => {
      years.delete(key);
      throw cause;
    });
    years.set(key, job);
  }
  return job;
}

/** Stream number and name, without the stream order */
export const streamName = (s: NadiStream) => `${s.id} ${s.name.replace(/\(order \d+\)/i, '')}`.trim();

export const statusLabel = (colour: string) => (colour === WATER ? 'Water' : colour === NO_WATER ? 'No water' : 'No data');

/** Hover text: name, date, rain, discharge and water or no water */
export const hoverParts = (s: NadiStream, date: string, rain: number | null | undefined, discharge: number | null | undefined, colour: string) => [
  streamName(s),
  date,
  `Rain ${rain == null ? '–' : `${rain.toFixed(1)} mm`}`,
  `Discharge ${discharge == null ? '–' : `${discharge.toFixed(2)} m³/s`}`,
  statusLabel(colour)
];

export async function fetchStreamDay(date: string, signal: AbortSignal): Promise<StreamDay> {
  const net = await loadNetwork();
  const { cells: series } = await fetchRange(net, date, date, signal);
  const cells = series.map((c) => ({ r: c.r[date] ?? null, q: c.q[date] ?? null, rule: runoff(net, c, date) }));

  const day: StreamDay = { date, streams: {}, lines: [], total: net.streams.length, water: 0, noData: 0, inWaterArea: 0 };
  const inWater: FlowLine[] = [];
  for (const s of net.streams) {
    const c = cells[s.cell];
    const always = net.always.has(s.id);
    const byRain = rainColour(c.rule);
    const state = streamState(net, s, c.rule);
    if (state === WATER) day.water++;
    if (state === NO_DATA) day.noData++;
    if (s.wm > 0) day.inWaterArea++;

    // Water lines are thicker and their arrows faster when the cell's river discharge is higher
    const level = (c.q ?? 0) >= 5 ? 2 : (c.q ?? 0) >= 0.5 ? 1 : 0;
    const flowing = { colour: WATER, radius: [13, 17, 22][level], speed: [0.12, 0.45, 1.1][level] };
    const colour = lineColour(net, s, c.rule);
    const look = colour === WATER ? flowing : { colour, radius: 9, speed: 0 };
    // Each line's hover says what that line is drawn as
    const text = (drawn: string) => hoverParts(s, date, c.r, c.q, drawn).join(' · ');
    for (const points of s.g) day.lines.push({ id: s.id, points, lengthM: s.len, info: text(colour), ...look });
    for (const points of s.w) inWater.push({ id: s.id, points, lengthM: s.len, info: text(WATER), ...flowing });
    // A stream with only its dam-water part wet says so
    const partly = state === WATER && colour !== WATER;
    day.streams[s.id] = {
      name: streamName(s),
      rain: c.r,
      discharge: c.q,
      status: partly ? 'Water in the dam part only' : statusLabel(state),
      colour: state
    };
  }
  day.lines.push(...inWater);
  return day;
}
