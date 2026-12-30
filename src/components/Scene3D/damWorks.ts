/* Three things that stand by the dam and are not in the map data, traced from Esri satellite
   imagery: the rock spillway channel, the weir and its pool, and the intake tower with its walkway.
   Outlines and positions come from the picture; heights and depths are not surveyed. */
import * as THREE from 'three';

type Point = [lon: number, lat: number];
/** Traced on a picture spanning 73.8805–73.8855 E, 19.3115–19.3165 N at 932 × 987 pixels */
const at = (x: number, y: number): Point => [73.8805 + (x / 932) * 0.005, 19.3165 - (y / 987) * 0.005];

export const SPILLWAY: Point[] = [
  // outer (north and east) bank, downstream
  [400, 185], [470, 197], [540, 215], [600, 250], [645, 295], [680, 350], [705, 400], [725, 450], [748, 505],
  // across the head of the pool, then back up the inner bank
  [638, 535], [630, 510], [610, 460], [590, 410], [560, 365], [520, 330], [470, 312], [400, 305]
].map(([x, y]) => at(x, y));
export const POOL: Point[] = [[635, 530], [752, 498], [785, 545], [655, 592]].map(([x, y]) => at(x, y));
export const WEIR: [Point, Point] = [at(655, 590), at(783, 543)];
export const TOWER: Point = at(151, 461);
/** Where the walkway meets the dam */
const WALKWAY_FOOT: Point = at(340, 492);

export function inside(ring: Point[], lon: number, lat: number): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a[1] > lat !== b[1] > lat && lon < a[0] + ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1])) within = !within;
  }
  return within;
}

/** Metres from a point to the ring's edge, for one inside it; -1 outside */
export function depthInside(ring: Point[], lon: number, lat: number, mx: number, mz: number): number {
  if (!inside(ring, lon, lat)) return -1;
  let least = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = [(ring[j][0] - lon) * mx, (ring[j][1] - lat) * mz];
    const [dx, dz] = [(ring[i][0] - ring[j][0]) * mx, (ring[i][1] - ring[j][1]) * mz];
    const t = THREE.MathUtils.clamp(-(ax * dx + az * dz) / (dx * dx + dz * dz || 1), 0, 1);
    least = Math.min(least, Math.hypot(ax + dx * t, az + dz * t));
  }
  return least;
}

/** The bare rock of the spillway channel, painted on a ground picture */
export function paintSpillway(ink: CanvasRenderingContext2D, onCanvas: (lon: number, lat: number) => [number, number], metre: number) {
  const corners = SPILLWAY.map(p => onCanvas(...p));
  const xs = corners.map(p => p[0]);
  const ys = corners.map(p => p[1]);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top];
  ink.save();
  ink.beginPath();
  corners.forEach(([x, y], i) => ink[i ? 'lineTo' : 'moveTo'](x, y));
  ink.closePath();
  ink.fillStyle = '#8a897f';
  ink.fill();
  ink.clip();
  let seed = 17;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tones = ['#a7a698', '#76766e', '#b6b3a3', '#64665f', '#98968a'];
  const count = Math.min(5000, Math.ceil((width * height) / (metre * metre * 14)));
  for (let i = 0; i < count; i++) {
    ink.fillStyle = tones[i % tones.length];
    ink.beginPath();
    ink.ellipse(left + random() * width, top + random() * height, metre * (0.8 + random() * 3), metre * (0.5 + random() * 1.6), 0.6, 0, Math.PI * 2);
    ink.fill();
  }
  // Damp streaks that follow the curve of the channel
  ink.strokeStyle = 'rgba(38, 58, 56, 0.55)';
  ink.lineCap = 'round';
  for (const [wide, points] of [
    [7, [[400, 208], [500, 225], [585, 262], [650, 330], [690, 405], [722, 495]]],
    [3, [[400, 262], [500, 272], [565, 310], [620, 385], [665, 470], [690, 515]]]
  ] as const) {
    ink.lineWidth = Math.max(1, wide * metre);
    ink.beginPath();
    points.forEach(([x, y], i) => ink[i ? 'lineTo' : 'moveTo'](...onCanvas(...at(x, y))));
    ink.stroke();
  }
  ink.restore();
}

export interface DamWorks {
  group: THREE.Group;
  /** Stands everything at the given vertical exaggeration */
  place: (stretch: number) => void;
}

