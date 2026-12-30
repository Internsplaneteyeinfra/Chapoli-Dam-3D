import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { ReleaseOutlet } from '../../types/osm';
import { displayGroundElevation, elevationToSceneY, nearestCellIndex, verticalDatumOf } from '../../utils/coordinates';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { DamConfig, GateRuntimeState } from '../../simulator/types';
import damConfig from '@dam-config';
import { computeGateDischarge, liftFromOpeningPct, sumDischarge } from '../../simulator/discharge';
import { localVelocity_m_s } from '../../simulator/pool';
import { createSpillwayWater, type SpillwayWaterHandle } from '../../simulator/spillway-water';
import { QHistory } from '../../simulator/qHistory';
import { rowTravelTimes_s, sampleSpillwayRows } from '../../simulator/spillwaySample';

const cfg = damConfig as unknown as DamConfig;
/** Crest length along the OSM dam road — not scaled up to the full 1.8 km earthfill. */
export const SIMULATOR_CREST_M = 160;
export const HIDE_NAME = /wetsheen|forebank|backdrop|BankGrass|BankSoil|Reservoir|Tailwater|Stilling|RiverBed/i;

function nearestCentreline(
  cl: [number, number][],
  x: number,
  z: number
): { i: number; x: number; z: number; tx: number; tz: number } {
  let i = 0;
  let best = Infinity;
  for (let k = 0; k < cl.length; k++) {
    const d = Math.hypot(cl[k][0] - x, cl[k][1] - z);
    if (d < best) {
      best = d;
      i = k;
    }
  }
  const i0 = Math.max(0, i - 1);
  const i1 = Math.min(cl.length - 1, i + 1);
  let tx = cl[i1][0] - cl[i0][0];
  let tz = cl[i1][1] - cl[i0][1];
  const n = Math.hypot(tx, tz) || 1;
  return { i, x: cl[i][0], z: cl[i][1], tx: tx / n, tz: tz / n };
}

export interface CanalAnchor {
  x: number;
  z: number;
  dx: number;
  dz: number;
}

function canalFromOutlets(
  outlets?: ReleaseOutlet[],
  centreline?: [number, number][]
): CanalAnchor | null {
  const canal = outlets?.find((x) => x.kind === 'canal_head');
  const river = outlets?.find((x) => x.kind === 'river_outlet');
  // The gated section sits where the Pushpavati leaves the dam (OSM river start), so the gates
  // discharge straight into the river; the canal head culvert stays at its own OSM location.
  const seat = river ?? canal;
  if (!seat) return null;
  const cl = centreline && centreline.length >= 2 ? nearestCentreline(centreline, seat.x, seat.z) : null;
  const px = cl?.x ?? seat.x;
  const pz = cl?.z ?? seat.z;
  // Point well down the river channel: gives the downstream side of the axis
  const ch = river?.channel;
  const far = ch && ch.length >= 2 ? ch[Math.min(ch.length - 1, 8)] : null;
  let dx: number;
  let dz: number;
  if (cl) {
    const p0x = -cl.tz;
    const p0z = cl.tx;
    const rx = (far?.[0] ?? seat.x) - px;
    const rz = (far?.[1] ?? seat.z) - pz;
    const toward = p0x * rx + p0z * rz >= 0;
    dx = toward ? p0x : -p0x;
    dz = toward ? p0z : -p0z;
  } else if (far) {
    dx = far[0] - seat.x;
    dz = far[1] - seat.z;
  } else if (canal && canal.channel.length >= 2) {
    const [x0, z0] = canal.channel[0];
    const [x1, z1] = canal.channel[Math.min(2, canal.channel.length - 1)];
    dx = x1 - x0;
    dz = z1 - z0;
  } else {
    return { x: seat.x, z: seat.z, dx: 1, dz: 0 };
  }
  const n = Math.hypot(dx, dz) || 1;
  return { x: px, z: pz, dx: dx / n, dz: dz / n };
}

