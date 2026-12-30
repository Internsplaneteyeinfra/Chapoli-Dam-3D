/**
 * Where a river flow spreads, estimated from the terrain. At stations along the river,
 * Manning's equation on the ground's cross-section gives the water level that carries the flow;
 * ground below that level, and joined to the river, is wet. Steady flow on a 30 m terrain model
 * with a modelled channel: a screening estimate, not a flood map.
 */

export interface Station { x: number; z: number; bed: number }

export interface Impact {
  /** Flow this was worked out for (m³/s) */
  q: number;
  /** Ground under water beyond the river channel (hectares) */
  hectares: number;
  houses: number;
  /** Houses with more than a metre of water */
  deepHouses: number;
  roadKm: number;
  /** Average depth on the land under water (m) */
  meanDepth: number;
  places: string[];
}

export interface Flood {
  impact: Impact;
  /** Wet cells beyond the channel: centre, water level and depth */
  cells: { x: number; z: number; level: number; depth: number }[];
  wetHouses: [number, number, number][];
}

export interface FloodSetup {
  /** Ground height with the channels cut (m, same datum as the station beds) */
  height: (x: number, z: number) => number;
  /** False above the dam and off the model */
  allowed: (x: number, z: number) => boolean;
  stations: Station[];
  bounds: { x0: number; x1: number; z0: number; z1: number };
  houses: [number, number][];
  roads: [number, number][][];
  places: { name: string; x: number; z: number }[];
  /** Half width of the channel cut (m) */
  channel: number;
}

const CELL = 8;
const N = 0.05;
const DEPTH_STEP = 0.25;
const DEPTHS = 64;
const SPREAD = 700;