/** Heights are metres in the scene before exaggeration */
export function createDamWorks({ X, Z, ground, crest, poolWater, damLon }: {
  X: (lon: number) => number;
  Z: (lat: number) => number;
  ground: (lon: number, lat: number) => number;
  crest: number;
  poolWater: number;
  damLon: (lat: number) => number;
}): DamWorks {
  const group = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: '#c9c5b8', roughness: 0.9 });
  const roof = new THREE.MeshStandardMaterial({ color: '#8d5a44', roughness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: '#3f4246', roughness: 0.7 });

  // Pool: a level sheet inside its outline
  const shape = new THREE.Shape(POOL.map(([lon, lat]) => new THREE.Vector2(X(lon), -Z(lat))));
  const pool = new THREE.Mesh(
    new THREE.ShapeGeometry(shape),
    new THREE.MeshLambertMaterial({ color: '#35688a', transparent: true, opacity: 0.92 }));
  pool.rotation.x = -Math.PI / 2;

  const box = (material: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  /** A box lying from one point to another: its top at `top`, reaching down to `bottom` */
  const span = (mesh: THREE.Mesh, from: Point, to: Point, width: number, top: number, bottom: number) => {
    const [ax, az, bx, bz] = [X(from[0]), Z(from[1]), X(to[0]), Z(to[1])];
    mesh.scale.set(width, top - bottom, Math.hypot(bx - ax, bz - az));
    mesh.position.set((ax + bx) / 2, (top + bottom) / 2, (az + bz) / 2);
    mesh.rotation.y = Math.atan2(bx - ax, bz - az);
  };

  const weir = box(stone);
  const sill = box(dark);

  const foot: Point = [damLon(WALKWAY_FOOT[1]), WALKWAY_FOOT[1]];
  const deck = box(stone);
  const rails = [box(dark), box(dark)];
  const along = (t: number): Point => [TOWER[0] + (foot[0] - TOWER[0]) * t, TOWER[1] + (foot[1] - TOWER[1]) * t];
  const length = Math.hypot(X(foot[0]) - X(TOWER[0]), Z(foot[1]) - Z(TOWER[1]));
  const count = Math.max(1, Math.floor(length / 22));
  const piers = Array.from({ length: count }, (_, i) => ({ mesh: box(stone), t: (i + 1) / (count + 1) }));

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(5, 5.6, 1, 20), stone);
  const floorRing = new THREE.Mesh(new THREE.CylinderGeometry(6.4, 6.4, 0.8, 20), stone);
  const house = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 4.6, 4.5, 8), stone);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(5.8, 3, 8), roof);
  group.add(pool, weir, sill, deck, ...rails, ...piers.map(p => p.mesh), shaft, floorRing, house, cap);

  const place = (stretch: number) => {
    const water = poolWater * stretch;
    pool.position.y = water;
    span(weir, WEIR[0], WEIR[1], 4, water + 0.9, (poolWater - 4) * stretch);
    span(sill, WEIR[0], WEIR[1], 1.2, water + 1.15, water + 0.9);

    // The walkway is level with the crest road
    const top = crest * stretch + 0.6;
    span(deck, TOWER, foot, 4, top, top - 1);
    rails.forEach((rail, i) => {
      span(rail, TOWER, foot, 0.25, top + 1.4, top + 1.1);
      const side = i ? 1.8 : -1.8;
      rail.position.x += Math.cos(rail.rotation.y) * side;
      rail.position.z -= Math.sin(rail.rotation.y) * side;
    });
    for (const { mesh, t } of piers) {
      const [lon, lat] = along(t);
      const base = ground(lon, lat) * stretch - 2;
      mesh.scale.set(2.2, Math.max(1, top - 1 - base), 2.2);
      mesh.position.set(X(lon), (top - 1 + base) / 2, Z(lat));
    }
    const [tx, tz] = [X(TOWER[0]), Z(TOWER[1])];
    const base = ground(...TOWER) * stretch - 2;
    shaft.scale.y = top - base;
    shaft.position.set(tx, (top + base) / 2, tz);
    floorRing.position.set(tx, top, tz);
    house.position.set(tx, top + 2.6, tz);
    cap.position.set(tx, top + 6.3, tz);
  };
  return { group, place };
}