/** Native abutment-to-centre half-span, scaled to scene crest length. */
export function simulatorAbutmentHalfM(): number {
  const n = cfg.gates.length;
  const bay = cfg.gates[0]?.width_m ?? 8;
  const span = n * bay + (n + 1) * cfg.geometry.pierThickness_m;
  const nativeHalf = span / 2 + 13;
  return nativeHalf * (SIMULATOR_CREST_M / Math.max(1, cfg.geometry.crestLength_m));
}

/** Earthfill opening centred on the same road point as the gated dam. */
export function simulatorCrestGap(
  outlets?: ReleaseOutlet[],
  centreline?: [number, number][]
): { x: number; z: number; halfLength_m: number } | null {
  const a = canalFromOutlets(outlets, centreline);
  if (!a) return null;
  return { x: a.x, z: a.z, halfLength_m: Math.max(8, simulatorAbutmentHalfM() - 2) };
}

/** Plain concrete and steel finishes for a mesh of the dam model */
export function dressDamMesh(mesh: THREE.Mesh) {
  const src = mesh.material as THREE.MeshStandardMaterial;
  if (!src || !('color' in src)) return;
  const mat = src.clone();
  mesh.material = mat;
  mat.map = null;
  mat.emissiveMap = null;
  mat.normalMap = null;
  mat.side = THREE.DoubleSide;
  const name = `${mesh.name} ${mesh.parent?.name ?? ''}`;
  if (/Reservoir/i.test(name)) {
    mat.color.set(0x2d7ab8);
    mat.transparent = true;
    mat.opacity = 0.88;
    mat.roughness = 0.32;
    return;
  }
  if (/Tailwater|Stilling/i.test(name)) {
    mat.color.set(0x3a6a62);
    mat.transparent = true;
    mat.opacity = 0.8;
    mat.roughness = 0.28;
    return;
  }
  if (/Gate_|Steel|Guide|Hoist|Rib/i.test(name)) {
    mat.color.set(0xb0b6bc);
    mat.metalness = 0.12;
    mat.roughness = 0.48;
    return;
  }
  if (/Grass|BankGrass/i.test(name)) {
    mat.color.set(0x6a7c5e);
    mat.roughness = 0.95;
    return;
  }
  if (/Soil|Rock|RiverBed/i.test(name)) {
    mat.color.set(0x6e655a);
    mat.roughness = 0.96;
    return;
  }
  if (/Spillway|BaySill|Apron/i.test(name)) {
    mat.color.set(0x9c9890);
    mat.roughness = 0.55;
    return;
  }
  mat.color.set(0xd0ccc4);
  mat.roughness = 0.72;
  mat.metalness = 0;
}

interface BayFx {
  water: SpillwayWaterHandle;
  history: QHistory;
  rowTimes: number[];
}

