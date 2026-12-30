/**
 * River discharge as the NadiTwin page shows it for Pimpalgaon Joga.
 * NadiTwin's /api returns a modelled value; its page replaces it in the browser with
 * Open-Meteo GloFAS daily values for the ~5 km cell each 10 m chainage falls in.
 */

const CELL_DEG = 0.05;
const KEEP_MS = 30 * 60 * 1000;

export type DischargeBand = 'q' | 'lo' | 'hi';

export interface Discharge {
  /** GloFAS daily value (m³/s) at station `i` on an India-clock date; NaN when missing. */
  onDay: (i: number, day: string, band?: DischargeBand) => number;
  /** Hourly value: daily values placed at 12:00 UTC and joined linearly. */
  atTime: (i: number, ms: number, band?: DischargeBand) => number;
}

// Made once: creating a formatter costs far more than using it, and this runs for every station and hour
const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

export function dayIST(t: Date | number): string {
  return IST_DAY.format(t);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
}

type Series = Record<DischargeBand, Record<string, number>>;

const jobs = new Map<string, { at: number; series: Promise<Series[]> }>();

async function requestCells(cells: string[], start: string, end: string): Promise<Series[]> {
  const centres = cells.map((key) => key.split('_').map((n) => ((Number(n) + 0.5) * CELL_DEG).toFixed(3)));
  const res = await fetch(
    `https://flood-api.open-meteo.com/v1/flood?latitude=${centres.map((c) => c[0])}&longitude=${centres.map((c) => c[1])}` +
      `&daily=river_discharge,river_discharge_p25,river_discharge_p75&start_date=${start}&end_date=${end}`
  );
  if (!res.ok) throw new Error(`GloFAS ${res.status}`);
  const json = await res.json();
  return ([] as Array<{ daily?: Record<string, unknown[]> }>).concat(json).map((place) => {
    const out: Series = { q: {}, lo: {}, hi: {} };
    const daily = place.daily ?? {};
    (daily.time ?? []).forEach((t, k) => {
      const put = (band: DischargeBand, name: string) => {
        const v = daily[name]?.[k];
        if (typeof v === 'number') out[band][String(t)] = v;
      };
      put('q', 'river_discharge');
      put('lo', 'river_discharge_p25');
      put('hi', 'river_discharge_p75');
    });
    return out;
  });
}

/** Daily discharge for every station between two dates, or null when GloFAS cannot be reached. */
export async function loadDischarge(
  lats: number[],
  lons: number[],
  start: string,
  end: string
): Promise<Discharge | null> {
  if (!lats.length || lats.length !== lons.length) return null;
  const stationCell = lats.map((lat, i) => `${Math.floor(lat / CELL_DEG)}_${Math.floor(lons[i] / CELL_DEG)}`);
  const cells = [...new Set(stationCell)];
  const key = `${start}|${end}|${cells.join(',')}`;
  let job = jobs.get(key);
  if (!job || Date.now() - job.at > KEEP_MS) {
    job = { at: Date.now(), series: requestCells(cells, start, end) };
    jobs.set(key, job);
  }
  let series: Series[];
  try {
    series = await job.series;
  } catch {
    jobs.delete(key);
    return null;
  }
  const of = (i: number) => series[cells.indexOf(stationCell[Math.max(0, Math.min(stationCell.length - 1, i))])];
  const onDay = (i: number, day: string, band: DischargeBand = 'q') => of(i)?.[band][day] ?? NaN;
  const atTime = (i: number, ms: number, band: DischargeBand = 'q') => {
    const x = (ms - 43_200_000) / 86_400_000;
    const k = Math.floor(x);
    const d0 = new Date(k * 86_400_000).toISOString().slice(0, 10);
    const a = onDay(i, d0, band);
    const b = onDay(i, addDays(d0, 1), band);
    if (!Number.isFinite(a)) return b;
    if (!Number.isFinite(b)) return a;
    return a + (b - a) * (x - k);
  };
  return { onDay, atTime };
}
