import type { ChapoliData, DEMCell } from '../types/reservoir';
import type { ChainagePayload } from '../types/chainage';
import type { OsmFeaturesPayload, ReleaseOutlet } from '../types/osm';

export interface ChainageStation {
  chainage_m: number;
  x: number;
  z: number;
  bed_m: number | null;
  inTank: boolean;
  q_m3s: number;
  q24_m3s?: number;
  q24_lo?: number;
  q24_hi?: number;
  q72_m3s?: number;
  q72_lo?: number;
  q72_hi?: number;
  peak72_m3s?: number;
  rain_now_mmh?: number;
  width_m?: number;
  velocity_ms?: number;
  depth_m?: number;
  stage_m?: number;
  danger_m?: number;
  watch_m?: number;
  warn_m?: number;
  bank_m?: number;
  margin_m?: number;
  zone?: 'SAFE' | 'WATCH' | 'WARNING' | 'DANGER';
}

export function formatChainageKm(m: number): string {
  return `${(m / 1000).toFixed(3)}`;
}

export function formatChainage(m: number): string {
  const km = Math.floor(m / 1000);
  const rest = Math.round(m - km * 1000);
  return `${km}+${String(rest).padStart(3, '0')}`;
}

export function chainageIndexAt(payload: ChainagePayload, m: number): number {
  const step = payload.step_m || 10;
  return Math.max(0, Math.min(payload.points.length - 1, Math.round(m / step)));
}

export function nearestChainageTo(
  payload: ChainagePayload,
  x: number,
  z: number
): { index: number; chainage_m: number; dist: number } {
  const pts = payload.points;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - x;
    const dz = pts[i].z - z;
    const d = dx * dx + dz * dz;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { index: best, chainage_m: pts[best].chainage_m, dist: Math.sqrt(bestD) };
}

export interface ChainageLandmark {
  id: string;
  letter: string;
  name: string;
  chainage_m: number;
}

function letterFor(name: string, fallback: string): string {
  const t = name.trim();
  if (!t) return fallback;
  if (/^NH/i.test(t)) return 'N';
  const ch = t.replace(/[^A-Za-z\u0900-\u097F]/g, '').charAt(0);
  return (ch || fallback).toUpperCase();
}

/** Named stations snapped onto the 10 m chainage (bridges, dam, outlets, nearby villages). */
export function buildChainageLandmarks(
  chainage: ChainagePayload,
  osm?: OsmFeaturesPayload | null,
  dam?: ChapoliData['dam_geometry']
): ChainageLandmark[] {
  const raw: { id: string; letter: string; name: string; x: number; z: number }[] = [];
  if (dam) {
    raw.push({
      id: 'dam',
      letter: 'D',
      name: dam.name || 'Dam',
      x: (dam.northAbutmentLocal[0] + dam.southAbutmentLocal[0]) / 2,
      z: (dam.northAbutmentLocal[1] + dam.southAbutmentLocal[1]) / 2
    });
  }
  for (const o of osm?.outlets ?? []) {
    raw.push({
      id: o.id,
      letter: o.kind === 'canal_head' ? 'C' : 'R',
      name: o.name,
      x: o.x,
      z: o.z
    });
  }
  for (const b of osm?.bridges ?? []) {
    const p = b.points[Math.floor(b.points.length / 2)];
    if (!p) continue;
    raw.push({
      id: `br-${b.id}`,
      letter: letterFor(b.name || '', 'B'),
      name: b.name || 'Bridge',
      x: p[0],
      z: p[1]
    });
  }
  for (const p of osm?.places ?? []) {
    if (p.kind === 'peak') continue;
    raw.push({
      id: `pl-${p.name}-${p.x}`,
      letter: letterFor(p.name, 'P'),
      name: p.name,
      x: p.x,
      z: p.z
    });
  }
  const out: ChainageLandmark[] = [];
  for (const f of raw) {
    const n = nearestChainageTo(chainage, f.x, f.z);
    if (n.dist > 700) continue;
    if (out.some((x) => Math.abs(x.chainage_m - n.chainage_m) < 180)) continue;
    out.push({ id: f.id, letter: f.letter, name: f.name, chainage_m: n.chainage_m });
  }
  out.sort((a, b) => a.chainage_m - b.chainage_m);
  return out;
}

