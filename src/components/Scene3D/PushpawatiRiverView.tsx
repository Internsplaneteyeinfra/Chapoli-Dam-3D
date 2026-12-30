import React, { useCallback, useMemo, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Waves } from 'lucide-react';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import damConfig from '@dam-config';
import { HIDE_NAME, SimulatorDamAnchor, dressDamMesh } from './SimulatorDamAnchor';
import { RainCard, LiveRain, Peaks } from './RainCard';
import { buildFlood, Flood, Impact } from '../../simulator/floodModel';
import { DURATIONS, RainStep, rainRun } from '../../simulator/rainRun';
import { NUM_GATES, elevationFor, gateDischarge } from '../../simulator/pimpalgaonGates';
import { createSpillFoam } from './damWater';
import { loadBasin, type Basin } from './basinDtm';
import { createLakeMaterial } from './lakeWater';
import { POOL, SPILLWAY, TOWER, WEIR, createDamWorks, depthInside, inside, paintSpillway } from './damWorks';
import { Bulletin, DamGatesPanel, watchBulletin } from './DamGatesPanel';
import { KmlRadar, type RadarView } from './KmlRadar';
import { fetchBasinClimate } from '../../utils/basinLive';
import { addDays, dayIST, loadDischarge } from '../../utils/nadiDischarge';

/** Data written by scripts/build_pushpawati.py */
interface Box { west: number; south: number; east: number; north: number }
type Path = [number, number][];
interface RiverData {
  box: Box;
  dtm: Box & { width: number; height: number; heights: number[] };
  buildings: [number, number][][];
  trees: [number, number, number][];
  farTrees: [number, number, number][];
  water: Box & { png: string };
  roads: [kind: string, path: Path, name: string][];
  river: Path[];
  canals: Path[];
  streams: Path[];
  dams: Path[];
  places: [string, number, number][];
  /** Streams traced from the satellite picture, in the direction they drain */
  nalahs: { water: boolean; path: Path }[];
  /** Towns beyond the modelled ground */
  neighbours: [string, number, number][];
  /** Coarse ground around the model, map colours only. Heights sit on the grid points, edges included */
  outer: Box & { width: number; height: number; heights: number[]; water: Box & { png: string } };
}

const IMAGERY = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile';
const SKY = 0xbfe0f4;
/** Crest of Pimpalgaon Joge Dam (m above sea level), as in the dam model */
const CREST_M = 692.27;
/** The gated section: the dam model's own structure (/models/dam.glb), at the dam view's scale */
const GATE = {
  acrossScale: 160 / 120, alongScale: 1.25,
  /** Half widths (m): the opening left in the embankment, and the ground cleared for the structure */
  gap: 50, cleared: 60,
  /** How far it reaches downstream of the dam line (m) */
  reach: 84,
  /** Model heights (m): top of the road bridge on the piers, and the floor of the apron */
  deck: 102.9, apron: 75.4,
  /** Half width of the model across the dam (m), abutments included */
  wing: 44.4
};
/** Height of the dam's road above its crest (m) */
const ROAD_LIFT = 0.3;
/** Ground colours of the dam model, picked for each pixel from what the satellite sees there */
const PALETTE = {
  forest: [78, 112, 62], crop: [122, 152, 80], field: [148, 164, 100],
  pale: [178, 176, 122], soil: [190, 170, 124]
};
/** Width on the ground (m), drawn a little generous so every road can be followed */
const ROAD_WIDTH: Record<string, number> = {
  trunk: 13, primary: 12, secondary: 11, tertiary: 9, residential: 6, unclassified: 6, service: 5, track: 3.5
};

/** Web Mercator pixel of a point at a zoom level */
const mercator = (lon: number, lat: number, zoom: number): [number, number] => {
  const size = 256 * 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
};

/** Stitch the satellite tiles that cover a box into one canvas, cut exactly to the box. */
async function satellite(box: Box, zoom: number): Promise<HTMLCanvasElement> {
  const [x0, y0] = mercator(box.west, box.north, zoom);
  const [x1, y1] = mercator(box.east, box.south, zoom);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(x1 - x0);
  canvas.height = Math.round(y1 - y0);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const jobs: Promise<boolean>[] = [];
  for (let tx = Math.floor(x0 / 256); tx <= Math.floor(x1 / 256); tx++) {
    for (let ty = Math.floor(y0 / 256); ty <= Math.floor(y1 / 256); ty++) {
      jobs.push(new Promise(resolve => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { ctx.drawImage(img, tx * 256 - x0, ty * 256 - y0); resolve(true); };
        img.onerror = () => resolve(false);
        img.src = `${IMAGERY}/${zoom}/${ty}/${tx}`;
      }));
    }
  }
  const loaded = await Promise.all(jobs);
  if (!loaded.some(Boolean)) throw new Error('The satellite picture could not be loaded. Check the internet connection.');
  return canvas;
}

const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('The water map could not be read.'));
  img.src = src;
});

/** Flat model colours that still keep the edges of every plot. */
function stylise(photo: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = photo.width;
  out.height = photo.height;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(photo, 0, 0);
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const d = image.data;
  for (let i = 0; i < d.length; i += 4) {
    const light = (d[i] + d[i + 1] + d[i + 2]) / 3;
    const green = d[i + 1] - d[i];
    const tone = green > 6
      ? (light < 62 ? PALETTE.forest : PALETTE.crop)
      : green > -8 ? PALETTE.field : light > 120 ? PALETTE.soil : PALETTE.pale;
    // A little of the original light keeps furrows and field borders visible
    const shade = 0.82 + Math.min(light, 190) / 520;
    d[i] = tone[0] * shade;
    d[i + 1] = tone[1] * shade;
    d[i + 2] = tone[2] * shade;
    d[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** Longitude of the dam line at a latitude: the reservoir lies west of it */
function damLineOf(dams: Path[]) {
  const points = dams.flat().sort((a, b) => a[1] - b[1]);
  return (lat: number) => {
    const next = points.findIndex(p => p[1] >= lat);
    if (next <= 0) return (next < 0 ? points[points.length - 1] : points[0])?.[0] ?? -180;
    const [[lonA, latA], [lonB, latB]] = [points[next - 1], points[next]];
    return latB === latA ? lonB : lonA + ((lonB - lonA) * (lat - latA)) / (latB - latA);
  };
}

/** Draw water, roads and waterways onto a ground picture, placed by their coordinates. */
function paintMap(
  canvas: HTMLCanvasElement, area: Box, data: RiverData, mask: HTMLImageElement, waterBox: Box = data.water
): HTMLCanvasElement {
  const ctx = canvas.getContext('2d')!;
  const [left, top] = mercator(area.west, area.north, 10);
  const [right, bottom] = mercator(area.east, area.south, 10);
  const at = (lon: number, lat: number): [number, number] => {
    const [x, y] = mercator(lon, lat, 10);
    return [((x - left) / (right - left)) * canvas.width, ((y - top) / (bottom - top)) * canvas.height];
  };
  const metre = canvas.width / ((area.east - area.west) * 111320 * Math.cos((area.north * Math.PI) / 180));

  // Water: stretching the 10 m mask blends its cells; cutting at half gives a smooth shore
  const water = document.createElement('canvas');
  water.width = canvas.width;
  water.height = canvas.height;
  const wctx = water.getContext('2d', { willReadFrequently: true })!;
  const [x0, y0] = at(waterBox.west, waterBox.north);
  const [x1, y1] = at(waterBox.east, waterBox.south);
  wctx.drawImage(mask, x0, y0, x1 - x0, y1 - y0);
  const image = wctx.getImageData(0, 0, water.width, water.height);
  const d = image.data;
  // Under the reservoir the picture shows its bed: the water over it is a surface of its own
  const damLon = damLineOf(data.dams);
  for (let i = 0; i < d.length; i += 4) {
    const wet = d[i] > 120;
    const column = (i / 4) % water.width;
    const row = Math.floor(i / 4 / water.width);
    const lake = wet && area.west + (column / water.width) * (area.east - area.west)
      < damLon(area.north - (row / water.height) * (area.north - area.south));
    d[i] = lake ? 146 : 47; d[i + 1] = lake ? 130 : 118; d[i + 2] = lake ? 98 : 188; d[i + 3] = wet ? 255 : 0;
  }
  wctx.putImageData(image, 0, 0);
  ctx.drawImage(water, 0, 0);

  const stroke = (path: Path, colour: string, width: number) => {
    ctx.strokeStyle = colour;
    ctx.lineWidth = Math.max(1.2, width * metre);
    ctx.beginPath();
    path.forEach(([lon, lat], i) => ctx[i ? 'lineTo' : 'moveTo'](...at(lon, lat)));
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  /** The stretches of a road or stream that are not under the reservoir */
  const onLand = (path: Path) => {
    const runs: Path[] = [[]];
    path.slice(1).forEach((b, i) => {
      const a = path[i];
      const [x, y] = at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2).map(Math.floor);
      const wet = x >= 0 && y >= 0 && x < canvas.width && y < canvas.height && d[(y * canvas.width + x) * 4 + 3] > 0;
      const run = runs[runs.length - 1];
      if (wet) { if (run.length) runs.push([]); }
      else run.push(...(run.length ? [b] : [a, b]));
    });
    return runs.filter(run => run.length > 1);
  };
  data.streams.flatMap(onLand).forEach(path => stroke(path, '#4a90c2', 5));
  // In the detailed area all water is 3D, so only banks and beds are painted there
  const detailed = area === data.box;
  if (detailed) {
    for (const { water, path } of data.nalahs) {
      for (const run of onLand(path)) {
        stroke(run, water ? '#66804a' : '#a89566', 2 * NALAH.bank);
        stroke(run, water ? '#8c8463' : '#d2b98a', 2 * NALAH.water + 1);
      }
    }
  }
  data.canals.flatMap(onLand).forEach(path => {
    stroke(path, detailed ? '#8f9a62' : '#c9c3b6', 2 * CANAL.bank);
    if (!detailed) stroke(path, '#3d86c6', 2 * CANAL.water);
  });
  data.river.flatMap(onLand).forEach(path => {
    if (detailed) { stroke(path, '#a39468', 2 * RIVER.bank); stroke(path, '#8d8a70', 2 * RIVER.water); }
    else { stroke(path, '#b8a877', 30); stroke(path, '#8d8a70', 20); }
  });
  // Last, so bare rock covers the plain river bed where the spillway channel runs
  paintSpillway(ctx, at, metre);
  return canvas;
}

/** A name plate that keeps the same size on screen at every zoom. */
function plate(text: string, colour: string, size: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = '600 44px Inter, system-ui, sans-serif';
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 44;
  canvas.height = 80;
  ctx.fillStyle = 'rgba(15, 32, 48, 0.78)';
  ctx.roundRect(0, 0, canvas.width, canvas.height, 16);
  ctx.fill();
  ctx.fillStyle = colour;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, 43);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, sizeAttenuation: false, fog: false }));
  sprite.scale.set((size * canvas.width) / canvas.height, size, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/*
 * Channels. The 30 m terrain cannot resolve them, so their shapes are modelled, not surveyed.
 * water = half width of the water, bank = half width of the cut, sink = water below the channel's level
 */
interface Channel { water: number; bank: number; depth: number; sink: number }
const RIVER: Channel = { water: 9, bank: 23, depth: 3, sink: 0 };
const CANAL: Channel = { water: 6, bank: 11, depth: 2.8, sink: -0.2 };
const NALAH: Channel = { water: 3, bank: 10, depth: 1.8, sink: 0.8 };

/** Below this (m³/s) the river counts as not flowing */
const FLOWING_Q = 0.01;
const REFRESH_MS = 5 * 60 * 1000;

/** How the live discharge sits in the modelled river bed */
interface Water { depth: number; half: number; speed: number }

/**
 * Manning's equation for the modelled (parabolic) bed: n 0.035 and slope 0.0009, as NadiTwin assumes.
 * Solved for the water depth that carries q.
 */
function waterFor(q: number): Water {
  const at = (depth: number) => {
    const half = RIVER.water * Math.sqrt(depth / RIVER.depth);
    const area = (4 / 3) * half * depth;
    return { half, area, q: (area * ((2 / 3) * depth) ** (2 / 3) * Math.sqrt(0.0009)) / 0.035 };
  };
  let [low, high] = [0, RIVER.depth];
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (at(mid).q < q) low = mid;
    else high = mid;
  }
  const full = at(RIVER.depth);
  if (q > full.q) {
    // More than the bed holds: it rises and spreads over the banks (shape of the spread is illustrative)
    const depth = Math.min(5, RIVER.depth * (q / full.q) ** 0.4);
    const half = Math.min(45, RIVER.water * (depth / RIVER.depth) ** 3);
    return { depth, half, speed: Math.min(4, q / ((4 / 3) * half * depth)) };
  }
  const { half, area } = at(high);
  return { depth: high, half, speed: q / area };
}

/** What the live feeds say now. A null value means that feed could not be read. */
interface Live { q: number | null; rain: LiveRain | null; checked: number }

async function readLive({ west, east, south, north }: Box): Promise<Live> {
  const lat = (south + north) / 2;
  const lon = (west + east) / 2;
  const today = dayIST(Date.now());
  const [discharge, climate] = await Promise.all([
    loadDischarge([lat], [lon], addDays(today, -2), addDays(today, 1)),
    fetchBasinClimate(lat, lon)
  ]);
  const q = discharge?.atTime(0, Date.now()) ?? NaN;
  return { q: Number.isFinite(q) ? q : null, rain: climate.ok ? { now: climate.rainNowMmH, past24: climate.rainPast24Mm, next24: climate.rainNext24Mm } : null, checked: Date.now() };
}

/** A point on a channel every few metres: position, water level and distance downstream */
interface Reach {
  x: number; z: number; level: number; along: number; taper: number; kind: Channel; dry: boolean;
  /** Canal only: its direction here, and which banks carry an earth track (1 and 2) */
  tx?: number; tz?: number; track?: number;
}

/** Ground height at distance d from the channel point r, where the ground itself is at g */
function cutGround(g: number, r: Reach, d: number): number {
  const { water, bank, depth } = r.kind;
  if (d >= bank) return g;
  // The canal has a flat floor, wide enough to stay under its lining
  const flat = r.kind === CANAL ? water : 0;
  let h: number;
  if (d <= flat) h = r.level - depth;
  else if (r.kind !== CANAL && d <= water) h = r.level - depth * (1 - (r.kind === RIVER ? 1 : 0.5) * (d / water) ** 2);
  else {
    const from = r.kind === CANAL ? r.level - depth : r.kind === RIVER ? r.level : r.level - depth * 0.5;
    h = from + (Math.max(g, r.level + 0.5) - from) * THREE.MathUtils.smoothstep(d, water, bank);
  }
  return Math.min(g, g + (h - g) * r.taper);
}

