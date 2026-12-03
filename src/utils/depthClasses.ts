import { ChapoliData } from '../types/reservoir';

/**
 * Stepped depth classes in the style of a classic lake depth chart (Tiefenkarte):
 * white shallows through cyan to navy, with the deepest classes in lighter blues.
 * 15-20 and >20 m extend the usual >15 m class for deep dammed valleys.
 */
export interface DepthClass {
  min: number;
  max: number;
  label: string;
  color: string;
}

export const DEPTH_CLASSES: DepthClass[] = [
  // Soft cyan shallows (not pure white) so the shoreline does not read as a stroke outline
  { min: 0, max: 0.5, label: '0–0.5 m', color: '#d8f6f8' },
  { min: 0.5, max: 1, label: '0.5–1 m', color: '#c8f4f6' },
  { min: 1, max: 1.5, label: '1–1.5 m', color: '#9debf0' },
  { min: 1.5, max: 2, label: '1.5–2 m', color: '#6fe0ec' },
  { min: 2, max: 2.5, label: '2–2.5 m', color: '#3fd4e8' },
  { min: 2.5, max: 3, label: '2.5–3 m', color: '#22b9e6' },
  { min: 3, max: 3.5, label: '3–3.5 m', color: '#1d9be0' },
  { min: 3.5, max: 4, label: '3.5–4 m', color: '#1a7fd8' },
  { min: 4, max: 5, label: '4–5 m', color: '#1763cc' },
  { min: 5, max: 6, label: '5–6 m', color: '#1446b4' },
  { min: 6, max: 7, label: '6–7 m', color: '#102c8c' },
  { min: 7, max: 8, label: '7–8 m', color: '#0a1656' },
  { min: 8, max: 9, label: '8–9 m', color: '#1a32a6' },
  { min: 9, max: 11, label: '9–11 m', color: '#2149c4' },
  { min: 11, max: 15, label: '11–15 m', color: '#3262d6' },
  { min: 15, max: 20, label: '15–20 m', color: '#4b7fe2' },
  { min: 20, max: Infinity, label: '> 20 m', color: '#6f9cec' }
];

/** Dry part of the reservoir footprint (drawdown zone) */
export const DRY_FOOTPRINT_COLOR = '#9c9a33';

export function depthClassIndex(depth: number): number {
  for (let i = 0; i < DEPTH_CLASSES.length; i++) {
    if (depth < DEPTH_CLASSES[i].max) return i;
  }
  return DEPTH_CLASSES.length - 1;
}

const hexRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const CLASS_RGB = DEPTH_CLASSES.map((c) => hexRgb(c.color));
const DRY_RGB = hexRgb(DRY_FOOTPRINT_COLOR);

/** Bilinear access to the bed / terrain grid (m MSL) and the reservoir footprint. */
export interface GridSampler {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  step: number;
  elevation(x: number, z: number): number | null;
  inTank(x: number, z: number): boolean;
}

export function makeGridSampler(data: ChapoliData): GridSampler {
  const w = data.dem.width;
  const h = data.dem.height;
  const x0 = data.cells[0].localX;
  const z0 = data.cells[0].localZ;
  const dx = data.cells[1].localX - x0 || data.dem.dx;
  const dz = data.cells[w].localZ - z0 || data.dem.dy;
  const elev = new Float32Array(w * h);
  const tank = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const c = data.cells[i];
    elev[i] = c.elevation ?? NaN;
    tank[i] = c.inTank ? 1 : 0;
  }
  return {
    minX: Math.min(x0, x0 + dx * (w - 1)),
    maxX: Math.max(x0, x0 + dx * (w - 1)),
    minZ: Math.min(z0, z0 + dz * (h - 1)),
    maxZ: Math.max(z0, z0 + dz * (h - 1)),
    step: Math.abs(dx),
    elevation(x, z) {
      const cf = (x - x0) / dx;
      const rf = (z - z0) / dz;
      const c = Math.floor(cf);
      const r = Math.floor(rf);
      if (c < 0 || r < 0 || c >= w - 1 || r >= h - 1) return null;
      const fx = cf - c;
      const fz = rf - r;
      const i = r * w + c;
      const v = (elev[i] * (1 - fx) + elev[i + 1] * fx) * (1 - fz) + (elev[i + w] * (1 - fx) + elev[i + w + 1] * fx) * fz;
      return Number.isNaN(v) ? null : v;
    },
    inTank(x, z) {
      const c = Math.round((x - x0) / dx);
      const r = Math.round((z - z0) / dz);
      if (c < 0 || r < 0 || c >= w || r >= h) return false;
      return tank[r * w + c] === 1;
    }
  };
}