/** Simulator gated spillway seated where the Pushpavati leaves the dam, with live gate / nappe simulation. */
export class SimulatorDamAnchor {
  public group: THREE.Group;
  public onFrame: ((states: GateRuntimeState[], totalQ: number) => void) | null = null;
  private loaded = false;
  private loadGen = 0;
  private root: THREE.Object3D | null = null;
  private canal: CanalAnchor | null = null;
  private gateRoots: THREE.Object3D[] = [];
  private closedY: number[] = [];
  private states: GateRuntimeState[] = [];
  private externalDischarge: Record<string, number> = {};
  private bays: BayFx[] = [];
  private simTime = 0;
  private pose = { x: 0, y: 0, z: 0, scale: 1, crestY: 0, dx: 0, dz: 0, ax: 0, az: 0 };

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SimulatorDam';
    this.group.visible = false;
    // In the twin every gate starts closed; the operator opens them from the gate panel.
    this.states = cfg.gates.map((g) => ({
      id: g.id,
      label: g.label,
      targetOpening_pct: 0,
      currentOpening_pct: 0,
      lift_m: liftFromOpeningPct(0, g.travel_m),
      discharge_m3s: 0,
      regime: 'closed',
      message: ''
    }));
  }

  public async load(
    data: ChapoliData,
    verticalExaggeration: number,
    waterRefLevel: number | null,
    basinExaggeration: number | null,
    outlets?: ReleaseOutlet[]
  ): Promise<void> {
    this.canal = canalFromOutlets(outlets, data.dam_geometry?.centreline_local);
    const key = cfg.meta.glbCacheKey ?? cfg.meta.version;
    const url = `/models/dam.glb?v=${key}`;
    const gen = ++this.loadGen;
    const buffer = await fetch(url).then((r) => {
      if (!r.ok) throw new Error(`dam.glb HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    if (gen !== this.loadGen) return;
    const root = await new Promise<THREE.Group>((resolve, reject) => {
      try {
        new GLTFLoader().parse(buffer, '/models/', (g) => resolve(g.scene), reject);
      } catch (err) {
        reject(err);
      }
    });
    if (gen !== this.loadGen) return;

    this.disposeFx();
    this.group.clear();
    this.root = root;
    root.traverse((obj) => {
      if (HIDE_NAME.test(obj.name)) {
        obj.visible = false;
        return;
      }
      if (obj instanceof THREE.Mesh) {
        obj.userData = { ...obj.userData, isDam: true, component: 'gated_spillway' };
        obj.castShadow = !/Spillway|Water|Reservoir|Tailwater/i.test(obj.name);
        obj.receiveShadow = true;
        dressDamMesh(obj);
      }
    });
    this.group.renderOrder = 6;
    this.group.add(root);

    this.gateRoots = cfg.nodes.gates.map((name) => {
      const obj = root.getObjectByName(name);
      if (!obj) throw new Error(`Missing gate ${name}`);
      return obj;
    });
    this.closedY = this.gateRoots.map((g) => g.position.y);
    this.applyGateTransforms();
    this.buildSpillwayWater(root);
    this.loaded = true;
    this.place(data, verticalExaggeration, waterRefLevel, basinExaggeration, outlets);
    this.group.visible = true;
    this.recomputeHydraulics();
  }

  /** Work the gates and nappes of a model that another view has loaded and placed itself */
  public adopt(root: THREE.Object3D): void {
    this.disposeFx();
    this.group.clear();
    this.root = root;
    this.group.add(root);
    this.gateRoots = cfg.nodes.gates.map((name) => {
      const obj = root.getObjectByName(name);
      if (!obj) throw new Error(`Missing gate ${name}`);
      return obj;
    });
    this.closedY = this.gateRoots.map((g) => g.position.y);
    this.applyGateTransforms();
    this.buildSpillwayWater(root);
    this.loaded = true;
    this.group.visible = true;
    this.recomputeHydraulics();
  }

  public place(
    data: ChapoliData,
    verticalExaggeration: number,
    waterRefLevel: number | null,
    basinExaggeration: number | null,
    outlets?: ReleaseOutlet[]
  ): void {
    if (!this.loaded) return;
    const dg = data.dam_geometry;
    if (!dg) return;
    if (outlets) this.canal = canalFromOutlets(outlets, dg.centreline_local) ?? this.canal;
    const cl = dg.centreline_local;
    const [nx, nz] = dg.northAbutmentLocal;
    const [sx, sz] = dg.southAbutmentLocal;
    const axisLen = Math.hypot(sx - nx, sz - nz) || 1;
    const tax = (sx - nx) / axisLen;
    const taz = (sz - nz) / axisLen;

    const canal = this.canal;
    const px = canal?.x ?? (cl?.[0]?.[0] ?? nx);
    const pz = canal?.z ?? (cl?.[0]?.[1] ?? nz);
    // +Z = gated chute, perpendicular to the crest road, toward the river.
    let dx = canal?.dx ?? tax;
    let dz = canal?.dz ?? taz;
    const yAxis = new THREE.Vector3(0, 1, 0);
    const zAxis = new THREE.Vector3(dx, 0, dz).normalize();
    const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
    this.group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));

    // Vertical fit: model crest on the dam crest, model tailwater on the real valley floor below the
    // chute (DEM, landscape scale — the basin stretch is reservoir-only), so the gates discharge onto the ground.
    const nativeDrop = Math.max(1, cfg.geometry.crestElevation_m - cfg.geometry.tailwaterElevation_m);
    const datum = verticalDatumOf(data.dem);
    const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    const crestY = elevationToSceneY(dg.topOfDam_m, verticalExaggeration, datum, waterRefLevel, bx, 0);
    const scaleX = SIMULATOR_CREST_M / Math.max(1, cfg.geometry.crestLength_m);
    const valleyM = this.valleyFloorBelow(data, px, pz, dx, dz, scaleX) ?? dg.foundationLevel_m ?? dg.topOfDam_m - 20;
    const tailY = elevationToSceneY(valleyM, verticalExaggeration, datum, waterRefLevel, bx, 0);
    const scaleY = Math.min(2, Math.max(0.5, (crestY - tailY) / nativeDrop));
    const scaleZ = Math.min(1.25, scaleX);
    this.group.scale.set(scaleX, scaleY, scaleZ);
    this.group.position.set(px, crestY - cfg.geometry.crestElevation_m * scaleY, pz);
    this.pose = { x: px, y: this.group.position.y, z: pz, scale: scaleX, crestY, dx, dz, ax: xAxis.x, az: xAxis.z };
  }

  /** Lowest DEM ground (m) under the chute exit and stilling area, downstream of the crest. */
  private valleyFloorBelow(data: ChapoliData, px: number, pz: number, dx: number, dz: number, scale: number): number | null {
    const g = cfg.geometry;
    const from = (g.crestWidth_m / 2 + g.downstreamFaceRun_m * 0.6) * scale;
    const to = (g.crestWidth_m / 2 + g.downstreamFaceRun_m + g.chuteLength_m + 20) * scale;
    let best: number | null = null;
    for (let t = from; t <= to; t += 10) {
      for (const lat of [-15, 0, 15]) {
        const qx = px + dx * t - dz * lat;
        const qz = pz + dz * t + dx * lat;
        const ci = nearestCellIndex(qx, qz);
        const raw = ci >= 0 ? data.cells[ci]?.elevation : null;
        const e = raw != null ? displayGroundElevation(raw, qx, qz) : null;
        if (e != null && Number.isFinite(e) && (best == null || e < best)) best = e;
      }
    }
    return best;
  }

  public getFrame() {
    if (!this.loaded) return null;
    return this.pose;
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible && this.loaded;
  }

  public setTarget(gateIndex: number, pct: number): void {
    if (!this.states[gateIndex]) return;
    this.states[gateIndex].targetOpening_pct = Math.min(100, Math.max(0, pct));
  }

  /** Apply the reservoir-stage discharge model used by the rest of the digital twin. */
  public setHydraulicOverrides(states: Record<string, { q_m3s: number; opening_m: number; openingPct?: number }>): void {
    this.externalDischarge = {};
    for (let i = 0; i < this.states.length; i++) {
      const gate = cfg.gates[i];
      const hydraulic = states[`spillway_gate_${i + 1}`];
      if (!hydraulic) continue;
      this.externalDischarge[`spillway_gate_${i + 1}`] = Math.max(0, hydraulic.q_m3s);
      this.states[i].targetOpening_pct = THREE.MathUtils.clamp(
        hydraulic.openingPct ?? (hydraulic.opening_m / Math.max(0.001, gate.travel_m)) * 100,
        0,
        100
      );
    }
    this.recomputeHydraulics();
  }

  public getStates(): GateRuntimeState[] {
    return this.states.map((s) => ({ ...s }));
  }

  public tick(dt: number): void {
    if (!this.loaded) return;
    const speed = cfg.animation.gateTravelSpeed_pct_per_s;
    const dtGate = Math.min(0.25, dt);
    for (const s of this.states) {
      const d = s.targetOpening_pct - s.currentOpening_pct;
      if (Math.abs(d) < 0.05) s.currentOpening_pct = s.targetOpening_pct;
      else s.currentOpening_pct += Math.sign(d) * Math.min(Math.abs(d), speed * dtGate);
    }
    this.applyGateTransforms();
    this.recomputeHydraulics();
    this.updateSpillwayWater(Math.min(0.08, dt));
    this.onFrame?.(this.getStates(), sumDischarge(this.states.map((s) => s.discharge_m3s)));
  }

  public dispose(): void {
    this.disposeFx();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m.dispose();
      }
    });
    this.group.clear();
    this.root = null;
    this.loaded = false;
    this.loadGen++;
  }

  private applyGateTransforms() {
    for (let i = 0; i < this.gateRoots.length; i++) {
      const travel = cfg.gates[i].travel_m;
      const lift = liftFromOpeningPct(this.states[i].currentOpening_pct, travel);
      this.states[i].lift_m = lift;
      this.gateRoots[i].position.y = this.closedY[i] + lift;
    }
  }

  private recomputeHydraulics() {
    const h = cfg.hydraulics;
    for (let i = 0; i < this.states.length; i++) {
      const g = cfg.gates[i];
      const externalId = `spillway_gate_${i + 1}`;
      if (Object.prototype.hasOwnProperty.call(this.externalDischarge, externalId)) {
        this.states[i].discharge_m3s = this.externalDischarge[externalId];
        this.states[i].regime = this.externalDischarge[externalId] > 0 ? 'free_flow' : 'closed';
        this.states[i].message = 'Using the live dam-view spillway calculation';
        continue;
      }
      const r = computeGateDischarge({
        opening_m: this.states[i].lift_m,
        width_m: g.width_m,
        sillElevation_m: cfg.geometry.sillElevation_m,
        upstreamWaterLevel_m: h.upstreamWaterLevel_m,
        downstreamWaterLevel_m: h.downstreamWaterLevel_m,
        Cd: h.Cd,
        g_m_s2: h.g_m_s2,
        minOpening_m: h.minOpening_m,
        submergenceLimit: h.submergenceLimit
      });
      this.states[i].discharge_m3s = r.Q_m3s;
      this.states[i].regime = r.regime;
      this.states[i].message = r.message;
    }
  }

  private buildSpillwayWater(root: THREE.Object3D) {
    const minRiverY = cfg.geometry.tailwaterElevation_m;
    const drop = Math.max(0.5, cfg.geometry.sillElevation_m - minRiverY);
    const chuteVel = localVelocity_m_s(drop, cfg.hydraulics.g_m_s2, 8, 16);
    const riverDir = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < cfg.gates.length; i++) {
      const name = `Spillway_${String(i + 1).padStart(2, '0')}`;
      const mesh = root.getObjectByName(name) as THREE.Mesh | undefined;
      if (!mesh?.isMesh) continue;
      const rows = sampleSpillwayRows(mesh, minRiverY);
      const water = createSpillwayWater(this.group, rows, riverDir);
      water.sheet.name = `SpillwaySheet_${i + 1}`;
      this.bays.push({
        water,
        history: new QHistory(20),
        rowTimes: rowTravelTimes_s(rows, chuteVel)
      });
    }
  }

  private updateSpillwayWater(dt: number) {
    this.simTime += dt;
    const riverY = cfg.geometry.tailwaterElevation_m;
    const g = cfg.hydraulics.g_m_s2;
    for (let i = 0; i < this.bays.length; i++) {
      const bay = this.bays[i];
      const Q = this.states[i]?.discharge_m3s ?? 0;
      const lift = this.states[i]?.lift_m ?? 0;
      bay.history.push(this.simTime, Q);
      bay.water.update({
        dt,
        riverY,
        gateGapM: lift,
        dischargeAtRow: (row) => (row <= 0 ? Q : bay.history.sample(this.simTime - bay.rowTimes[row])),
        velocityAtRow: () => localVelocity_m_s(6, g, 10, 18),
        riverSpeedMps: 1.2
      });
    }
  }

  private disposeFx() {
    for (const bay of this.bays) bay.water.dispose();
    this.bays = [];
    this.gateRoots = [];
  }

}