export function landmarkNear(landmarks: ChainageLandmark[], chainage_m: number, within = 280): ChainageLandmark | null {
  let best: ChainageLandmark | null = null;
  let bestD = within;
  for (const l of landmarks) {
    const d = Math.abs(l.chainage_m - chainage_m);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  return best;
}

function elevAt(cells: DEMCell[], cols: number, rows: number, i: number): { e: number | null; inTank: boolean } {
  if (i < 0 || i >= cells.length) return { e: null, inTank: false };
  const c = cells[i];
  return { e: c?.isValid ? c.elevation : null, inTank: !!c?.inTank };
}

export function sampleBedAt(data: ChapoliData, x: number, z: number): { e: number | null; inTank: boolean } {
  const cols = data.dem.width;
  const rows = data.dem.height;
  const cells = data.cells;
  if (!cells?.length || cols < 2 || rows < 2) return { e: null, inTank: false };
  const c00 = cells[0];
  const c01 = cells[1];
  const c10 = cells[cols];
  const sx = c01.localX - c00.localX;
  const sz = c10.localZ - c00.localZ;
  if (!sx || !sz) return { e: null, inTank: false };
  const fc = (x - c00.localX) / sx;
  const fr = (z - c00.localZ) / sz;
  if (fc < 0 || fr < 0 || fc > cols - 1 || fr > rows - 1) return { e: null, inTank: false };
  const c = Math.min(cols - 2, Math.max(0, Math.floor(fc)));
  const r = Math.min(rows - 2, Math.max(0, Math.floor(fr)));
  const tc = fc - c;
  const tr = fr - r;
  const i = r * cols + c;
  const a = elevAt(cells, cols, rows, i);
  const b = elevAt(cells, cols, rows, i + 1);
  const d = elevAt(cells, cols, rows, i + cols);
  const f = elevAt(cells, cols, rows, i + cols + 1);
  const vals = [a, b, d, f].filter((v) => v.e != null) as { e: number; inTank: boolean }[];
  if (!vals.length) return { e: null, inTank: false };
  if (vals.length < 4 || a.e == null || b.e == null || d.e == null || f.e == null) {
    return { e: vals[0].e, inTank: vals.some((v) => v.inTank) };
  }
  const e =
    (a.e * (1 - tc) + b.e * tc) * (1 - tr) + (d.e * (1 - tc) + f.e * tc) * tr;
  const inTank = a.inTank || b.inTank || d.inTank || f.inTank;
  return { e, inTank };
}

/** Bed and Q along the 10 m pins. River Q is GloFAS/WRD; dam/outlet spikes sit on top. */
export function buildChainageStations(
  chainage: ChainagePayload,
  data: ChapoliData,
  outlets: ReleaseOutlet[] | undefined,
  totalQ: number,
  outletQ: Record<string, number>,
  riverQ = totalQ
): ChainageStation[] {
  const dam = data.dam_geometry;
  const mid: [number, number] | null = dam
    ? [
        (dam.northAbutmentLocal[0] + dam.southAbutmentLocal[0]) / 2,
        (dam.northAbutmentLocal[1] + dam.southAbutmentLocal[1]) / 2
      ]
    : null;
  const peaks: { x: number; z: number; q: number }[] = [];
  if (mid && totalQ > 0) peaks.push({ x: mid[0], z: mid[1], q: totalQ });
  for (const o of outlets ?? []) {
    const q = outletQ[o.id] ?? 0;
    if (q > 0) peaks.push({ x: o.x, z: o.z, q });
  }
  const sigma2 = 180 * 180;
  const base = Math.max(0, riverQ);
  return chainage.points.map((p) => {
    const s = sampleBedAt(data, p.x, p.z);
    let q = base;
    for (const pk of peaks) {
      const d2 = (p.x - pk.x) ** 2 + (p.z - pk.z) ** 2;
      q += pk.q * Math.exp(-d2 / (2 * sigma2));
    }
    return {
      chainage_m: p.chainage_m,
      x: p.x,
      z: p.z,
      bed_m: s.e,
      inTank: s.inTank,
      q_m3s: q
    };
  });
}

export function decorateReachStation(
  s: ChainageStation,
  waterLevel: number,
  frl_m: number,
  q24: number,
  q72: number,
  peak72: number
): ChainageStation {
  const live = s.stage_m != null && Number.isFinite(s.stage_m) && s.danger_m != null;
  if (live) {
    const stage = s.stage_m as number;
    const danger = s.danger_m as number;
    const depth = s.depth_m ?? 0;
    const bed = stage - depth;
    const margin = s.margin_m ?? danger - stage;
    const zone: ChainageStation['zone'] =
      s.zone ??
      (margin <= 0 ? 'DANGER' : margin <= 0.7 ? 'WARNING' : margin <= 1.7 ? 'WATCH' : 'SAFE');
    return {
      ...s,
      q24_m3s: q24,
      q72_m3s: q72,
      peak72_m3s: peak72,
      bed_m: bed,
      depth_m: depth,
      stage_m: stage,
      danger_m: danger,
      watch_m: danger - 1.7,
      warn_m: danger - 0.7,
      bank_m: danger + 0.8,
      margin_m: margin,
      zone
    };
  }
  const bed = s.bed_m;
  const inPool = s.inTank && bed != null && bed < waterLevel;
  const depth = bed == null ? 0 : Math.max(0, (inPool ? waterLevel : Math.min(waterLevel, bed + 2.4)) - bed);
  const width = inPool ? Math.max(80, 220 + depth * 55) : Math.max(12, 18 + depth * 8);
  const area = Math.max(1, width * Math.max(depth, 0.15));
  const q = s.q_m3s;
  const vel = q / area;
  const stage = bed == null ? waterLevel : bed + depth;
  const danger = inPool ? frl_m : (bed ?? waterLevel) + 6.5;
  const margin = danger - stage;
  const zone: ChainageStation['zone'] =
    margin <= 0 ? 'DANGER' : margin < 0.8 ? 'WARNING' : margin < 2 ? 'WATCH' : 'SAFE';
  return {
    ...s,
    q24_m3s: q24,
    q72_m3s: q72,
    peak72_m3s: peak72,
    width_m: width,
    velocity_ms: vel,
    depth_m: depth,
    stage_m: stage,
    danger_m: danger,
    watch_m: danger - 1.7,
    warn_m: danger - 0.7,
    bank_m: danger + 0.8,
    margin_m: margin,
    zone
  };
}

export type MarginKmBand = {
  km0: number;
  km1: number;
  last: boolean;
  count: number;
  weak: ChainageStation;
  zone: NonNullable<ChainageStation['zone']>;
  margin_m: number;
};

/** One card per 1 km, using the weakest (lowest margin) station in that kilometre. */
export function marginKmBands(stations: ChainageStation[]): MarginKmBand[] {
  if (!stations.length) return [];
  const maxM = stations[stations.length - 1].chainage_m;
  const lastKm = Math.floor(maxM / 1000);
  const bins = new Map<number, ChainageStation[]>();
  for (const s of stations) {
    const k = Math.min(lastKm, Math.floor(s.chainage_m / 1000));
    const list = bins.get(k) ?? [];
    list.push(s);
    bins.set(k, list);
  }
  return [...bins.keys()]
    .sort((a, b) => a - b)
    .map((k) => {
      const list = bins.get(k) ?? [];
      const weak = list.reduce((w, s) => ((s.margin_m ?? 99) < (w.margin_m ?? 99) ? s : w), list[0]);
      const last = k === lastKm;
      const km1 = last ? Math.round(maxM / 100) / 10 : k + 1;
      const margin = weak.margin_m ?? 0;
      const zone: MarginKmBand['zone'] =
        weak.zone ?? (margin <= 0 ? 'DANGER' : margin <= 0.7 ? 'WARNING' : margin <= 1.7 ? 'WATCH' : 'SAFE');
      return { km0: k, km1, last, count: list.length, weak, zone, margin_m: margin };
    });
}

export function kmStations(stations: ChainageStation[]): ChainageStation[] {
  if (!stations.length) return [];
  const out: ChainageStation[] = [];
  let next = 0;
  for (const s of stations) {
    if (s.chainage_m + 0.1 >= next) {
      out.push(s);
      next += 1000;
    }
  }
  const last = stations[stations.length - 1];
  if (out[out.length - 1]?.chainage_m !== last.chainage_m) out.push(last);
  return out;
}