export interface Extent {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Per-pixel depth, class (-1 land, -2 dry footprint) and elevation over an extent; row 0 is minZ (north). */
export interface DepthRaster extends Extent {
  width: number;
  height: number;
  depth: Float32Array;
  cls: Int16Array;
  elev: Float32Array;
}

export function buildDepthRaster(sampler: GridSampler, level: number, extent: Extent, width: number, height: number): DepthRaster {
  const n = width * height;
  const depth = new Float32Array(n).fill(NaN);
  const cls = new Int16Array(n).fill(-1);
  const elev = new Float32Array(n).fill(NaN);
  const sx = (extent.maxX - extent.minX) / width;
  const sz = (extent.maxZ - extent.minZ) / height;
  for (let j = 0; j < height; j++) {
    const z = extent.minZ + (j + 0.5) * sz;
    for (let i = 0; i < width; i++) {
      const x = extent.minX + (i + 0.5) * sx;
      const e = sampler.elevation(x, z);
      const k = j * width + i;
      if (e === null) continue;
      elev[k] = e;
      if (!sampler.inTank(x, z)) continue;
      const d = level - e;
      if (d > 0) {
        depth[k] = d;
        cls[k] = depthClassIndex(d);
      } else {
        cls[k] = -2;
      }
    }
  }
  return { ...extent, width, height, depth, cls, elev };
}

export interface PaintOptions {
  /** Paint land outside the footprint with a light hillshade (2D chart) instead of leaving it transparent */
  land?: boolean;
  /** Darken pixels where the class changes, giving the thin band edges of a depth chart */
  edges?: boolean;
  /** Blend within each class so 3D drapes do not show hard polygon borders */
  softBlend?: boolean;
}

function softClassRgb(depth: number): [number, number, number] {
  const i = depthClassIndex(depth);
  const cls = DEPTH_CLASSES[i];
  const span = Number.isFinite(cls.max) ? Math.max(1e-6, cls.max - cls.min) : Math.max(1e-6, depth - cls.min + 1);
  const t = Math.max(0, Math.min(1, (depth - cls.min) / span));
  const a = CLASS_RGB[i];
  const b = CLASS_RGB[Math.min(CLASS_RGB.length - 1, i + 1)];
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ];
}

export function paintDepthRaster(r: DepthRaster, opts: PaintOptions = {}): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = r.width;
  canvas.height = r.height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(r.width, r.height);
  const px = img.data;
  const pixM = (r.maxX - r.minX) / r.width;
  for (let j = 0; j < r.height; j++) {
    for (let i = 0; i < r.width; i++) {
      const k = j * r.width + i;
      const c = r.cls[k];
      let rgb: [number, number, number] | null = null;
      if (c >= 0) {
        rgb = opts.softBlend && Number.isFinite(r.depth[k]) ? softClassRgb(r.depth[k]) : CLASS_RGB[c];
      } else if (c === -2) rgb = DRY_RGB;
      else if (opts.land && !Number.isNaN(r.elev[k])) {
        // light paper colour with a soft NW hillshade so the valley sides read
        const e = r.elev[k];
        const ew = i > 0 ? r.elev[k - 1] : e;
        const en = j > 0 ? r.elev[k - r.width] : e;
        const shade = Math.max(-1, Math.min(1, ((e - ew) + (e - en)) / (pixM * 0.6)));
        const v = 236 + shade * 14;
        rgb = [v, v - 1, v - 8];
      }
      if (!rgb) continue;
      let [cr, cg, cb] = rgb;
      if (opts.edges && c >= 0) {
        const right = i + 1 < r.width ? r.cls[k + 1] : c;
        const down = j + 1 < r.height ? r.cls[k + r.width] : c;
        if (right !== c || down !== c) {
          cr *= 0.55; cg *= 0.55; cb *= 0.6;
        }
      }
      const o = k * 4;
      px[o] = cr; px[o + 1] = cg; px[o + 2] = cb; px[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Water statistics at a level, summed over the footprint grid exactly as the storage engine does. */
export function waterStats(data: ChapoliData, level: number) {
  const w = data.dem.width;
  const h = data.dem.height;
  const cellArea = Math.abs(data.dem.dx * data.dem.dy);
  let area = 0;
  let volume = 0;
  let minBed = Infinity;
  let boundaryEdges = 0;
  const wet = (r: number, c: number) => {
    if (r < 0 || c < 0 || r >= h || c >= w) return false;
    const cell = data.cells[r * w + c];
    return !!cell.inTank && cell.elevation !== null && cell.elevation < level;
  };
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      if (!wet(r, c)) continue;
      const e = data.cells[r * w + c].elevation as number;
      area += cellArea;
      volume += (level - e) * cellArea;
      minBed = Math.min(minBed, e);
      boundaryEdges += (wet(r - 1, c) ? 0 : 1) + (wet(r + 1, c) ? 0 : 1) + (wet(r, c - 1) ? 0 : 1) + (wet(r, c + 1) ? 0 : 1);
    }
  }
  // grid-staircase boundary length, corrected by pi/4 for a smooth shoreline
  const perimeter = boundaryEdges * Math.abs(data.dem.dx) * (Math.PI / 4);
  return { areaM2: area, volumeM3: volume, maxDepth: Number.isFinite(minBed) ? level - minBed : 0, deepestBed: minBed, perimeterM: perimeter };
}