/** Closest only-falling series to the given heights (pool adjacent violators). */
function fallingFit(values: number[]): number[] {
  const blocks: { sum: number; n: number }[] = [];
  for (const v of values) {
    blocks.push({ sum: v, n: 1 });
    while (blocks.length > 1) {
      const [a, b] = blocks.slice(-2);
      if (a.sum / a.n >= b.sum / b.n) break;
      blocks.splice(-2, 2, { sum: a.sum + b.sum, n: a.n + b.n });
    }
  }
  return blocks.flatMap(b => Array<number>(b.n).fill(b.sum / b.n));
}

/**
 * Join mapped pieces end to start. OpenStreetMap draws waterways in the direction of flow,
 * so no piece is ever turned round: the joined line still runs downstream.
 */
function joinLines(lines: Path[]): Path[] {
  const meets = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.00003;
  const rest = lines.map(l => [...l]);
  const joined: Path[] = [];
  while (rest.length) {
    let line = rest.shift()!;
    for (let i = 0; i < rest.length; i++) {
      const other = rest[i];
      if (meets(line[line.length - 1], other[0])) line = line.concat(other.slice(1));
      else if (meets(other[other.length - 1], line[0])) line = other.concat(line.slice(1));
      else continue;
      rest.splice(i, 1);
      i = -1;
    }
    joined.push(line);
  }
  return joined;
}

/**
 * The mapped river line can sit a bank's width off the real water. Move it, inside the box,
 * onto the dark smooth strip the satellite picture shows, choosing one continuous path.
 */
function snapRiver(data: RiverData, photo: HTMLCanvasElement): Path[] {
  const { box } = data;
  const pixels = photo.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, photo.width, photo.height).data;
  const mx = 111320 * Math.cos((box.south * Math.PI) / 180);
  const mz = 110574;
  const [left, top] = mercator(box.west, box.north, 10);
  const [right, bottom] = mercator(box.east, box.south, 10);
  const damEdge = Math.max(...data.dams.flat().map(p => p[0]));
  const inside = ([lon, lat]: [number, number]) =>
    lon > damEdge && lon < box.east && lat > box.south && lat < box.north;
  /** Low for water: dark, and even (tree crowns are speckled) */
  const cost = (lon: number, lat: number) => {
    const [x, y] = mercator(lon, lat, 10);
    const cx = Math.round(((x - left) / (right - left)) * photo.width);
    const cy = Math.round(((y - top) / (bottom - top)) * photo.height);
    let sum = 0;
    let squares = 0;
    let n = 0;
    for (let dy = -4; dy <= 4; dy += 2) {
      for (let dx = -4; dx <= 4; dx += 2) {
        const i = ((cy + dy) * photo.width + cx + dx) * 4;
        if (pixels[i] === undefined) continue;
        const light = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
        sum += light;
        squares += light * light;
        n++;
      }
    }
    if (!n) return 255;
    return sum / n + 1.5 * Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2));
  };
  const offsets = Array.from({ length: 41 }, (_, i) => (i - 20) * 2); // metres either side

  const fit = (run: Path): Path => {
    if (run.length < 6) return run;
    const sides = run.map((p, i) => {
      const [a, b] = [run[Math.max(0, i - 3)], run[Math.min(run.length - 1, i + 3)]];
      const dx = (b[0] - a[0]) * mx;
      const dy = (b[1] - a[1]) * mz;
      const length = Math.hypot(dx, dy) || 1;
      return offsets.map((o): [number, number] => [p[0] - ((dy / length) * o) / mx, p[1] + ((dx / length) * o) / mz]);
    });
    // Cheapest path through all cross-sections, penalising sudden sideways jumps
    let total = sides[0].map((q, k) => cost(q[0], q[1]) + 0.012 * offsets[k] ** 2);
    const back: number[][] = [];
    for (let i = 1; i < sides.length; i++) {
      const from: number[] = [];
      total = sides[i].map((q, k) => {
        let best = Infinity;
        for (let j = Math.max(0, k - 4); j <= Math.min(offsets.length - 1, k + 4); j++) {
          const value = total[j] + 0.6 * (offsets[k] - offsets[j]) ** 2;
          if (value < best) { best = value; from[k] = j; }
        }
        return best + cost(q[0], q[1]) + 0.012 * offsets[k] ** 2;
      });
      back.push(from);
    }
    let k = total.indexOf(Math.min(...total));
    const out: Path = [];
    for (let i = sides.length - 1; i >= 0; i--) {
      out[i] = sides[i][k];
      if (i) k = back[i - 1][k];
    }
    // Even out the 2 m steps
    return out.map((p, i) => {
      const near = out.slice(Math.max(0, i - 2), i + 3);
      const lon = near.reduce((v, q) => v + q[0], 0) / near.length;
      const lat = near.reduce((v, q) => v + q[1], 0) / near.length;
      // Ease in and out so the fitted stretch joins the mapped line without a kink
      const w = Math.min(1, i / 25, (out.length - 1 - i) / 12);
      return [run[i][0] + (lon - run[i][0]) * w, run[i][1] + (lat - run[i][1]) * w];
    });
  };

  return data.river.map(line => {
    const dense: Path = [line[0]];
    line.slice(1).forEach((b, i) => {
      const a = line[i];
      const steps = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * mx, (b[1] - a[1]) * mz) / 8));
      for (let k = 1; k <= steps; k++) dense.push([a[0] + (b[0] - a[0]) * (k / steps), a[1] + (b[1] - a[1]) * (k / steps)]);
    });
    const out: Path = [];
    let run: Path = [];
    for (const p of dense) {
      if (inside(p)) run.push(p);
      else { out.push(...fit(run), p); run = []; }
    }
    out.push(...fit(run));
    return out;
  });
}

/** Ripples and foam streaks that repeat along the river, scrolled to show the current. */
function flowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2b78b8';
  ctx.fillRect(0, 0, 128, 256);
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  ctx.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    const x = 8 + random() * 112;
    const y = random() * 256;
    const length = 14 + random() * 34;
    ctx.strokeStyle = `rgba(214, 240, 255, ${0.18 + random() * 0.45})`;
    ctx.lineWidth = 1.5 + random() * 2.5;
    for (const shift of [-256, 0]) {
      ctx.beginPath();
      ctx.moveTo(x, y + shift);
      ctx.quadraticCurveTo(x + (random() - 0.5) * 8, y + shift + length / 2, x, y + shift + length);
      ctx.stroke();
    }
  }
  // Arrow pointing downstream (the top of this picture)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 11;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(40, 150);
  ctx.lineTo(64, 116);
  ctx.lineTo(88, 150);
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

interface Scene {
  setStretch: (v: number) => void;
  setShown: (layer: 'houses' | 'roads' | 'trees' | 'names', on: boolean) => void;
  setPhoto: (on: boolean) => void;
  view: (which: 'angle' | 'top' | 'area') => void;
  /** The live river flow (m³/s); null when the feed cannot be read */
  setRiver: (q: number | null) => void;
  /** Simulated gate openings (%) and discharges (m³/s) */
  setGates: (openings: number[], discharges: number[]) => void;
  /** Reservoir water level (m above sea level): moves the shoreline */
  setLevel: (level: number) => void;
  /** Camera positions around the dam */
  focus: (which: Spot) => void;
  /** Rain drawn over the view (mm/h) */
  setRain: (mmH: number) => void;
  /** The river flow of a simulated run (m³/s); null goes back to the live flow and the gates */
  setEvent: (q: number | null) => void;
  /** What a flow would put under water */
  impactFor: (q: number) => Impact;
  setDusk: (on: boolean) => void;
  /** The point looked at and the camera, in lon/lat, for the radar */
  radarView: () => Omit<RadarView, 'level'>;
  /** Move nearer (below 1) or further (above 1) */
  zoom: (factor: number) => void;
  dispose: () => void;
}

type Spot = 'panorama' | 'spillway' | 'crest' | 'river' | 'reservoir';

interface Ground { near: HTMLCanvasElement; far: HTMLCanvasElement; outer: HTMLCanvasElement }