export function buildFlood({ height, allowed, stations, bounds, houses, roads, places, channel }: FloodSetup) {
  const cols = Math.ceil((bounds.x1 - bounds.x0) / CELL);
  const rows = Math.ceil((bounds.z1 - bounds.z0) / CELL);
  const ground = new Float32Array(cols * rows);
  const nearest = new Int32Array(cols * rows).fill(-1);
  const distance = new Float32Array(cols * rows).fill(Infinity);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const x = bounds.x0 + (c + 0.5) * CELL;
      const z = bounds.z0 + (r + 0.5) * CELL;
      if (!allowed(x, z)) continue;
      ground[i] = height(x, z);
      stations.forEach((s, k) => {
        const d = Math.hypot(s.x - x, s.z - z);
        if (d < distance[i] && d < SPREAD) { distance[i] = d; nearest[i] = k; }
      });
    }
  }

  const span = stations.reduce((v, s, i) => (i ? v + Math.hypot(s.x - stations[i - 1].x, s.z - stations[i - 1].z) : 0), 0);
  const fall = stations.length > 1 ? stations[0].bed - stations[stations.length - 1].bed : 0;
  const slope = Math.min(0.01, Math.max(0.001, fall / Math.max(1, span)));

  /** Flow carried at each depth, for every station's cross-section */
  const ratings = stations.map((s, k) => {
    const [a, b] = [stations[Math.max(0, k - 2)], stations[Math.min(stations.length - 1, k + 2)]];
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const [nx, nz] = [-(b.z - a.z) / length, (b.x - a.x) / length];
    const side = (sign: number) => Array.from({ length: SPREAD / 5 }, (_, i) => {
      const [x, z] = [s.x + nx * sign * (i + 1) * 5, s.z + nz * sign * (i + 1) * 5];
      return allowed(x, z) ? height(x, z) : Infinity;
    });
    const sides = [side(-1), side(1)];
    let best = 0;
    return Array.from({ length: DEPTHS }, (_, d) => {
      const level = s.bed + (d + 1) * DEPTH_STEP;
      let area = 0;
      let wet = 0;
      for (const profile of sides) {
        for (const g of profile) {
          if (g >= level) break;
          area += (level - Math.max(g, s.bed)) * 5;
          wet += 5;
        }
      }
      const q = wet ? (area * (area / wet) ** (2 / 3) * Math.sqrt(slope)) / N : 0;
      best = Math.max(best, q);
      return best;
    });
  });

  const levelsFor = (q: number) => {
    const raw = stations.map((s, k) => {
      const table = ratings[k];
      const d = table.findIndex(v => v >= q);
      if (d < 0) return s.bed + DEPTHS * DEPTH_STEP;
      const below = d ? table[d - 1] : 0;
      return s.bed + (d + (q - below) / (table[d] - below || 1)) * DEPTH_STEP;
    });
    // Evened out along the river, so one narrow section does not stand up as a step
    return raw.map((_, k) => {
      const near = raw.slice(Math.max(0, k - 3), k + 4);
      return near.reduce((a, b) => a + b, 0) / near.length;
    });
  };

  const cellAt = (x: number, z: number) => {
    const c = Math.floor((x - bounds.x0) / CELL);
    const r = Math.floor((z - bounds.z0) / CELL);
    return c >= 0 && r >= 0 && c < cols && r < rows ? r * cols + c : -1;
  };

  return (q: number): Flood => {
    const levels = levelsFor(q);
    const depth = new Float32Array(cols * rows);
    const queue: number[] = [];
    const under = (i: number) => (nearest[i] >= 0 ? levels[nearest[i]] - ground[i] : 0);
    for (let i = 0; i < depth.length; i++) {
      if (distance[i] < channel && under(i) > 0) { depth[i] = under(i); queue.push(i); }
    }
    // Spread only through wet neighbours: low ground cut off from the river stays dry
    while (queue.length) {
      const i = queue.pop()!;
      const c = i % cols;
      for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, i - cols, i + cols]) {
        if (j < 0 || j >= depth.length || depth[j] > 0) continue;
        const d = under(j);
        if (d > 0.05) { depth[j] = d; queue.push(j); }
      }
    }
    const cells: Flood['cells'] = [];
    let sum = 0;
    for (let i = 0; i < depth.length; i++) {
      if (depth[i] <= 0 || distance[i] <= channel) continue;
      cells.push({
        x: bounds.x0 + ((i % cols) + 0.5) * CELL, z: bounds.z0 + (Math.floor(i / cols) + 0.5) * CELL,
        level: ground[i] + depth[i], depth: depth[i]
      });
      sum += depth[i];
    }
    const depthAt = (x: number, z: number) => {
      const i = cellAt(x, z);
      return i < 0 ? 0 : depth[i];
    };
    const wetHouses: Flood['wetHouses'] = [];
    let deepHouses = 0;
    for (const [x, z] of houses) {
      const d = depthAt(x, z);
      if (d <= 0.1) continue;
      wetHouses.push([x, z, ground[cellAt(x, z)] + d]);
      if (d > 1) deepHouses++;
    }
    let road = 0;
    for (const path of roads) {
      path.slice(1).forEach(([bx, bz], i) => {
        const [ax, az] = path[i];
        const length = Math.hypot(bx - ax, bz - az);
        const steps = Math.max(1, Math.ceil(length / CELL));
        for (let k = 0; k < steps; k++) {
          const t = (k + 0.5) / steps;
          const [x, z] = [ax + (bx - ax) * t, az + (bz - az) * t];
          const at = cellAt(x, z);
          // Where a road crosses the channel it is on a bridge
          if (at >= 0 && distance[at] > channel && depth[at] > 0.15) road += length / steps;
        }
      });
    }
    const named = places.filter(p => wetHouses.some(([x, z]) => Math.hypot(x - p.x, z - p.z) < 500));
    return {
      impact: {
        q, hectares: (cells.length * CELL * CELL) / 10000, houses: wetHouses.length, deepHouses,
        roadKm: road / 1000, meanDepth: cells.length ? sum / cells.length : 0, places: [...new Set(named.map(p => p.name))]
      },
      cells,
      wetHouses
    };
  };
}