function buildScene(
  host: HTMLDivElement, tip: HTMLDivElement, data: RiverData, photos: Ground, model: Ground, mask: HTMLImageElement,
  openDam: () => void, onImpact: (impact: Impact | null) => void,
  basin: Basin
): Scene {
  const { box, dtm } = data;
  const lon0 = (box.west + box.east) / 2;
  const lat0 = (box.south + box.north) / 2;
  const mx = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const mz = 110574;
  const X = (lon: number) => (lon - lon0) * mx;
  const Z = (lat: number) => -(lat - lat0) * mz;

  const floor = Math.min(...dtm.heights);
  const damLon = damLineOf(data.dams);
  /** How far the landing view's model takes over at a point: fully in the reservoir, not below the dam */
  const lakeSide = (lon: number, lat: number) => THREE.MathUtils.smoothstep((damLon(lat) - lon) * mx, 10, 60);
  const withBasin = (lon: number, lat: number, own: number) => {
    const bed = basin.heightAt(lon, lat);
    return bed === null ? own : own + (bed - floor - own) * lakeSide(lon, lat);
  };
  /** Ground height in metres above the lowest point, bilinear between the 30 m cells */
  const rawGround = (lon: number, lat: number) => {
    const u = THREE.MathUtils.clamp(((lon - dtm.west) / (dtm.east - dtm.west)) * dtm.width - 0.5, 0, dtm.width - 1);
    const v = THREE.MathUtils.clamp(((dtm.north - lat) / (dtm.north - dtm.south)) * dtm.height - 0.5, 0, dtm.height - 1);
    const c = Math.min(Math.floor(u), dtm.width - 2);
    const r = Math.min(Math.floor(v), dtm.height - 2);
    const at = (row: number, col: number) => dtm.heights[row * dtm.width + col];
    const a = at(r, c) + (at(r, c + 1) - at(r, c)) * (u - c);
    const b = at(r + 1, c) + (at(r + 1, c + 1) - at(r + 1, c)) * (u - c);
    return a + (b - a) * (v - r) - floor;
  };
  const damLats = data.dams.flat().map(p => p[1]);
  const [damSouth, damNorth] = [Math.min(...damLats), Math.max(...damLats)];
  /** Highest bed (m above sea level) just upstream of the dam, so that water stands against its whole
      face. The bed there is not surveyed; further out the limit lifts and the terrain model rules. */
  const deepAt = (lon: number, lat: number) => {
    const d = (damLon(lat) - lon) * mx;
    return lat < damSouth || lat > damNorth || d < 1 || d > 220 ? Infinity : 678.5 + THREE.MathUtils.smoothstep(d, 110, 220) * 14;
  };
  /** Ground height as drawn: the lake bed comes from the landing view's model */
  const ground = (lon: number, lat: number) => {
    const h = withBasin(lon, lat, rawGround(lon, lat));
    // Hills that stand above the dam are left as they are
    return h < CREST_M - floor - 1 ? Math.min(h, deepAt(lon, lat) - floor) : h;
  };

  // Channel profiles: in the order of flow, with a water level that only ever falls
  const inBounds = (lon: number, lat: number) => lon > box.west && lon < box.east && lat > box.south && lat < box.north;
  const reaches: Reach[][] = [];
  const CELL = 30;
  const cells = new Map<string, Reach[]>();
  const around = (x: number, z: number): Reach[] => {
    const found: Reach[] = [];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) found.push(...cells.get(`${Math.floor(x / CELL) + i},${Math.floor(z / CELL) + j}`) ?? []);
    }
    return found;
  };
  /** Where the river leaves the dam: the point on the dam line behind the river just downstream of it */
  const gate = (() => {
    const segments = data.dams.flatMap(path => path.slice(1).map((b, i) => ({
      ax: X(path[i][0]), az: Z(path[i][1]), bx: X(b[0]), bz: Z(b[1])
    })));
    const riverPoints = joinLines(data.river).flatMap(line => line.slice(1).flatMap((b, i) => {
      const a = line[i];
      return Array.from({ length: 10 }, (_, k): [number, number] => [X(a[0] + (b[0] - a[0]) * (k / 10)), Z(a[1] + (b[1] - a[1]) * (k / 10))]);
    }));
    let best: { x: number; z: number; dx: number; dz: number; miss: number } | null = null;
    for (const [px, pz] of riverPoints) {
      for (const { ax, az, bx, bz } of segments) {
        const length = Math.hypot(bx - ax, bz - az) || 1;
        const t = THREE.MathUtils.clamp(((px - ax) * (bx - ax) + (pz - az) * (bz - az)) / length ** 2, 0, 1);
        const [x, z] = [ax + (bx - ax) * t, az + (bz - az) * t];
        // Downstream is the eastern side of the dam
        let [dx, dz] = [-(bz - az) / length, (bx - ax) / length];
        if (dx < 0) [dx, dz] = [-dx, -dz];
        const miss = Math.abs((px - x) * dx + (pz - z) * dz - GATE.reach) + 2 * Math.abs((px - x) * dz - (pz - z) * dx);
        if (!best || miss < best.miss) best = { x, z, dx, dz, miss };
      }
    }
    return best;
  })();
  /** Position in the structure's own frame: across the dam, and downstream from it (m) */
  const fromGate = (x: number, z: number) => gate
    ? { across: (x - gate.x) * gate.dz - (z - gate.z) * gate.dx, down: (x - gate.x) * gate.dx + (z - gate.z) * gate.dz }
    : { across: Infinity, down: Infinity };
  const atGate = (x: number, z: number, side = 0) => {
    const { across, down } = fromGate(x, z);
    return Math.abs(across) < GATE.cleared + side && down > -12 && down < GATE.reach + side;
  };

  /**
   * Cut one mapped line into stretches below the dam. A nalah joins the river, so its level
   * never drops under the river's and it does not thin out at that end.
   */
  const addChannel = (line: Path, kind: Channel, dry: boolean, margin: number, easeIn: number, easeOut: number) => {
    let run: Reach[] = [];
    let along = 0;
    const finish = () => {
      if (run.length > 10) {
        fallingFit(run.map(r => r.level)).forEach((v, i) => { run[i].level = v - 0.8; });
        if (kind === NALAH) {
          const end = run[run.length - 1];
          const joins = around(end.x, end.z).filter(r => r.kind === RIVER && Math.hypot(r.x - end.x, r.z - end.z) < 40);
          if (joins.length) for (const r of run) r.level = Math.max(r.level, joins[0].level + kind.sink);
        }
        // Mapped corners are sharper than a canal is built and would fold its banks: round them off
        if (kind === CANAL) {
          for (let pass = 0; pass < 4; pass++) {
            const old = run.map(r => [r.x, r.z]);
            run.forEach((r, i) => {
              const span = Math.min(5, i, run.length - 1 - i);
              const near = old.slice(i - span, i + span + 1);
              r.x = near.reduce((v, q) => v + q[0], 0) / near.length;
              r.z = near.reduce((v, q) => v + q[1], 0) / near.length;
            });
          }
          run.forEach((r, i) => {
            const [a, b] = [run[Math.max(0, i - 3)], run[Math.min(run.length - 1, i + 3)]];
            const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
            r.tx = (b.x - a.x) / length;
            r.tz = (b.z - a.z) / length;
          });
        }
        run.forEach(r => {
          r.taper = Math.min(1, easeIn ? (r.along - run[0].along) / easeIn : 1, easeOut ? (run[run.length - 1].along - r.along) / easeOut : 1);
        });
        reaches.push(run);
        for (const r of run) {
          const key = `${Math.floor(r.x / CELL)},${Math.floor(r.z / CELL)}`;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key)!.push(r);
        }
      }
      run = [];
    };
    line.slice(1).forEach((b, i) => {
      const a = line[i];
      const length = Math.hypot((b[0] - a[0]) * mx, (b[1] - a[1]) * mz);
      const steps = Math.max(1, Math.ceil(length / 4));
      for (let k = 0; k < steps; k++) {
        const lon = a[0] + (b[0] - a[0]) * (k / steps);
        const lat = a[1] + (b[1] - a[1]) * (k / steps);
        along += length / steps;
        if (!inBounds(lon, lat) || lon <= damLon(lat) + margin / mx) { finish(); continue; }
        run.push({ x: X(lon), z: Z(lat), level: ground(lon, lat), along, taper: 1, kind, dry });
      }
    });
    finish();
  };
  for (const line of joinLines(data.river)) addChannel(line, RIVER, false, 10, 0, 60);
  // The river starts at the foot of the gated section, level with the ground it leaves on
  let sill = Infinity;
  if (gate) {
    const foot = reaches.flat().filter(r => r.kind === RIVER && fromGate(r.x, r.z).down >= GATE.reach - 6);
    const exit = foot.sort((a, b) => fromGate(a.x, a.z).down - fromGate(b.x, b.z).down)[0];
    if (exit) {
      sill = exit.level - RIVER.depth;
      for (const r of reaches.flat()) if (r.kind === RIVER && fromGate(r.x, r.z).down < GATE.reach) r.level = exit.level;
    }
  }
  for (const line of joinLines(data.canals)) addChannel(line, CANAL, false, 25, 12, 12);
  for (const { water, path } of data.nalahs) addChannel(path, NALAH, !water, 40, 50, 0);

  // The spillway channel and weir pool take their beds from the river that runs through them
  const riverPoints = reaches.flat().filter(r => r.kind === RIVER);
  const bedAt = (x: number, z: number) => {
    let bed = Infinity;
    let least = Infinity;
    for (const r of riverPoints) {
      const d = (r.x - x) ** 2 + (r.z - z) ** 2;
      if (d < least) { least = d; bed = r.level - RIVER.depth; }
    }
    return bed;
  };
  const poolMiddle = POOL.reduce((sum, p) => [sum[0] + p[0] / POOL.length, sum[1] + p[1] / POOL.length], [0, 0]);
  const poolBed = bedAt(X(poolMiddle[0]), Z(poolMiddle[1]));
  const inWorks = (lon: number, lat: number) => inside(SPILLWAY, lon, lat) || inside(POOL, lon, lat);

  /** Ground with the channels cut into it */
  const carved = (lon: number, lat: number) => {
    const g = ground(lon, lat);
    const x = X(lon);
    const z = Z(lat);
    let h = g;
    for (const r of around(x, z)) h = Math.min(h, cutGround(g, r, Math.hypot(r.x - x, r.z - z)));
    // Cleared for the gated section, easing back to the natural ground round it
    const { across, down } = fromGate(x, z);
    if (down > 0 && sill < g) {
      const out = Math.max(Math.abs(across) - GATE.cleared, (down - GATE.reach) / 2.5, 0);
      h = Math.min(h, sill + (g - sill) * THREE.MathUtils.smoothstep(out, 0, 16));
    }
    const channel = depthInside(SPILLWAY, lon, lat, mx, mz);
    if (channel >= 0) h += (Math.min(h, bedAt(x, z)) - h) * THREE.MathUtils.smoothstep(channel, 0, 8);
    const basinDepth = depthInside(POOL, lon, lat, mx, mz);
    if (basinDepth >= 0) h += (Math.min(h, poolBed - 0.8) - h) * THREE.MathUtils.smoothstep(basinDepth, 0, 5);
    return h;
  };

  /** 4 m cells covered by water or road, where no mapped tree may stand */
  const taken = new Set<string>();
  const keepClear = (path: Path, radius: number) => {
    path.slice(1).forEach((b, i) => {
      const a = path[i];
      const steps = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * mx, (b[1] - a[1]) * mz) / 4));
      for (let k = 0; k <= steps; k++) {
        const x = X(a[0] + (b[0] - a[0]) * (k / steps));
        const z = Z(a[1] + (b[1] - a[1]) * (k / steps));
        for (let dx = -radius; dx <= radius; dx++) {
          for (let dz = -radius; dz <= radius; dz++) {
            if (Math.hypot(dx, dz) <= radius) taken.add(`${Math.round(x / 4) + dx},${Math.round(z / 4) + dz}`);
          }
        }
      }
    });
  };
  data.river.forEach(path => keepClear(path, 5));
  data.canals.forEach(path => keepClear(path, 4));
  data.nalahs.forEach(({ path }) => keepClear(path, 1));
  data.roads.forEach(([, path]) => keepClear(path, 2));
  const clear = ([lon, lat]: [number, number, number]) =>
    !taken.has(`${Math.round(X(lon) / 4)},${Math.round(Z(lat) / 4)}`) && !atGate(X(lon), Z(lat), 10);

  /** A loose row of trees along the top of each river and nalah bank */
  const bankTrees: [number, number, number][] = [];
  let pick = 5;
  const chance = () => (pick = (pick * 16807) % 2147483647) / 2147483647;
  for (const run of reaches) {
    const { kind, dry } = run[0];
    if (kind === CANAL) continue;
    const [step, often, spread, size] = kind === RIVER ? [2, 0.65, 14, 0.7] : [3, dry ? 0.25 : 0.55, 5, 0.45];
    for (let i = 1; i < run.length - 1; i += step) {
      const dx = run[i + 1].x - run[i - 1].x;
      const dz = run[i + 1].z - run[i - 1].z;
      const length = Math.hypot(dx, dz) || 1;
      for (const side of [-1, 1]) {
        if (chance() > often) continue;
        const offset = side * (kind.bank - 2 + chance() * spread);
        const x = run[i].x - (dz / length) * offset;
        const z = run[i].z + (dx / length) * offset;
        // Not where another channel or bend passes
        if (atGate(x, z, 10) || around(x, z).some(r => Math.hypot(r.x - x, r.z - z) < r.kind.bank - 3)) continue;
        bankTrees.push([lon0 + x / mx, lat0 - z / mz, size + chance() * 0.6]);
      }
    }
  }

  let stretch = 2;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(host.clientWidth, host.clientHeight);
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const sky = document.createElement('canvas');
  sky.width = 4;
  sky.height = 256;
  const skyInk = sky.getContext('2d')!;
  const fade = skyInk.createLinearGradient(0, 0, 0, 256);
  fade.addColorStop(0, '#6aa6e0');
  fade.addColorStop(0.55, '#bfe0f4');
  fade.addColorStop(1, '#e6f1f6');
  skyInk.fillStyle = fade;
  skyInk.fillRect(0, 0, 4, 256);
  const skyTexture = new THREE.CanvasTexture(sky);
  skyTexture.colorSpace = THREE.SRGBColorSpace;
  scene.background = skyTexture;
  const haze = new THREE.Fog(SKY, 6000, 24000);
  scene.fog = haze;
  const camera = new THREE.PerspectiveCamera(45, host.clientWidth / host.clientHeight, 5, 80000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.zoomToCursor = true;
  controls.maxPolarAngle = Math.PI / 2.08;
  controls.minDistance = 60;
  controls.maxDistance = 11000;
  // Same lighting as the dam model
  const ambient = new THREE.AmbientLight(0xffffff, 0.75);
  const hemisphere = new THREE.HemisphereLight(0xe0f2fe, 0x3f5f3a, 0.9);
  scene.add(ambient, hemisphere);
  const sun = new THREE.DirectionalLight(0xfff7ed, 1.35);
  sun.position.set(-900, 800, 500);
  scene.add(sun);

  const textureOf = (canvas: HTMLCanvasElement) => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return texture;
  };

  /** Ground sheet with the satellite picture laid on it, vertex for vertex by coordinates */
  const sheets: { geometry: THREE.BufferGeometry; heights: number[]; drops: number[]; mesh: THREE.Mesh; looks: THREE.Material[] }[] = [];
  const sheet = (
    area: Box, photo: HTMLCanvasElement, painted: HTMLCanvasElement, cols: number, rows: number,
    height: (lon: number, lat: number) => number, dropAt: (lon: number, lat: number) => number,
    pictured: Box = area, shared?: THREE.Material[]
  ) => {
    const drops: number[] = [];
    const geometry = new THREE.PlaneGeometry(1, 1, cols, rows);
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    const [, top] = mercator(pictured.west, pictured.north, 10);
    const [, bottom] = mercator(pictured.west, pictured.south, 10);
    const heights: number[] = [];
    for (let r = 0; r <= rows; r++) {
      const lat = area.north + (area.south - area.north) * (r / rows);
      const v = 1 - (mercator(area.west, lat, 10)[1] - top) / (bottom - top);
      for (let c = 0; c <= cols; c++) {
        const i = r * (cols + 1) + c;
        const lon = area.west + (area.east - area.west) * (c / cols);
        heights.push(height(lon, lat));
        drops.push(dropAt(lon, lat));
        pos.setXYZ(i, X(lon), heights[i] * stretch - drops[i], Z(lat));
        uv.setXY(i, (lon - pictured.west) / (pictured.east - pictured.west), v);
      }
    }
    geometry.computeVertexNormals();
    // Model ground is lit so hills and banks read; the photograph already carries its own shade
    const looks = shared ?? [
      new THREE.MeshLambertMaterial({ map: textureOf(painted) }),
      new THREE.MeshBasicMaterial({ map: textureOf(photo) })
    ];
    const mesh = new THREE.Mesh(geometry, looks[0]);
    sheets.push({ geometry, heights, drops, mesh, looks });
    scene.add(mesh);
    return looks;
  };
  sheet(box, photos.near, model.near, 600, 680, carved, () => 0);
  const margin = 60 / mx;
  sheet(dtm, photos.far, model.far, dtm.width, dtm.height, ground, (lon, lat) =>
    lon > box.west + margin && lon < box.east - margin && lat > box.south + margin && lat < box.north - margin ? 30 : 2.5);

  // Plain ground out to the horizon, in four pieces round the model
  const { outer } = data;
  const coarse = (lon: number, lat: number) => {
    const u = THREE.MathUtils.clamp(((lon - outer.west) / (outer.east - outer.west)) * (outer.width - 1), 0, outer.width - 1.001);
    const v = THREE.MathUtils.clamp(((outer.north - lat) / (outer.north - outer.south)) * (outer.height - 1), 0, outer.height - 1.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const at = (row: number, col: number) => outer.heights[row * outer.width + col];
    const a = at(r, c) + (at(r, c + 1) - at(r, c)) * (u - c);
    const b = at(r + 1, c) + (at(r + 1, c + 1) - at(r + 1, c)) * (u - c);
    return a + (b - a) * (v - r) - floor;
  };
  /** The two height sources differ by a few metres, so the outer one is eased onto the model at its edge */
  const beyond = (lon: number, lat: number) => {
    const near: [number, number] = [THREE.MathUtils.clamp(lon, dtm.west, dtm.east), THREE.MathUtils.clamp(lat, dtm.south, dtm.north)];
    const away = Math.hypot((lon - near[0]) * mx, (lat - near[1]) * mz);
    return withBasin(lon, lat, coarse(lon, lat) + (ground(...near) - coarse(...near)) * Math.max(0, 1 - away / 1500));
  };
  const [lapX, lapY] = [120 / mx, 120 / mz];
  const pieces: Box[] = [
    { west: outer.west, east: outer.east, north: outer.north, south: dtm.north - lapY },
    { west: outer.west, east: outer.east, north: dtm.south + lapY, south: outer.south },
    { west: outer.west, east: dtm.west + lapX, north: dtm.north, south: dtm.south },
    { west: dtm.east - lapX, east: outer.east, north: dtm.north, south: dtm.south }
  ];
  let outerLooks: THREE.Material[] | undefined;
  for (const piece of pieces) {
    outerLooks = sheet(
      piece, photos.outer, model.outer,
      Math.ceil(((piece.east - piece.west) * mx) / 150), Math.ceil(((piece.north - piece.south) * mz) / 150),
      beyond, (lon, lat) => {
        if (lon > dtm.west && lon < dtm.east && lat > dtm.south && lat < dtm.north) return 8;
        // Well under the finer lake sheets below
        return basin.heightAt(lon, lat) !== null && lakeSide(lon, lat) > 0 ? 40 : 2.5;
      }, outer, outerLooks);
  }
  // The rest of the lake, beyond the river model, at the landing view's 30 m
  for (const piece of [
    { west: basin.west, east: basin.east, north: basin.north, south: dtm.north - lapY },
    { west: basin.west, east: dtm.west + lapX, north: dtm.north, south: basin.south }
  ]) {
    if (piece.east <= piece.west || piece.north <= piece.south) continue;
    sheet(piece, photos.outer, model.outer,
      Math.ceil(((piece.east - piece.west) * mx) / 30), Math.ceil(((piece.north - piece.south) * mz) / 30),
      beyond, (lon, lat) => (lon > dtm.west && lon < dtm.east && lat > dtm.south && lat < dtm.north ? 6 : 1),
      outer, outerLooks);
  }

  // Flowing water: a surface along each wet reach, shallow and pale at the edges, dark mid-channel
  const flow = flowTexture();
  const water = new THREE.MeshLambertMaterial({ map: flow, vertexColors: true, transparent: true, side: THREE.DoubleSide });
  // Canal and nalahs have no live feed, so their water is drawn still, with no arrows
  const stillWater = new THREE.MeshLambertMaterial({ color: '#4f93c4', transparent: true, opacity: 0.85, side: THREE.DoubleSide });
  let river: Water | null = null;
  /** Live flow, the release asked of the gates, and what has reached the river so far (m³/s) */
  let liveQ: number | null = null;
  let releaseQ = 0;
  let shownRelease = 0;
  let eventQ: number | null = null;
  let drawnQ = -1;
  const ACROSS = [-1, -0.55, 0, 0.55, 1];
  const surfaces = reaches.filter(run => !run[0].dry).map(run => {
    const { kind } = run[0];
    const position: number[] = [];
    const uv: number[] = [];
    const colour: number[] = [];
    const index: number[] = [];
    run.forEach((r, i) => {
      const [a, b] = [run[Math.max(0, i - 2)], run[Math.min(run.length - 1, i + 2)]];
      const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      // The canal's surface widens to meet its sloping sides
      const half = (kind.water + (kind === RIVER ? 0.6 : kind === CANAL ? 2 : 0)) * Math.max(0.15, r.taper);
      ACROSS.forEach((across, k) => {
        position.push(r.x - ((b.z - a.z) / length) * half * across, 0, r.z + ((b.x - a.x) / length) * half * across);
        uv.push(k / (ACROSS.length - 1), r.along / (kind === RIVER ? 60 : 30));
        const depth = 1 - across * across;
        const tone = new THREE.Color(0xd8f6ff).lerp(new THREE.Color(kind === NALAH ? 0x8fb8a0 : 0x6f93c4), depth);
        colour.push(tone.r, tone.g, tone.b, 0.7 + depth * 0.25);
        if (i && k) {
          const at = i * ACROSS.length + k;
          index.push(at - ACROSS.length - 1, at - 1, at, at - ACROSS.length - 1, at, at - ACROSS.length);
        }
      });
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colour, 4));
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, kind === RIVER ? water : stillWater);
    scene.add(mesh);
    return { geometry, run, mesh };
  });
  const placeWater = () => {
    for (const { geometry, run, mesh } of surfaces) {
      const pos = geometry.attributes.position;
      const { kind } = run[0];
      mesh.visible = kind !== RIVER || !!river;
      for (let i = 0; i < pos.count; i++) {
        const n = Math.floor(i / ACROSS.length);
        const r = run[n];
        if (kind === RIVER) {
          if (!river) continue;
          const [a, b] = [run[Math.max(0, n - 2)], run[Math.min(run.length - 1, n + 2)]];
          const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
          const off = ACROSS[i % ACROSS.length] * (river.half + 0.4) * Math.max(0.15, r.taper);
          pos.setX(i, r.x - ((b.z - a.z) / length) * off);
          pos.setZ(i, r.z + ((b.x - a.x) / length) * off);
          // A few centimetres extra so the 3 m ground mesh does not show through
          pos.setY(i, (r.level - kind.depth + river.depth + 0.08) * stretch);
          continue;
        }
        let y = r.level - kind.sink;
        // A nalah ends inside the river bed: its water must come down to the bed there
        if (kind === NALAH) y = Math.min(y, carved(lon0 + pos.getX(i) / mx, lat0 - pos.getZ(i) / mz) + 0.25);
        pos.setY(i, y * stretch);
      }
      pos.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }
  };
  placeWater();

  // Roads: raised surfaces with edges and centre lines, bridging the channels
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = mask.width;
  maskCanvas.height = mask.height;
  const maskInk = maskCanvas.getContext('2d', { willReadFrequently: true })!;
  maskInk.drawImage(mask, 0, 0);
  const maskPixels = maskInk.getImageData(0, 0, mask.width, mask.height).data;
  const underReservoir = (lon: number, lat: number) => {
    const { west, east, north, south } = data.water;
    const x = Math.floor(((lon - west) / (east - west)) * mask.width);
    const y = Math.floor(((north - lat) / (north - south)) * mask.height);
    return x >= 0 && y >= 0 && x < mask.width && y < mask.height && maskPixels[(y * mask.width + x) * 4] > 120;
  };
  const water0 = data.water;
  const shoreAt = (column: number, row: number): [number, number] => [
    water0.west + ((column + 0.5) / mask.width) * (water0.east - water0.west),
    water0.north - ((row + 0.5) / mask.height) * (water0.north - water0.south)
  ];
  /** The terrain model holds the reservoir as one flat surface */
  const wetHeights: number[] = [];
  for (let row = 0; row < mask.height; row += 9) {
    for (let column = 0; column < mask.width; column += 9) {
      const [lon, lat] = shoreAt(column, row);
      if (maskPixels[(row * mask.width + column) * 4] > 120 && lon < damLon(lat)) wetHeights.push(rawGround(lon, lat));
    }
  }
  const lakeMaterial = createLakeMaterial(sun.position);
  // The level drawn until a bulletin arrives: the one mapped in the terrain model
  let lakeHeight = wetHeights.sort((a, b) => a - b)[Math.floor(wetHeights.length / 2)] ?? 0;
  const lake = new THREE.Mesh(
    basin.water(CREST_M - 3, (lon, lat) => lon < damLon(lat), (lon, lat) => [X(Math.min(lon, damLon(lat))), Z(lat)], deepAt),
    lakeMaterial);
  const placeLake = () => { lake.position.y = lakeHeight * stretch; };
  placeLake();
  scene.add(lake);
  /** Height of the far ground sheet as drawn (its triangles), so roads there never sink into it */
  const farGround = (lon: number, lat: number) => {
    const u = THREE.MathUtils.clamp(((lon - dtm.west) / (dtm.east - dtm.west)) * dtm.width, 0, dtm.width - 0.001);
    const v = THREE.MathUtils.clamp(((dtm.north - lat) / (dtm.north - dtm.south)) * dtm.height, 0, dtm.height - 0.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const at = (col: number, row: number) => ground(
      dtm.west + (dtm.east - dtm.west) * (col / dtm.width), dtm.north - (dtm.north - dtm.south) * (row / dtm.height));
    const [fu, fv] = [u - c, v - r];
    return fu + fv <= 1
      ? at(c, r) + fu * (at(c + 1, r) - at(c, r)) + fv * (at(c, r + 1) - at(c, r))
      : at(c + 1, r + 1) + (1 - fu) * (at(c, r + 1) - at(c + 1, r + 1)) + (1 - fv) * (at(c + 1, r) - at(c + 1, r + 1));
  };
  const onGround = (lon: number, lat: number) => lon > dtm.west && lon < dtm.east && lat > dtm.south && lat < dtm.north;
  // Layers from the bottom up: edge, tar, paint, bridge walls
  const road = [0, 1, 2, 3].map(() => ({ at: [] as number[], colour: [] as number[], base: [] as number[], lift: [] as number[] }));
  type End = { x: number; z: number; base: number; nx: number; nz: number };
  const tint = new THREE.Color();
  const put = (layer: number, e: End, offset: number, lift: number, colour: string) => {
    const target = road[layer];
    target.at.push(e.x + e.nx * offset, 0, e.z + e.nz * offset);
    target.base.push(e.base);
    target.lift.push(lift);
    tint.set(colour);
    target.colour.push(tint.r, tint.g, tint.b);
  };
  /** A flat strip between two road points, from offset p to offset q */
  const strip = (layer: number, a: End, b: End, p: number, q: number, lift: number, colour: string) => {
    for (const [e, o] of [[a, p], [b, p], [b, q], [a, p], [b, q], [a, q]] as [End, number][]) put(layer, e, o, lift, colour);
  };
  /** The nearest canal point to a place, if the canal is that close */
  const canalBy = (x: number, z: number, reach = 16) => {
    let best: Reach | undefined;
    let least = reach;
    for (const r of around(x, z)) {
      const d = Math.hypot(r.x - x, r.z - z);
      if (r.kind === CANAL && d < least) { best = r; least = d; }
    }
    return best;
  };
  for (const [kind, path] of data.roads) {
    const track = kind === 'track' || kind === 'path' || kind === 'footway';
    const major = kind === 'trunk' || kind === 'primary';
    const width = ROAD_WIDTH[kind] ?? 2.5;
    // A small road running beside the canal is its bank track, drawn as part of the bank
    const small = !major && kind !== 'secondary' && kind !== 'tertiary';
    const half = width / 2;
    let previous: End | null = null;
    let travelled = 0;
    path.slice(1).forEach((b, i) => {
      const a = path[i];
      const dx = X(b[0]) - X(a[0]);
      const dz = Z(b[1]) - Z(a[1]);
      const length = Math.hypot(dx, dz);
      if (!length) return;
      const steps = Math.max(1, Math.ceil(length / (inBounds(a[0], a[1]) ? 4 : 15)));
      for (let k = 0; k <= steps; k++) {
        const lon = a[0] + (b[0] - a[0]) * (k / steps);
        const lat = a[1] + (b[1] - a[1]) * (k / steps);
        if (!onGround(lon, lat) || underReservoir(lon, lat)) { previous = null; continue; }
        const near = inBounds(lon, lat);
        const canal = near ? canalBy(X(lon), Z(lat)) : undefined;
        if (small && canal && Math.abs((canal.tx! * dx + canal.tz! * dz) / length) > 0.75) {
          const side = canal.tx! * (Z(lat) - canal.z) - canal.tz! * (X(lon) - canal.x) > 0 ? 1 : 2;
          canal.track = (canal.track ?? 0) | side;
          previous = null;
          continue;
        }
        const next: End = {
          // A road crossing the canal rides over its banks
          x: X(lon), z: Z(lat), base: canal ? Math.max(ground(lon, lat), canal.level + 0.5) + 0.5 : near ? ground(lon, lat) : farGround(lon, lat) + 1.5 / stretch,
          nx: -dz / length, nz: dx / length
        };
        if (previous) {
          const piece = Math.hypot(next.x - previous.x, next.z - previous.z);
          travelled += piece;
          {
            strip(0, previous, next, -half - 1.2, half + 1.2, 0.6, track ? '#e9d3a2' : '#f4efe2');
            strip(1, previous, next, -half, half, 0.9, track ? '#b98f55' : major ? '#2c2e33' : '#4a4c52');
          }
          if (major) { if (travelled % 16 < 8) strip(2, previous, next, -0.5, 0.5, 1.15, '#ffd23f'); }
          else if (kind === 'tertiary' && travelled % 12 < 5) strip(2, previous, next, -0.35, 0.35, 1.15, '#ffffff');
          // Bridge: side walls and deck edge where the road passes over water
          if (near && around(next.x, next.z).some(r => Math.hypot(r.x - next.x, r.z - next.z) < r.kind.water + 1)) {
            for (const side of [-half - 1.2, half + 1.2]) {
              const [p, q] = [previous, next];
              for (const [e, lift] of [[p, 0], [q, 0], [q, 1.6], [p, 0], [q, 1.6], [p, 1.6]] as [End, number][]) put(3, e, side, lift, '#dcd8ce');
            }
          }
        }
        previous = next;
      }
    });
  }
  // Canal: one cross-section carried along it, so water, lining, banks and tracks stay parallel.
  // Across: foot of bank, crest (2.5 m), edge of the concrete floor, then the same mirrored
  const PROFILE = [-14, -10.5, -8, -5, 5, 8, 10.5, 14];
  const EARTH = '#7f8c55';
  const bankMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const linings = reaches.filter(run => run[0].kind === CANAL).map(run => {
    const points: { x: number; z: number; r: Reach; k: number }[] = [];
    const colours: number[] = [];
    // A track mapped for a short stretch carries on over small gaps
    const tracked = (i: number, side: number) => run.slice(Math.max(0, i - 6), i + 7).some(r => (r.track ?? 0) & side);
    for (let i = 1; i < run.length; i++) {
      for (let band = 0; band < PROFILE.length - 1; band++) {
        const colour = new THREE.Color(
          band === 0 || band === 6 ? EARTH
            : band === 1 ? (tracked(i, 2) ? '#c2a574' : '#98985f')
              : band === 5 ? (tracked(i, 1) ? '#c2a574' : '#98985f')
                : band === 3 ? '#a9a392' : '#cdc7b8');
        for (const [n, k] of [[i - 1, band], [i, band], [i, band + 1], [i - 1, band], [i, band + 1], [i - 1, band + 1]]) {
          const r = run[n];
          const across = PROFILE[k] * Math.max(0.3, r.taper);
          points.push({ x: r.x - r.tz! * across, z: r.z + r.tx! * across, r, k });
          colours.push(colour.r, colour.g, colour.b);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.flatMap(p => [p.x, 0, p.z]), 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
    scene.add(new THREE.Mesh(geometry, bankMaterial));
    return { geometry, points };
  });
  const placeCanal = () => {
    for (const { geometry, points } of linings) {
      const pos = geometry.attributes.position;
      points.forEach(({ r, x, z, k }, i) => {
        const g = ground(lon0 + x / mx, lat0 - z / mz);
        // The crest is level across the canal, taken from the ground on its centre line
        const top = Math.max(ground(lon0 + r.x / mx, lat0 - r.z / mz), r.level + 0.5) + 0.5;
        const y = k === 0 || k === 7 ? g - 0.2 : k === 3 || k === 4 ? r.level - 2.4 : top;
        pos.setY(i, (g + (y - g) * r.taper) * stretch);
      });
      pos.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }
  };
  placeCanal();

  const roads = new THREE.Group();
  scene.add(roads);
  const roadGeometries = road.map((layer, n) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(layer.at, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(layer.colour, 3));
    roads.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 - n, polygonOffsetUnits: -4 * (n + 1)
    })));
    return geometry;
  });
  const placeRoads = () => roadGeometries.forEach((geometry, n) => {
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, road[n].base[i] * stretch + road[n].lift[i]);
    pos.needsUpdate = true;
    geometry.computeBoundingSphere();
  });
  placeRoads();

  // Houses: real outlines, assumed heights (the source has none)
  const houses = new THREE.Group();
  scene.add(houses);
  const positions: number[] = [];
  const colours: number[] = [];
  const spans: { from: number; to: number; base: number; lift: number[] }[] = [];
  const corner = (x: number, lift: number, z: number, colour: THREE.Color, lifts: number[]) => {
    positions.push(x, 0, z);
    colours.push(colour.r, colour.g, colour.b);
    lifts.push(lift);
  };
  data.buildings.forEach((ring, n) => {
    const flat = ring.map(([lon, lat]) => new THREE.Vector2(X(lon), Z(lat)));
    if (flat.length < 3) return;
    const area = Math.abs(THREE.ShapeUtils.area(flat));
    const height = ((area < 40 ? 3 : area < 150 ? 3.6 : 4.4) + (n % 3) * 0.5) * 1.4;
    const roof = new THREE.Color([0xb5533c, 0xa8482f, 0x8d8f94, 0xc0664a, 0xd8d3c8][n % 5]);
    const wall = new THREE.Color('#e7dcc6');
    const from = positions.length / 3;
    const lifts: number[] = [];
    flat.forEach((a, i) => {
      const b = flat[(i + 1) % flat.length];
      corner(a.x, 0, a.y, wall, lifts); corner(b.x, 0, b.y, wall, lifts); corner(b.x, height, b.y, wall, lifts);
      corner(a.x, 0, a.y, wall, lifts); corner(b.x, height, b.y, wall, lifts); corner(a.x, height, a.y, wall, lifts);
    });
    for (const face of THREE.ShapeUtils.triangulateShape(flat, [])) {
      for (const i of face) corner(flat[i].x, height, flat[i].y, roof, lifts);
    }
    spans.push({ from, to: positions.length / 3, base: Math.min(...ring.map(p => ground(p[0], p[1]))), lift: lifts });
  });
  const houseGeometry = new THREE.BufferGeometry();
  houseGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  houseGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  const placeHouses = () => {
    const pos = houseGeometry.attributes.position;
    for (const s of spans) {
      for (let i = s.from; i < s.to; i++) pos.setY(i, s.base * stretch + s.lift[i - s.from]);
    }
    pos.needsUpdate = true;
    houseGeometry.computeVertexNormals();
    houseGeometry.computeBoundingSphere();
  };
  placeHouses();
  houses.add(new THREE.Mesh(houseGeometry, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })));

  // Trees: the dam model's round crowns on short trunks
  const trees = new THREE.Group();
  scene.add(trees);
  const greens = [0x3f6b34, 0x4d7c36, 0x5f8f3e, 0x35592c].map(c => new THREE.Color(c));
  const dummy = new THREE.Object3D();
  const forest = (all: [number, number, number][], detail: number) => {
    // None stand in the lake off the dam
    const list = all.filter(([lon, lat]) => !inWorks(lon, lat) && !(deepAt(lon, lat) < CREST_M && lon < damLon(lat)));
    const crown = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(3.8, detail), new THREE.MeshStandardMaterial({ roughness: 0.9 }), list.length);
    const trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.4, 0.6, 3.6, 5), new THREE.MeshStandardMaterial({ color: 0x3d2b1c, roughness: 0.92 }), list.length);
    list.forEach((_, i) => crown.setColorAt(i, greens[i % greens.length]));
    trees.add(crown, trunk);
    return () => {
      list.forEach(([lon, lat, size], i) => {
        const y = carved(lon, lat) * stretch;
        dummy.position.set(X(lon), y + 5.6 * size, Z(lat));
        dummy.scale.set(size, size * 1.1, size);
        dummy.updateMatrix();
        crown.setMatrixAt(i, dummy.matrix);
        dummy.position.y = y + 1.8 * size;
        dummy.scale.setScalar(size);
        dummy.updateMatrix();
        trunk.setMatrixAt(i, dummy.matrix);
      });
      crown.instanceMatrix.needsUpdate = true;
      trunk.instanceMatrix.needsUpdate = true;
      crown.computeBoundingSphere();
      trunk.computeBoundingSphere();
    };
  };
  const forests = [forest([...data.trees.filter(clear), ...bankTrees], 1), forest(data.farTrees.filter(clear), 0)];
  const placeTrees = () => forests.forEach(place => place());
  placeTrees();

  // Embankment dam along its mapped line: 8 m crest, 1:2.5 and 1:2 faces as in the dam model
  // Stone pitching on the water face, turf on the land face
  const facing = (base: string, tones: string[], size: number, count: number, gap: string | null) => {
    const picture = document.createElement('canvas');
    picture.width = picture.height = 256;
    const ink = picture.getContext('2d')!;
    ink.fillStyle = base;
    ink.fillRect(0, 0, 256, 256);
    let seed = 29;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < count; i++) {
      const [x, y, r] = [random() * 256, random() * 256, size * (0.6 + random() * 0.8)];
      ink.fillStyle = tones[Math.floor(random() * tones.length)];
      // Drawn again across the edges, so the picture repeats without a seam
      for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) {
        ink.beginPath();
        ink.ellipse(x + ox, y + oy, r, r * 0.75, (i % 7) * 0.45, 0, Math.PI * 2);
        ink.fill();
        if (gap) { ink.strokeStyle = gap; ink.lineWidth = 1.5; ink.stroke(); }
      }
    }
    const texture = textureOf(picture);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    return new THREE.MeshStandardMaterial({ map: texture, roughness: 0.95, side: THREE.DoubleSide });
  };
  const pitching = facing('#6f6a60', ['#a9a294', '#938c7f', '#bab3a4', '#827b70', '#9e9584'], 13, 260, '#575249');
  const turf = facing('#6d8445', ['#5f7a3c', '#7d9150', '#8a9356', '#57703a', '#96905c'], 4, 1500, null);
  const damMaterial = new THREE.MeshStandardMaterial({ color: '#b9ad93', roughness: 0.95, side: THREE.DoubleSide });
  const parapetMaterial = new THREE.MeshStandardMaterial({ color: '#d8d4c8', roughness: 0.9, side: THREE.DoubleSide });
  const lineMaterial = new THREE.MeshBasicMaterial({ color: '#e9e4d2', side: THREE.DoubleSide });
  const roadMaterial = new THREE.MeshStandardMaterial({ color: '#3c3d40', roughness: 0.9, side: THREE.DoubleSide });
  const damGroup = new THREE.Group();
  scene.add(damGroup);
  const ribbon = (rows: THREE.Vector3[][], material: THREE.Material) => {
    const points: number[] = [];
    const uv: number[] = [];
    let along = 0;
    for (let i = 1; i < rows.length; i++) {
      const before = along;
      along += rows[i][0].distanceTo(rows[i - 1][0]) < 12 ? Math.hypot(rows[i].at(-1)!.x - rows[i - 1].at(-1)!.x, rows[i].at(-1)!.z - rows[i - 1].at(-1)!.z) : 4;
      for (let k = 1; k < rows[i].length; k++) {
        const [a, b, c, d] = [rows[i - 1][k - 1], rows[i][k - 1], rows[i][k], rows[i - 1][k]];
        const [from, to] = [a.distanceTo(d), b.distanceTo(c)];
        for (const v of [a, b, c, a, c, d]) points.push(v.x, v.y, v.z);
        for (const [u, w] of [[before, 0], [along, 0], [along, to], [before, 0], [along, to], [before, from]]) uv.push(u / 18, w / 18);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    damGroup.add(new THREE.Mesh(geometry, material));
  };
  const placeDam = () => {
    damGroup.children.forEach(child => (child as THREE.Mesh).geometry.dispose());
    damGroup.clear();
    const crest = (CREST_M - floor) * stretch;
    for (const path of data.dams) {
      const line: [number, number][] = [];
      path.slice(1).forEach((b, i) => {
        const a = path[i];
        // Fine steps, so the embankment comes right up to the gated section
        const steps = Math.max(1, Math.ceil(Math.hypot((b[0] - a[0]) * mx, (b[1] - a[1]) * mz) / 4));
        for (let k = 0; k < steps; k++) line.push([a[0] + (b[0] - a[0]) * (k / steps), a[1] + (b[1] - a[1]) * (k / steps)]);
      });
      line.push(path[path.length - 1]);
      // Left open where the gated section stands
      const parts: [number, number][][] = [[]];
      for (const p of line) {
        const { across, down } = fromGate(X(p[0]), Z(p[1]));
        if (Math.abs(across) < GATE.gap && Math.abs(down) < 40) parts.push([]);
        else parts[parts.length - 1].push(p);
      }
      for (const line of parts.filter(part => part.length > 1)) {
      const slopes = line.map(([lon, lat], i) => {
        const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
        const dx = X(b[0]) - X(a[0]);
        const dz = Z(b[1]) - Z(a[1]);
        const length = Math.hypot(dx, dz) || 1;
        const nx = -dz / length;
        const nz = dx / length;
        const rise = Math.max(0, CREST_M - floor - ground(lon, lat));
        const point = (offset: number, y: number) => new THREE.Vector3(X(lon) + nx * offset, y, Z(lat) + nz * offset);
        const toe = (offset: number) => {
          const p = point(offset, 0);
          p.y = ground(lon0 + p.x / mx, lat0 - p.z / mz) * stretch - 1;
          return p;
        };
        // The water face runs down to the lake bed beside the dam
        const near = point(-45, 0);
        const wetRise = Math.max(rise, CREST_M - floor - ground(lon0 + near.x / mx, lat0 - near.z / mz));
        return [toe(-4 - wetRise * 2.2), point(-4, crest), point(4, crest), toe(4 + Math.max(rise, 6) * 2)];
      });
      ribbon(slopes.map(row => [row[0], row[1]]), pitching);
      ribbon(slopes.map(row => [row[1], row[2]]), damMaterial);
      ribbon(slopes.map(row => [row[2], row[3]]), turf);
      // Parapet wall along the water edge, a kerb on the other, and the centre line
      const wall = (edge: number, low: number, high: number) =>
        ribbon(slopes.map(row => [row[edge].clone().setY(crest + low), row[edge].clone().setY(crest + high)]), parapetMaterial);
      wall(1, 0, ROAD_LIFT + 1.3 * stretch);
      wall(2, 0, ROAD_LIFT + 0.4 * stretch);
      ribbon(slopes.map(row => [row[1].clone().lerp(row[2], 0.48).setY(crest + ROAD_LIFT + 0.08),
        row[1].clone().lerp(row[2], 0.52).setY(crest + ROAD_LIFT + 0.08)]), lineMaterial);
      ribbon(slopes.map(row => [row[1].clone().setY(crest + ROAD_LIFT), row[2].clone().setY(crest + ROAD_LIFT)]), roadMaterial);
      }
    }
  };
  placeDam();

  // Weir, pool and intake tower, as seen on satellite imagery
  const works = createDamWorks({ X, Z, ground: carved, crest: CREST_M - floor, poolWater: poolBed + 1, damLon });
  works.place(stretch);
  scene.add(works.group);

  // Gated section: loaded once, then stood between the crest and the river bed at every ground height
  const structure = new THREE.Group();
  structure.visible = false;
  scene.add(structure);
  let disposed = false;
  const gatesWork = new SimulatorDamAnchor();
  let foam: ReturnType<typeof createSpillFoam> = null;
  let gateFlows: number[] = [];
  if (gate) {
    structure.rotation.y = Math.atan2(gate.dx, gate.dz);
    const bed = sill < Infinity ? sill : ground(lon0 + (gate.x + gate.dx * GATE.reach) / mx, lat0 - (gate.z + gate.dz * GATE.reach) / mz);
    structure.userData.place = () => {
      // The road bridge of the structure meets the embankment road exactly
      const road = (CREST_M - floor) * stretch + ROAD_LIFT;
      const tall = (road - bed * stretch) / (GATE.deck - GATE.apron);
      structure.scale.set(GATE.acrossScale, tall, GATE.alongScale);
      structure.position.set(gate.x, road - GATE.deck * tall, gate.z);
    };
    structure.userData.place();
    // Road over the gates, on the piers, with the end blocks brought up under it (model units)
    const slab = (material: THREE.Material, width: number, height: number, depth: number, x: number, top: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
      mesh.position.set(x, top - height / 2, z);
      structure.add(mesh);
    };
    const stone = new THREE.MeshStandardMaterial({ color: '#c4c0b6', roughness: 0.9 });
    const half = 4 / GATE.alongScale;
    slab(stone, 2 * GATE.wing, 0.5, 2 * half + 0.8, 0, GATE.deck - 0.05, 0);
    slab(roadMaterial, 2 * GATE.wing, 0.2, 2 * half, 0, GATE.deck, 0);
    for (const side of [-1, 1]) {
      slab(stone, 2 * GATE.wing, 0.9, 0.35, 0, GATE.deck + 0.75, side * (half + 0.22));
      slab(stone, 10, GATE.deck - 100, 2 * half + 0.8, side * (GATE.wing - 5), GATE.deck - 0.1, 0);
    }
    new GLTFLoader().load(`/models/dam.glb?v=${damConfig.meta.glbCacheKey}`, ({ scene: model }) => {
      if (disposed) return;
      model.traverse(object => {
        // The model's hoist huts and hand rails would stand through the road
        if (HIDE_NAME.test(object.name) || /^(Hoist|Rail)/.test(object.name)) object.visible = false;
        else if (object instanceof THREE.Mesh) dressDamMesh(object);
      });
      gatesWork.adopt(model);
      structure.add(gatesWork.group);
      structure.visible = true;
      foam = createSpillFoam(structure, model, GATE.apron, (GATE.reach + 14) / GATE.alongScale, flow);
    }, undefined, err => console.error('[pushpawati] dam model', err));
  }

  // Names, placed like the dam model's
  const names = new THREE.Group();
  scene.add(names);
  const anchored: { sprite: THREE.Sprite; text: string; lon: number; lat: number; lift: number }[] = [];
  /** Names of small things, dropped when looking from far away */
  const details: THREE.Sprite[] = [];
  const addName = (text: string, lon: number, lat: number, colour = '#f1f5f9', size = 0.024, lift = 40) => {
    const sprite = plate(text, colour, size);
    anchored.push({ sprite, text, lon, lat, lift });
    names.add(sprite);
    return sprite;
  };
  const middle = (paths: Path[]) => {
    const longest = [...paths].sort((a, b) => b.length - a.length)[0];
    return longest?.[Math.floor(longest.length / 2)];
  };
  const inBox = (paths: Path[]) => paths
    .map(path => path.filter(([lon, lat]) => lon > box.west && lon < box.east && lat > box.south && lat < box.north))
    .filter(path => path.length > 1);
  const riverSpot = middle(inBox(data.river));
  if (riverSpot) details.push(addName('Pushpawati River', riverSpot[0], riverSpot[1], '#7dd3fc', 0.032, 55));
  // From far away the river is named further downstream, clear of the dam and village
  const downstream = data.river.flat()
    .filter(([lon, lat]) => lon > box.east && lon < dtm.east && lat > dtm.south && lat < box.north)
    .sort((a, b) => Math.abs(a[0] - (box.east + dtm.east) / 2) - Math.abs(b[0] - (box.east + dtm.east) / 2))[0];
  const farRiver = downstream && addName('Pushpawati River', downstream[0], downstream[1], '#7dd3fc', 0.028, 55);
  const canalSpot = middle(inBox(data.canals));
  if (canalSpot) details.push(addName('Canal', canalSpot[0], canalSpot[1], '#a5f3fc'));
  for (const { water: wet, path } of data.nalahs) {
    const spot = middle(inBox([path]));
    let metres = 0;
    path.slice(1).forEach((b, i) => { metres += Math.hypot((b[0] - path[i][0]) * mx, (b[1] - path[i][1]) * mz); });
    // Short side branches go unnamed to keep the picture readable
    if (spot && metres > 320) details.push(addName(wet ? 'Nalah' : 'Dry nalah', spot[0], spot[1], wet ? '#bef264' : '#fcd9a0', 0.02, 25));
  }
  for (const ref of ['NH61', 'SH46']) {
    const spot = middle(data.roads.filter(r => r[2] === ref)
      .map(r => r[1].filter(([lon, lat]) => Math.abs(lon - lon0) < (dtm.east - dtm.west) * 0.4 && Math.abs(lat - lat0) < (dtm.north - dtm.south) * 0.4))
      .filter(path => path.length > 1));
    if (spot) addName(ref.replace(/(\D+)/, '$1 '), spot[0], spot[1], '#fde047', 0.022, 30);
  }
  const damSpot = middle(data.dams);
  if (damSpot) addName('Pimpalgaon Joge Dam', damSpot[0], damSpot[1], '#ffffff', 0.034, 75);
  if (gate) {
    const [x, z] = [gate.x + gate.dx * GATE.reach, gate.z + gate.dz * GATE.reach];
    details.push(addName('River outlet (Pushpawati)', lon0 + x / mx, lat0 - z / mz, '#a5f3fc', 0.022, 30));
  }
  const seen = new Set<string>();
  for (const [text, lon, lat] of data.places) {
    if (!seen.has(text)) addName(text, lon, lat, '#ffffff', 0.028, 70);
    seen.add(text);
  }
  // Towns beyond the model: a sign on the edge of the ground, on the side where each lies
  for (const [text, lon, lat] of data.neighbours) {
    const [east, north] = [(lon - lon0) * mx, (lat - lat0) * mz];
    const reach = Math.min(
      ((east > 0 ? dtm.east - lon0 : lon0 - dtm.west) * mx) / Math.abs(east),
      ((north > 0 ? dtm.north - lat0 : lat0 - dtm.south) * mz) / Math.abs(north), 1) * 0.93;
    const km = Math.round(Math.hypot(east, north) / 1000);
    addName(`To ${text} · ${km} km`, lon0 + (lon - lon0) * reach, lat0 + (lat - lat0) * reach, '#fbbf24', 0.024, 70);
  }

  // Bigger names take their place first
  const ranked = [...anchored].sort((a, b) => b.sprite.scale.y - a.sprite.scale.y);

  // Outline of the supplied box
  const outline: Path = [[box.west, box.north], [box.east, box.north], [box.east, box.south], [box.west, box.south], [box.west, box.north]];
  const edge: Path = outline.slice(1).flatMap((b, i) => {
    const a = outline[i];
    return Array.from({ length: 101 }, (_, k): [number, number] => [a[0] + (b[0] - a[0]) * (k / 100), a[1] + (b[1] - a[1]) * (k / 100)]);
  });
  const edgeGeometry = new THREE.BufferGeometry().setFromPoints(edge.map(() => new THREE.Vector3()));
  scene.add(new THREE.Line(edgeGeometry, new THREE.LineBasicMaterial({ color: 0xfbbf24 })));

  // The river beyond the detailed area: a blue line while it flows
  const downstreamPoints: [number, number][] = data.river.flatMap(line => line.slice(1).flatMap((b, i) => {
    const a = line[i];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const beyondBox = !inBounds(mid[0], mid[1]) && onGround(mid[0], mid[1]) && mid[0] > box.west;
    return beyondBox ? [a, b] : [];
  }));
  const downstreamGeometry = new THREE.BufferGeometry().setFromPoints(downstreamPoints.map(() => new THREE.Vector3()));
  const downstreamLine = new THREE.LineSegments(downstreamGeometry, new THREE.LineBasicMaterial({ color: 0x2f9be0 }));
  downstreamLine.visible = false;
  scene.add(downstreamLine);

  const placeLines = () => {
    const bed = downstreamGeometry.attributes.position;
    downstreamPoints.forEach(([lon, lat], i) => bed.setXYZ(i, X(lon), farGround(lon, lat) * stretch + 6, Z(lat)));
    bed.needsUpdate = true;
    downstreamGeometry.computeBoundingSphere();
    const pos = edgeGeometry.attributes.position;
    edge.forEach(([lon, lat], i) => pos.setXYZ(i, X(lon), ground(lon, lat) * stretch + 4, Z(lat)));
    pos.needsUpdate = true;
    edgeGeometry.computeBoundingSphere();
    for (const n of anchored) n.sprite.position.set(X(n.lon), ground(n.lon, n.lat) * stretch + n.lift, Z(n.lat));
  };
  placeLines();

  // ── Mouse: what is under the pointer, click a name to go there, double-click to move in ──
  const canvas = renderer.domElement;
  const GRID = 60;
  const keyOf = (x: number, z: number) => `${Math.floor(x / GRID)},${Math.floor(z / GRID)}`;
  const file = <T,>(grid: Map<string, T[]>, key: string, item: T) => {
    const list = grid.get(key);
    if (list) list.push(item);
    else grid.set(key, [item]);
  };
  const nearby = <T,>(grid: Map<string, T[]>, x: number, z: number): T[] => [-1, 0, 1].flatMap(i =>
    [-1, 0, 1].flatMap(j => grid.get(keyOf(x + i * GRID, z + j * GRID)) ?? []));

  interface Piece { ax: number; az: number; bx: number; bz: number; kind: string; name: string }
  const roadGrid = new Map<string, Piece[]>();
  for (const [kind, path, name] of data.roads) {
    path.slice(1).forEach((b, i) => {
      const a = path[i];
      const piece = { ax: X(a[0]), az: Z(a[1]), bx: X(b[0]), bz: Z(b[1]), kind, name };
      const steps = Math.max(1, Math.ceil(Math.hypot(piece.bx - piece.ax, piece.bz - piece.az) / (GRID / 2)));
      const keys = new Set(Array.from({ length: steps + 1 }, (_, k) =>
        keyOf(piece.ax + (piece.bx - piece.ax) * (k / steps), piece.az + (piece.bz - piece.az) * (k / steps))));
      for (const key of keys) file(roadGrid, key, piece);
    });
  }
  const houseGrid = new Map<string, [number, number][][]>();
  for (const ring of data.buildings) file(houseGrid, keyOf(X(ring[0][0]), Z(ring[0][1])), ring.map(([lon, lat]): [number, number] => [X(lon), Z(lat)]));
  const inRing = (ring: [number, number][], x: number, z: number) => ring.reduce((inside, [ax, az], i) => {
    const [bx, bz] = ring[(i + 1) % ring.length];
    return (az > z) !== (bz > z) && x < ax + ((bx - ax) * (z - az)) / (bz - az) ? !inside : inside;
  }, false);
  const fromSegment = (x: number, z: number, ax: number, az: number, bx: number, bz: number) => {
    const t = THREE.MathUtils.clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2 || 1), 0, 1);
    return Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t);
  };
  const damSegments = data.dams.flatMap(path => path.slice(1).map((b, i) => [X(path[i][0]), Z(path[i][1]), X(b[0]), Z(b[1])] as const));
  const riverStart = Math.min(...reaches.filter(run => run[0].kind === RIVER).map(run => run[0].along));

  /** Ground height (m above the lowest point) anywhere on the map */
  const surface = (x: number, z: number) => {
    const lon = lon0 + x / mx;
    const lat = lat0 - z / mz;
    return inBounds(lon, lat) ? carved(lon, lat) : onGround(lon, lat) ? ground(lon, lat) : beyond(lon, lat);
  };
  const raycaster = new THREE.Raycaster();
  const spot = new THREE.Vector3();
  /** Where the pointer's line of sight meets the ground: walked, as the ground mesh is too big to test */
  const groundUnder = (px: number, py: number): THREE.Vector3 | null => {
    raycaster.setFromCamera(new THREE.Vector2((px / host.clientWidth) * 2 - 1, 1 - (py / host.clientHeight) * 2), camera);
    const { ray } = raycaster;
    let [last, t] = [0, 0];
    while (t < 60000) {
      ray.at(t, spot);
      const above = spot.y - surface(spot.x, spot.z) * stretch;
      if (above <= 0) {
        for (let i = 0; i < 16; i++) {
          const mid = (last + t) / 2;
          ray.at(mid, spot);
          if (spot.y > surface(spot.x, spot.z) * stretch) last = mid;
          else t = mid;
        }
        return ray.at(t, new THREE.Vector3());
      }
      last = t;
      t += THREE.MathUtils.clamp(above * 0.3, 2, 250);
    }
    return null;
  };

  /** Title and detail lines for a point on the ground */
  const describe = (p: THREE.Vector3): string[] => {
    const { x, z } = p;
    const lon = lon0 + x / mx;
    const lat = lat0 - z / mz;
    const height = `${Math.round(surface(x, z) + floor)} m above sea level`;
    let channel: Reach | undefined;
    let least = Infinity;
    for (const r of around(x, z)) {
      const d = Math.hypot(r.x - x, r.z - z);
      // The canal's banks reach further out than its cut
      if (d < Math.min(least, r.kind === CANAL ? 14 : r.kind.bank)) [channel, least] = [r, d];
    }
    if (houses.visible && nearby(houseGrid, x, z).some(ring => inRing(ring, x, z))) return ['House', height];
    if (atGate(x, z) && fromGate(x, z).down < GATE.reach - 10) return ['Dam gates (river outlet)', `Crest ${CREST_M} m above sea level`];
    if (damSegments.some(([ax, az, bx, bz]) => fromSegment(x, z, ax, az, bx, bz) < 30)) {
      return ['Pimpalgaon Joge Dam', `Crest ${CREST_M} m above sea level`];
    }
    if (Math.hypot(x - X(TOWER[0]), z - Z(TOWER[1])) < 9) return ['Intake tower', 'Seen on satellite imagery'];
    const [wx, wz] = [X(WEIR[0][0]), Z(WEIR[0][1])];
    if (fromSegment(x, z, wx, wz, X(WEIR[1][0]), Z(WEIR[1][1])) < 6) return ['Weir', 'Seen on satellite imagery'];
    if (inside(POOL, lon, lat)) return ['Weir pool', 'Seen on satellite imagery, no live data'];
    // Before roads: the tracks on the canal banks are part of the canal
    if (channel?.kind === CANAL) return ['Canal', 'No live data', height];
    if (roads.visible) {
      const road = nearby(roadGrid, x, z).find(r => fromSegment(x, z, r.ax, r.az, r.bx, r.bz) < (ROAD_WIDTH[r.kind] ?? 2.5) / 2 + 3);
      if (road) {
        const type = road.kind === 'trunk' || road.kind === 'primary' ? 'Highway' : road.kind === 'track' ? 'Farm track' : 'Road';
        return [road.name ? road.name.replace(/^(NH|SH)(\d)/, '$1 $2') : type, road.name ? type : height];
      }
    }
    if (channel) {
      if (channel.kind === RIVER) {
        const km = Math.max(0, channel.along - riverStart) / 1000;
        return ['Pushpawati River', `${km.toFixed(2)} km downstream of the dam`,
          river ? `${shownRelease > 0.5 ? 'Simulated release' : 'Live estimate'}: ${river.depth.toFixed(2)} m deep, ${(river.half * 2).toFixed(1)} m wide` : 'No live water to show'];
      }
      return [channel.dry ? 'Dry nalah' : 'Nalah', 'No live data', height];
    }
    if (inside(SPILLWAY, lon, lat)) return ['Spillway channel', 'Rock bed, seen on satellite imagery'];
    if (underReservoir(lon, lat)) return ['Reservoir', 'Lake bed is estimated, not surveyed'];
    return ['Ground', height];
  };

  /** The name plate under the pointer (plates keep a fixed size on screen) */
  const projected = new THREE.Vector3();
  const plateUnit = () => host.clientHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));

  /** Keeps every name plate clear of the others, the panels and the screen edge: moved up or down, else hidden */
  let panels: DOMRect[] = [];
  const declutter = () => {
    if (frames % 10 === 1) {
      const frame = host.getBoundingClientRect();
      panels = Array.from(host.parentElement!.querySelectorAll('.pr-info, .pr-back, .pr-zoom, .pr-gates, .pr-map, .pr-cams, .pr-credit'),
        el => el.getBoundingClientRect()).filter(r => r.width)
        .map(r => new DOMRect(r.x - frame.x, r.y - frame.y, r.width, r.height));
    }
    const unit = plateUnit();
    const taken = [...panels];
    const [wide, high] = [host.clientWidth, host.clientHeight];
    for (const { sprite } of ranked) {
      if (!sprite.visible) continue;
      projected.copy(sprite.position).project(camera);
      if (projected.z >= 1) continue;
      const [w, h] = [sprite.scale.x * unit, sprite.scale.y * unit];
      const [cx, cy] = [((projected.x + 1) / 2) * wide, ((1 - projected.y) / 2) * high];
      let placed = false;
      // Where it belongs, then just above, then just below
      for (const shift of [0.5, -0.65, 1.65]) {
        const spot = new DOMRect(cx - w / 2, cy + (shift - 1) * h, w, h);
        if (spot.left < 0 || spot.top < 0 || spot.right > wide || spot.bottom > high) continue;
        if (taken.some(r => spot.left < r.right + 3 && spot.right > r.left - 3 && spot.top < r.bottom + 3 && spot.bottom > r.top - 3)) continue;
        sprite.center.y = shift;
        taken.push(spot);
        placed = true;
        break;
      }
      sprite.visible = placed;
    }
  };

  const plateAt = (px: number, py: number) => {
    if (!names.visible) return undefined;
    const unit = plateUnit();
    return anchored.find(({ sprite }) => {
      if (!sprite.visible) return false;
      projected.copy(sprite.position).project(camera);
      return projected.z < 1
        && Math.abs(px - ((projected.x + 1) / 2) * host.clientWidth) < (sprite.scale.x * unit) / 2
        && Math.abs(py - ((1 - projected.y) / 2) * host.clientHeight - (sprite.center.y - 0.5) * sprite.scale.y * unit) < (sprite.scale.y * unit) / 2;
    });
  };

  /** Is the pointer on the dam itself: the embankment or the gated section, and not behind a hill? */
  const onDam = (px: number, py: number) => {
    raycaster.setFromCamera(new THREE.Vector2((px / host.clientWidth) * 2 - 1, 1 - (py / host.clientHeight) * 2), camera);
    const targets = structure.visible ? [damGroup, structure] : [damGroup];
    const hit = raycaster.intersectObjects(targets, true)[0];
    if (!hit) return false;
    const land = groundUnder(px, py);
    return !land || hit.distance < camera.position.distanceTo(land) + 15;
  };

  // Smooth travel to a point, abandoned the moment the user takes over
  let flight: { from: THREE.Vector3; to: THREE.Vector3; offset: THREE.Vector3; end: THREE.Vector3; start: number } | null = null;
  const flyTo = (to: THREE.Vector3, distance: number) => {
    const offset = camera.position.clone().sub(controls.target);
    flight = { from: controls.target.clone(), to, offset, end: offset.clone().setLength(distance), start: performance.now() };
  };
  const stopFlight = () => { flight = null; };
  const focus = (which: Spot) => {
    if (!gate) return;
    const crest = (CREST_M - floor) * stretch;
    /** A point so far downstream of the gates, across the dam from them, and above or below the crest */
    const at = (down: number, across: number, up: number) => new THREE.Vector3(
      gate.x + gate.dx * down + gate.dz * across, crest + up, gate.z + gate.dz * down - gate.dx * across);
    const [eye, target] = {
      panorama: [at(430, 210, 230), at(40, 0, -30)],
      spillway: [at(235, 55, 45), at(30, 0, -25)],
      crest: [at(45, 210, 60), at(0, 0, -5)],
      river: [at(-190, 40, 170), at(260, 0, -40)],
      reservoir: [at(-520, -130, 180), at(10, 0, -10)]
    }[which];
    flight = {
      from: controls.target.clone(), to: target, offset: camera.position.clone().sub(controls.target),
      end: eye.sub(target), start: performance.now()
    };
  };
  const zoom = (factor: number) => {
    const distance = camera.position.distanceTo(controls.target);
    flyTo(controls.target.clone(), THREE.MathUtils.clamp(distance * factor, controls.minDistance, controls.maxDistance));
  };

  const pointer = { x: 0, y: 0, inside: false, dirty: false };
  let press: { x: number; y: number } | null = null;
  const place = (e: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    pointer.x = e.clientX - box.left;
    pointer.y = e.clientY - box.top;
    pointer.inside = pointer.dirty = true;
  };
  const onMove = (e: PointerEvent) => place(e);
  const onDown = (e: PointerEvent) => {
    stopFlight();
    place(e);
    press = { x: e.clientX, y: e.clientY };
    canvas.style.cursor = 'grabbing';
    tip.style.display = 'none';
  };
  const onUp = (e: PointerEvent) => {
    place(e);
    const clicked = press && e.button === 0 && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5;
    press = null;
    if (!clicked) return;
    const hit = plateAt(pointer.x, pointer.y);
    if (!hit && onDam(pointer.x, pointer.y)) {
      tip.style.display = 'none';
      openDam();
      return;
    }
    if (hit) flyTo(new THREE.Vector3(X(hit.lon), surface(X(hit.lon), Z(hit.lat)) * stretch, Z(hit.lat)), 700);
  };
  const onDouble = (e: MouseEvent) => {
    place(e);
    if (plateAt(pointer.x, pointer.y) || onDam(pointer.x, pointer.y)) return;
    const p = groundUnder(pointer.x, pointer.y);
    if (p) flyTo(p, Math.max(180, camera.position.distanceTo(p) * 0.45));
  };
  const onLeave = () => { pointer.inside = false; press = null; tip.style.display = 'none'; };
  const onWheel = () => { stopFlight(); pointer.dirty = true; };

  const hover = () => {
    pointer.dirty = false;
    if (!pointer.inside || press) return;
    const hit = plateAt(pointer.x, pointer.y);
    const dam = !hit && onDam(pointer.x, pointer.y);
    canvas.style.cursor = hit || dam ? 'pointer' : 'grab';
    const p = hit || dam ? null : groundUnder(pointer.x, pointer.y);
    const lines = hit ? [hit.text, 'Click to go there']
      : dam ? ['Pimpalgaon Joge Dam', 'Click to operate the gates']
        : p ? describe(p) : null;
    if (!lines) { tip.style.display = 'none'; return; }
    tip.replaceChildren(...lines.map((text, i) => {
      const row = document.createElement(i ? 'span' : 'strong');
      row.textContent = text;
      return row;
    }));
    tip.style.display = 'flex';
    // Kept inside the window, beside the pointer
    const left = pointer.x + 16 + tip.offsetWidth > host.clientWidth ? pointer.x - tip.offsetWidth - 12 : pointer.x + 16;
    const top = pointer.y + 18 + tip.offsetHeight > host.clientHeight ? pointer.y - tip.offsetHeight - 10 : pointer.y + 18;
    tip.style.transform = `translate(${left}px, ${top}px)`;
  };

  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('dblclick', onDouble);
  canvas.addEventListener('wheel', onWheel, { passive: true });

  const view = (which: 'angle' | 'top' | 'area') => {
    stopFlight();
    const y = ground(lon0, lat0) * stretch;
    controls.target.set(0, y, 0);
    if (which === 'top') camera.position.set(0, y + 2900, 1);
    else if (which === 'area') {
      // The landing view's camera: low and wide over the lake from the west, looking to the dam
      const [x, z] = [X(basin.centre[0]), Z(basin.centre[1])];
      controls.target.set(x, lakeHeight * stretch, z);
      camera.position.set(x - 3900, lakeHeight * stretch + 1100, z + 2600);
    }
    else {
      // From the south-east, looking up the river to the dam and hills
      controls.target.set(-150, y, -150);
      camera.position.set(900, y + 620, 1250);
    }
    controls.update();
  };
  view('angle');

  const resize = new ResizeObserver(() => {
    camera.aspect = host.clientWidth / Math.max(1, host.clientHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth, host.clientHeight);
  });
  resize.observe(host);
  // Rain falls in a box that stays around the point being looked at
  const DROPS = 6000;
  const seeds = Float32Array.from({ length: DROPS * 3 }, Math.random);
  const drops = new Float32Array(DROPS * 6);
  const rainGeometry = new THREE.BufferGeometry();
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(drops, 3).setUsage(THREE.DynamicDrawUsage));
  const rain = new THREE.LineSegments(rainGeometry,
    new THREE.LineBasicMaterial({ color: 0x5b7c99, transparent: true, opacity: 0.55, depthWrite: false }));
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);
  let rainRate = 0;
  let fallen = 0;
  const pour = (dt: number, distance: number) => {
    if (!rain.visible) return;
    const reach = THREE.MathUtils.clamp(distance, 250, 3000);
    const count = Math.min(DROPS, Math.round(900 + rainRate * 130));
    const [length, { target }] = [reach * 0.025, controls];
    fallen = (fallen + dt * (0.7 + rainRate / 90)) % 1;
    for (let i = 0; i < count; i++) {
      const x = target.x + (seeds[i * 3] - 0.5) * reach * 1.6;
      const z = target.z + (seeds[i * 3 + 2] - 0.5) * reach * 1.6;
      const y = target.y + ((seeds[i * 3 + 1] - fallen + 1) % 1) * reach * 0.6;
      drops.set([x, y, z, x, y + length, z], i * 6);
    }
    rainGeometry.setDrawRange(0, count * 2);
    rainGeometry.attributes.position.needsUpdate = true;
  };

  let frames = 0;
  const clock = new THREE.Clock();
  /** The river carries the live flow plus whatever the gates have released */
  const fillRiver = () => {
    const q = eventQ ?? (liveQ ?? 0) + shownRelease;
    if (Math.abs(q - drawnQ) < Math.max(0.005, drawnQ * 0.02)) return;
    drawnQ = q;
    river = q >= FLOWING_Q ? waterFor(q) : null;
    downstreamLine.visible = !!river;
    placeWater();
    drawFlood(q);
  };

  // Water over the banks: worked out from the terrain, redrawn as the flow changes
  let floodFor: ((q: number) => Flood) | null = null;
  const floodModel = () => {
    if (floodFor) return floodFor;
    const run = reaches.filter(r => r[0].kind === RIVER).flat().sort((a, b) => a.along - b.along);
    floodFor = buildFlood({
      height: (x, z) => carved(lon0 + x / mx, lat0 - z / mz),
      allowed: (x, z) => inBounds(lon0 + x / mx, lat0 - z / mz) && x / mx + lon0 > damLon(lat0 - z / mz),
      stations: run.filter((_, i) => i % 8 === 0).map(r => ({ x: r.x, z: r.z, bed: r.level - RIVER.depth })),
      bounds: { x0: X(box.west), x1: X(box.east), z0: Z(box.north), z1: Z(box.south) },
      houses: data.buildings.map(ring => [
        ring.reduce((v, p) => v + X(p[0]), 0) / ring.length, ring.reduce((v, p) => v + Z(p[1]), 0) / ring.length
      ]),
      roads: data.roads.map(([, path]) => path.map(([lon, lat]) => [X(lon), Z(lat)])),
      places: data.places.map(([name, lon, lat]) => ({ name, x: X(lon), z: Z(lat) })),
      channel: RIVER.bank
    });
    return floodFor;
  };
  const floodMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.68, depthWrite: false, side: THREE.DoubleSide
  }));
  const floodMarks = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({
    color: 0xef4444, size: 7, sizeAttenuation: false, depthTest: false
  }));
  floodMesh.frustumCulled = floodMarks.frustumCulled = false;
  scene.add(floodMesh, floodMarks);
  let flood: Flood | null = null;
  const placeFlood = () => {
    const position: number[] = [];
    const colour: number[] = [];
    const [shallow, middling, deep] = [new THREE.Color(0x7dd3fc), new THREE.Color(0x2563eb), new THREE.Color(0x312e81)];
    for (const c of flood?.cells ?? []) {
      const y = c.level * stretch + 0.3;
      const tone = c.depth < 0.5 ? shallow : c.depth < 1.5 ? middling : deep;
      for (const [dx, dz] of [[-4, -4], [-4, 4], [4, 4], [-4, -4], [4, 4], [4, -4]]) {
        position.push(c.x + dx, y, c.z + dz);
        colour.push(tone.r, tone.g, tone.b);
      }
    }
    floodMesh.geometry.dispose();
    floodMesh.geometry = new THREE.BufferGeometry();
    floodMesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    floodMesh.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colour, 3));
    floodMarks.geometry.dispose();
    floodMarks.geometry = new THREE.BufferGeometry();
    floodMarks.geometry.setAttribute('position', new THREE.Float32BufferAttribute(
      (flood?.wetHouses ?? []).flatMap(([x, z, level]) => [x, level * stretch + 8, z]), 3));
  };
  /** Below this the channel holds the river, so there is nothing to work out */
  const drawFlood = (q: number) => {
    if (q < 15 && !flood) return;
    flood = q < 15 ? null : floodModel()(q);
    placeFlood();
    onImpact(flood?.impact ?? null);
  };
  const frame = () => {
    const dt = Math.min(0.1, clock.getDelta());
    gatesWork.tick(dt);
    foam?.tick(dt, gateFlows);
    // A release builds up and dies away over a few seconds
    shownRelease += (releaseQ - shownRelease) * Math.min(1, dt * 0.45);
    if (Math.abs(releaseQ - shownRelease) < 0.05) shownRelease = releaseQ;
    fillRiver();
    // Current runs downstream, away from the dam
    flow.offset.y = (flow.offset.y - dt * (river ? Math.min(0.7, river.speed * 0.5) : 0)) % 1;
    if (flight) {
      const k = THREE.MathUtils.smootherstep((performance.now() - flight.start) / 900, 0, 1);
      controls.target.lerpVectors(flight.from, flight.to, k);
      camera.position.lerpVectors(flight.offset, flight.end, k).add(controls.target);
      pointer.dirty = true;
      if (k >= 1) flight = null;
    }
    controls.update();
    // Zooming toward the cursor must never carry the view under the ground or off the map
    const { target } = controls;
    target.x = THREE.MathUtils.clamp(target.x, X(dtm.west), X(dtm.east));
    target.z = THREE.MathUtils.clamp(target.z, Z(dtm.north), Z(dtm.south));
    const heightAt = (p: THREE.Vector3) => carved(lon0 + p.x / mx, lat0 - p.z / mz) * stretch;
    target.y = THREE.MathUtils.clamp(target.y, heightAt(target), heightAt(target) + 60);
    camera.position.y = Math.max(camera.position.y, heightAt(camera.position) + 25);
    camera.lookAt(target);
    const distance = camera.position.distanceTo(target);
    // Zoomed out, the view stays steeper so the screen is all map, and the haze moves back
    controls.maxPolarAngle = THREE.MathUtils.lerp(Math.PI / 2.08, 1.4, THREE.MathUtils.smoothstep(distance, 1800, 6000));
    haze.near = Math.max(6000, distance * 1.4);
    haze.far = haze.near + 24000;
    lakeMaterial.uniforms.time.value += dt;
    pour(dt, distance);
    frames++;
    const far = distance > 4000;
    for (const { sprite } of anchored) sprite.visible = true;
    for (const sprite of details) sprite.visible = !far;
    if (farRiver) farRiver.visible = far;
    camera.updateMatrixWorld();
    declutter();
    if (pointer.dirty) hover();
    renderer.render(scene, camera);
  };
  renderer.setAnimationLoop(frame);

  return {
    setStretch: value => {
      stretch = value;
      for (const s of sheets) {
        const pos = s.geometry.attributes.position;
        s.heights.forEach((h, i) => pos.setY(i, h * stretch - s.drops[i]));
        pos.needsUpdate = true;
        s.geometry.computeVertexNormals();
        s.geometry.computeBoundingSphere();
      }
      placeHouses();
      placeTrees();
      placeDam();
      works.place(stretch);
      structure.userData.place?.();
      placeWater();
      placeCanal();
      placeRoads();
      placeLines();
      placeFlood();
      placeLake();
    },
    setShown: (layer, on) => { ({ houses, roads, trees, names })[layer].visible = on; },
    setPhoto: on => { for (const s of sheets) s.mesh.material = s.looks[on ? 1 : 0]; },
    view,
    zoom,
    focus,
    setEvent: q => {
      // Back to the live picture at once, rather than draining down from the run's figure
      if (q === null && eventQ !== null) { shownRelease = 0; drawnQ = -1; }
      eventQ = q;
    },
    impactFor: q => floodModel()(q).impact,
    setRain: mmH => {
      rainRate = mmH;
      rain.visible = mmH > 0;
    },
    setDusk: on => {
      scene.background = on ? new THREE.Color(0x162235) : skyTexture;
      haze.color.setHex(on ? 0x162235 : SKY);
      sun.color.setHex(on ? 0xfb923c : 0xfff7ed);
      sun.intensity = on ? 0.75 : 1.35;
      ambient.intensity = on ? 0.3 : 0.75;
      hemisphere.intensity = on ? 0.4 : 0.9;
      lakeMaterial.uniforms.light.value = on ? 0.45 : 1;
      // The satellite photo takes no light of its own
      for (const s of sheets) (s.looks[1] as THREE.MeshBasicMaterial).color.setScalar(on ? 0.4 : 1);
    },
    radarView: () => ({
      lon: lon0 + controls.target.x / mx, lat: lat0 - controls.target.z / mz,
      camLon: lon0 + camera.position.x / mx, camLat: lat0 - camera.position.z / mz
    }),
    setRiver: q => {
      liveQ = q;
      drawnQ = -1;
      fillRiver();
    },
    setLevel: level => { lakeHeight = level - floor; placeLake(); },
    setGates: (openings, discharges) => {
      gateFlows = discharges;
      releaseQ = discharges.reduce((a, b) => a + b, 0);
      gatesWork.setHydraulicOverrides(Object.fromEntries(openings.map((openingPct, i) =>
        [`spillway_gate_${i + 1}`, { q_m3s: discharges[i], opening_m: 0, openingPct }])));
    },
    dispose: () => {
      disposed = true;
      resize.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dblclick', onDouble);
      canvas.removeEventListener('wheel', onWheel);
      renderer.setAnimationLoop(null);
      controls.dispose();
      scene.traverse(object => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        for (const material of [mesh.material].flat().filter(Boolean)) {
          (material as THREE.MeshBasicMaterial).map?.dispose();
          material.dispose();
        }
      });
      // The unused of each ground sheet's two looks is not on the mesh
      for (const s of sheets) for (const look of s.looks) {
        (look as THREE.MeshBasicMaterial).map?.dispose();
        look.dispose();
      }
      skyTexture.dispose();
      stillWater.dispose();
      gatesWork.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    }
  };
}

/** Full-screen 3D view of the Pushpawati River stretch below the dam. */
export const PushpawatiRiverView: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [damOpen, setDamOpen] = useState(false);
  const [released, setReleased] = useState(0);
  const [gates, setGates] = useState<number[]>(() => Array(NUM_GATES).fill(0));
  const [rate, setRate] = useState(20);
  const [duration, setDuration] = useState(() => DURATIONS.indexOf(6 * 60));
  const [speed, setSpeed] = useState(5);
  const [playing, setPlaying] = useState(false);
  /** Minute of the rain run being shown; null while no run is on */
  const [minute, setMinute] = useState<number | null>(null);
  /** Reservoir level on the open gate panel */
  const [panelLevel, setPanelLevel] = useState<number | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [bulletin, setBulletin] = useState<Bulletin | null>(null);
  const [dusk, setDusk] = useState(false);
  const [spot, setSpot] = useState<Spot | 'area' | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const [status, setStatus] = useState('Building the 3D river model…');
  const [counts, setCounts] = useState<{ houses: number } | null>(null);
  const [shown, setShown] = useState({ houses: true, roads: true, trees: true, names: true });
  const [photoOn, setPhotoOn] = useState(false);
  const [stretch, setStretch] = useState(2);
  const [box, setBox] = useState<Box | null>(null);
  const [live, setLive] = useState<Live | null>(null);

  // Ask the live feeds on opening, every few minutes after, and when the tab is shown again
  useEffect(() => {
    if (!box) return;
    let cancelled = false;
    const check = () => readLive(box).then(next => { if (!cancelled) setLive(next); });
    const onShow = () => { if (!document.hidden) check(); };
    check();
    const timer = window.setInterval(check, REFRESH_MS);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [box]);

  const q = live?.q ?? null;
  const flowing = q !== null && q >= FLOWING_Q;
  const river = flowing ? waterFor(q) : null;

  useEffect(() => {
    sceneRef.current?.setRiver(q);
  }, [q, counts]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/pushpawati-river.json');
      if (!res.ok) throw new Error('River data is missing (pushpawati-river.json).');
      const data = (await res.json()) as RiverData;
      const [basin, near, far, outer, mask, outerMask] = await Promise.all([
        loadBasin(),
        satellite(data.box, 18), satellite(data.dtm, 15), satellite(data.outer, 13),
        loadImage(`data:image/png;base64,${data.water.png}`), loadImage(`data:image/png;base64,${data.outer.water.png}`)
      ]);
      if (cancelled || !hostRef.current || !tipRef.current) return;
      data.river = snapRiver(data, near);
      const model = {
        near: paintMap(stylise(near), data.box, data, mask),
        far: paintMap(stylise(far), data.dtm, data, mask),
        outer: paintMap(stylise(outer), data.outer, data, outerMask, data.outer.water)
      };
      sceneRef.current = buildScene(hostRef.current, tipRef.current, data, { near, far, outer }, model, mask, () => setDamOpen(true), setImpact, basin);
      setCounts({ houses: data.buildings.length });
      setBox(data.box);
      setStatus('');
    })().catch(err => {
      console.error('[pushpawati]', err);
      if (!cancelled) setStatus(err instanceof Error ? err.message : 'Could not open the river view.');
    });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [onClose]);

  // Opening the gate controls brings the gates into view
  useEffect(() => {
    if (!damOpen) return;
    sceneRef.current?.focus('spillway');
    setSpot('spillway');
  }, [damOpen]);

  useEffect(() => watchBulletin(setBulletin), []);
  const capacity = bulletin?.designedLive_mcm ?? 110.15;
  /** Land draining straight into this stretch: the mapped box */
  const localKm2 = box
    ? ((box.north - box.south) * 110.574) * ((box.east - box.west) * 111.32 * Math.cos((box.south * Math.PI) / 180))
    : 0;
  const base = q ?? 0;
  const steps = useMemo(() => bulletin && box
    ? rainRun({ rate, minutes: DURATIONS[duration], start: bulletin.todayLive_mcm, capacity, gates: gates.map(v => v / 100), localKm2 })
    : null, [rate, duration, gates, bulletin, box]);
  const last = steps ? steps.length - 1 : 0;
  const active = minute !== null && steps !== null;
  const step = active ? steps[Math.min(last, Math.floor(minute))] : null;

  // Plays the run: at 1× one minute of it passes each second
  useEffect(() => {
    if (!playing) return;
    let then = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const passed = ((now - then) / 1000) * speed;
      then = now;
      setMinute(m => Math.min(last, (m ?? 0) + passed));
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing, speed, last]);
  useEffect(() => { if (playing && minute !== null && minute >= last) setPlaying(false); }, [playing, minute, last]);

  // What the 3D view shows: the run while one is on, the real rain and river otherwise
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setRain(step ? (step.raining ? rate : 0) : live?.rain?.now ?? 0);
    scene.setEvent(step ? base + step.local + step.release + step.spill : null);
    if (step) {
      const each = gates.map(v => gateDischarge(v / 100, step.level));
      scene.setGates(gates, each);
    } else if (!damOpen) {
      scene.setGates(gates.map(() => 0), gates.map(() => 0));
    }
  }, [step, live, counts, damOpen]);

  const peaks = useMemo<Peaks | null>(() => {
    if (!active || !sceneRef.current) return null;
    const most = (of: (s: RainStep) => number) => steps.reduce((v, s) => Math.max(v, of(s)), 0);
    return {
      rainOnly: sceneRef.current.impactFor(base + most(s => s.local)),
      withDam: sceneRef.current.impactFor(base + most(s => s.local + s.release + s.spill))
    };
  }, [active, steps, base]);

  // The shoreline: the run's level, else the gate panel's, else today's from the WRD bulletin
  const level = step?.level ?? panelLevel ?? (bulletin ? elevationFor(bulletin.todayLive_mcm) : null);
  useEffect(() => { if (level !== null) sceneRef.current?.setLevel(level); }, [level, counts]);

  const play = () => {
    if (!steps) return;
    if (playing) { setPlaying(false); return; }
    setMinute(m => (m === null || m >= last ? 0 : m));
    setPlaying(true);
  };
  const reset = () => { setPlaying(false); setMinute(null); };
  const onGates = useCallback((openings: number[], discharges: number[]) => {
    sceneRef.current?.setGates(openings, discharges);
    setReleased(discharges.reduce((a, b) => a + b, 0));
  }, []);

  const toggle = (layer: keyof typeof shown) => {
    const on = !shown[layer];
    setShown({ ...shown, [layer]: on });
    sceneRef.current?.setShown(layer, on);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2000, background: '#0b1620' }} role="dialog" aria-label="Pushpawati River">
      <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />
      <div ref={tipRef} className="pr-tip" />
      {damOpen && (
        <DamGatesPanel onGates={onGates} onClose={() => { setDamOpen(false); setGates(Array(NUM_GATES).fill(0)); }} gates={gates} setGates={setGates}
          run={step && { live: step.live, released: step.out, seconds: step.t * 60 }} onLevel={setPanelLevel} />
      )}
      {damOpen && (
        <div className="pr-cams">
          {([['panorama', 'Dam panorama'], ['spillway', '5-gate spillway'], ['crest', 'Crest road'], ['reservoir', 'Pushpavati basin'], ['river', 'River']] as const).map(([key, text]) => (
            <button key={key} className="pr-btn" aria-pressed={spot === key} onClick={() => { setSpot(key); sceneRef.current?.focus(key); }}>{text}</button>
          ))}
          <button className="pr-btn" aria-pressed={spot === 'area'} onClick={() => { setSpot('area'); sceneRef.current?.view('area'); }}>Full area</button>
          <button className="pr-btn" onClick={() => { setDusk(!dusk); sceneRef.current?.setDusk(!dusk); }}>{dusk ? 'Day mode' : 'Dusk mode'}</button>
        </div>
      )}
      <KmlRadar
        className={damOpen ? 'pr-map gates' : 'pr-map'}
        getView={() => {
          const view = sceneRef.current?.radarView();
          return view ? { ...view, level: level ?? NaN } : null;
        }}
      />
      <div className="pr-zoom" style={damOpen ? { right: 342, bottom: 72 } : undefined}>
        <button className="pr-btn" title="Zoom in" aria-label="Zoom in" onClick={() => sceneRef.current?.zoom(0.6)}>+</button>
        <button className="pr-btn" title="Zoom out" aria-label="Zoom out" onClick={() => sceneRef.current?.zoom(1.6)}>−</button>
      </div>
      {status && (
        <div role="status" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#cbe4f4', fontSize: 15 }}>
          {status}
        </div>
      )}
      <div className="pr-info" style={{
        position: 'absolute', top: 14, left: 14, padding: 14, width: 272, overflowY: 'auto', borderRadius: 12,
        background: 'rgba(8, 15, 30, 0.9)', border: '1px solid rgba(56, 189, 248, 0.3)',
        display: 'flex', flexDirection: 'column', gap: 10, color: '#e2e8f0', fontSize: 12
      }}>
        <strong style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15 }}>
          <Waves size={16} color="#38bdf8" /> Pushpawati River
        </strong>
        <div role="status" style={{
          display: 'flex', flexDirection: 'column', gap: 3, padding: '8px 10px', borderRadius: 8,
          background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.25)'
        }}>
          <strong style={{ fontSize: 13, color: !live || q === null ? '#fbbf24' : flowing ? '#4ade80' : '#fca5a5' }}>
            {!live ? 'Checking live flow…' : q === null ? 'Live flow not available' : flowing ? '● River flowing' : '○ River not flowing'}
          </strong>
          {q !== null && <span style={{ fontSize: 17, fontWeight: 700 }}>{q.toFixed(2)} m³/s</span>}
          {river && <span>About {Math.round(river.depth * 100)} cm deep, {(river.half * 2).toFixed(1)} m wide</span>}
          {step && <span style={{ color: '#fbbf24', fontWeight: 700 }}>Simulation: view shows {(base + step.local + step.release + step.spill).toFixed(0)} m³/s</span>}
          {!step && released > 0.05 && <span style={{ color: '#fbbf24', fontWeight: 700 }}>Simulation: gates adding {released.toFixed(0)} m³/s to the view</span>}
          <span style={{ color: '#94a3b8', fontSize: 11 }}>
            {live && `Checked ${new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }).format(live.checked)} IST. `}
            GloFAS model estimate, not a gauge. Dam releases are not included. Depth and width are worked out from the flow.
          </span>
        </div>
        <RainCard live={live?.rain ?? null} rate={rate} duration={duration} speed={speed} playing={playing}
          onRate={setRate} onDuration={setDuration} onSpeed={setSpeed} onPlay={play} onReset={reset} onSeek={setMinute}
          gates={gates} onGates={setGates} steps={active ? steps : null} minute={active ? Math.min(last, minute) : null}
          capacity={capacity} base={base} now={impact} peaks={peaks} />
        {([['houses', `Houses${counts ? ` (${counts.houses})` : ''}`], ['roads', 'Roads'], ['trees', 'Trees'], ['names', 'Names']] as const).map(([key, text]) => (
          <label key={key} className="pr-row" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={shown[key]} onChange={() => toggle(key)} /> {text}
          </label>
        ))}
        <label className="pr-row" style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={photoOn} onChange={() => {
            setPhotoOn(!photoOn);
            sceneRef.current?.setPhoto(!photoOn);
          }} /> Satellite photo
        </label>
        <span style={{ color: '#94a3b8', fontSize: 11 }}>The river runs from the dam to the south-east. Canal and nalahs have no live data: their water is drawn still, as mapped. Bed shapes are modelled, not surveyed.</span>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span>Ground height {stretch.toFixed(1)}×</span>
          <input type="range" min={1} max={5} step={0.5} value={stretch} onChange={e => {
            const v = Number(e.target.value);
            setStretch(v);
            sceneRef.current?.setStretch(v);
          }} />
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="pr-btn" title="Look straight down" onClick={() => sceneRef.current?.view('top')}>Top</button>
          <button className="pr-btn" title="Back to the starting view" onClick={() => sceneRef.current?.view('angle')}>Reset</button>
          <button className="pr-btn" title="See the whole area" onClick={() => sceneRef.current?.view('area')}>Area</button>
        </div>
        <span style={{ color: '#94a3b8', fontSize: 11 }}>
          Drag to turn · right-drag to move · wheel to zoom · double-click to move closer · click a name to go there · click the dam to operate its gates · hover for details
        </span>
      </div>
      <button className="pr-btn pr-back" title="Close this view (Esc)" onClick={onClose}>
        ← Back to Digital Twin
      </button>
      <div className="pr-credit" style={{ position: 'absolute', bottom: 6, right: 10, fontSize: 10, color: '#0f172a', background: 'rgba(255,255,255,0.65)', padding: '2px 7px', borderRadius: 4 }}>
        Imagery © Esri, Maxar, Earthstar Geographics · Map © OpenStreetMap, Google Open Buildings · Trees & water ESA WorldCover · Terrain FABDEM, AWS Terrain Tiles
      </div>
    </div>
  );
};
