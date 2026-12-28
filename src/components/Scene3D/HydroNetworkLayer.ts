import * as THREE from 'three';
import { OsmLinePoint, ReleaseOutlet, Tributary } from '../../types/osm';
import { elevationToSceneY } from '../../utils/coordinates';
import { RibbonBuilder } from './OsmFeaturesLayer';

export interface HydroNetworkLayerOptions {
  verticalExaggeration: number;
  verticalDatum: number;
  tributariesVisible: boolean;
  outletsVisible: boolean;
  /** Ribbon widths are multiplied by this so streams read at basin scale. */
  lineWidthScale?: number;
  waterRefLevel?: number | null;
  /** Must match terrain basin stretch or channels float above the bed. */
  basinExaggeration?: number | null;
}

const MAIN_STREAM_COLOR = new THREE.Color('#22d3ee');
const SUB_STREAM_COLOR = new THREE.Color('#60a5fa');
const CHANNEL_COLOR = new THREE.Color('#3b82c4');
const STRUCTURE_COLOR = new THREE.Color('#b9b2a3');

const MAX_PARTICLES = 420;
/** Discharge at which a channel shows all its particles (m³/s). */
const FULL_FLOW_Q: Record<ReleaseOutlet['kind'], number> = { river_outlet: 30, canal_head: 8 };
/** The release is drawn as a time-lapse so a 1 km reach is crossed in seconds. */
const TIME_LAPSE = 25;
const NEAR_LABEL_DISTANCE = 3500;
/** Visual base flow of the river (natural nallah flow) drawn even when the gates release nothing. Not a measured value. */
const RIVER_BASE_VELOCITY_MPS = 0.5;
const RIVER_BASE_PARTICLES = 60;
/** Metres of channel per repeat of the flow-streak texture */
const STREAK_REPEAT_M = 30;

function pointAlongChannel(
  channel: Array<[number, number, number]>,
  distM: number
): [number, number, number] {
  if (channel.length < 2) return channel[0] ?? [0, 0, 0];
  let acc = 0;
  for (let i = 1; i < channel.length; i++) {
    const [x, z, e] = channel[i];
    const [px, pz, pe] = channel[i - 1];
    const step = Math.hypot(x - px, z - pz);
    if (acc + step >= distM) {
      const t = (distM - acc) / Math.max(step, 1e-3);
      return [px + (x - px) * t, pz + (z - pz) * t, pe + (e - pe) * t];
    }
    acc += step;
  }
  const last = channel[channel.length - 1];
  const prev = channel[channel.length - 2];
  const lx = last[0] - prev[0];
  const lz = last[1] - prev[1];
  const ll = Math.hypot(lx, lz) || 1;
  const extra = distM - acc;
  return [last[0] + (lx / ll) * extra, last[1] + (lz / ll) * extra, last[2]];
}

/** Soft lengthwise streaks; scrolled along the channel to show the current. */
function makeFlowStreakTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgb(205,222,235)';
  ctx.fillRect(0, 0, w, h);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 70; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const len = 18 + rnd() * 60;
    const a = 0.25 + rnd() * 0.45;
    ctx.strokeStyle = `rgba(255,255,255,${a})`;
    ctx.lineWidth = 1 + rnd() * 2.5;
    for (const off of [0, -h, h]) {
      ctx.beginPath();
      ctx.moveTo(x, y + off);
      ctx.lineTo(x + (rnd() - 0.5) * 3, y + len + off);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface Channel {
  outlet: ReleaseOutlet;
  cum: Float32Array;   // cumulative distance at each channel point
  length: number;
  halfWidth: number;
  points: THREE.Points;
  /** Continuous water ribbon in the channel (shown when discharging) */
  waterMesh: THREE.Mesh | null;
  s: Float32Array;     // particle distance along the channel
  lateral: Float32Array;
  discharge: number;
  /** SIMULATED hydraulic depth from Q (m) */
  stage_m: number;
  /** V = Q / A (m/s), used for particle travel */
  velocity_mps: number;
  channelWidth_m: number;
}

/**
 * DEM-derived tributaries (MERIT Hydro) and the dam's water-release outlets.
 * Tributaries are ribbons draped on the terrain and the reservoir bed. Each outlet has a
 * structure marker, its downstream channel and flow particles whose number and speed follow
 * the discharge set for it; at zero discharge no particles are drawn.
 */
export class HydroNetworkLayer {
  public group: THREE.Group;
  private tributaryGroup = new THREE.Group();
  private outletGroup = new THREE.Group();
  private options: Required<HydroNetworkLayerOptions>;
  private meshes: { mesh: THREE.Mesh; ground: Float32Array; lift: Float32Array }[] = [];
  private labels: { sprite: THREE.Sprite; elevation: number; lift: number; nearOnly: boolean }[] = [];
  private channels: Channel[] = [];

  constructor(tributaries: Tributary[], outlets: ReleaseOutlet[], options: HydroNetworkLayerOptions) {
    this.options = { lineWidthScale: 2.5, waterRefLevel: null, basinExaggeration: null, ...options };
    this.group = new THREE.Group();
    this.group.name = 'HydroNetworkGroup';
    this.tributaryGroup.name = 'Tributaries';
    this.outletGroup.name = 'Outlets';
    this.group.add(this.tributaryGroup, this.outletGroup);

    this.buildTributaries(tributaries);
    this.buildOutlets(outlets);
    this.applyHeights();
    this.setTributariesVisible(options.tributariesVisible);
    this.setOutletsVisible(options.outletsVisible);
  }

  /** (x, z) keeps the basin stretch inside the reservoir; the valley below the dam stays at landscape scale */
  private sceneY(elevation: number, x?: number, z?: number): number {
    return elevationToSceneY(
      elevation,
      this.options.verticalExaggeration,
      this.options.verticalDatum,
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      x,
      z
    );
  }

  private addRibbonMesh(builder: RibbonBuilder, name: string, target: THREE.Group, opacity: number, offset: number) {
    const built = builder.build();
    if (!built) return;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide,
      transparent: opacity < 1, opacity, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset
    });
    const mesh = new THREE.Mesh(built.geometry, mat);
    mesh.name = name;
    mesh.renderOrder = 1;
    target.add(mesh);
    this.meshes.push({ mesh, ground: built.ground, lift: built.lift });
  }

  private buildTributaries(tributaries: Tributary[]) {
    const ws = this.options.lineWidthScale;
    const main = new RibbonBuilder();
    const sub = new RibbonBuilder();
    for (const t of tributaries) {
      if (t.kind === 'main_stream') main.addLine(t.points, 9 * ws, MAIN_STREAM_COLOR, 1.0);
      else sub.addLine(t.points, 4.5 * ws, SUB_STREAM_COLOR, 0.8);
    }
    this.addRibbonMesh(sub, 'TributarySubStreams', this.tributaryGroup, 0.9, -6);
    this.addRibbonMesh(main, 'TributaryMainStream', this.tributaryGroup, 0.95, -7);
    const mainLine = tributaries.find((t) => t.kind === 'main_stream');
    if (mainLine) {
      const p = mainLine.points[Math.floor(mainLine.points.length * 0.25)];
      this.addLabel(mainLine.name, p[0], p[1], p[2], this.tributaryGroup, false);
    }
  }

  private buildOutlets(outlets: ReleaseOutlet[]) {
    const ws = this.options.lineWidthScale;
    const channelRibbon = new RibbonBuilder();
    const bankRibbon = new RibbonBuilder();
    const structPos: number[] = [];
    const structGround: number[] = [];
    const structLift: number[] = [];
    const structIdx: number[] = [];
    const BANK_COLOR = new THREE.Color('#5a4a38');

    for (const o of outlets) {
      if (o.channel.length < 2) continue;
      // River wider than canal; bank ribbons blend into terrain (ASSUMED widths from GIS)
      const widthM = o.kind === 'river_outlet' ? 18 : 7;
      const bankW = o.kind === 'river_outlet' ? 26 : 11;
      const pts = o.channel.map(([x, z, e]) => [x, z, e, true] as OsmLinePoint);
      bankRibbon.addLine(pts, bankW * ws, BANK_COLOR, 0.35);
      channelRibbon.addLine(pts, widthM * ws, CHANNEL_COLOR, 0.85);

      // Concrete headworks block at the release point (canal head / river outlet)
      const [x0, z0, g0] = o.channel[0];
      const [x1, z1] = o.channel[Math.min(2, o.channel.length - 1)];
      let dx = x1 - x0;
      let dz = z1 - z0;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const isRiver = o.kind === 'river_outlet';
      const hw = (isRiver ? 11 : 7) * 1.5;
      const hl = isRiver ? 10 : 8;
      const corners: [number, number][] = [
        [x0 - dz * hw - dx * hl, z0 + dx * hw - dz * hl],
        [x0 + dz * hw - dx * hl, z0 - dx * hw - dz * hl],
        [x0 + dz * hw + dx * hl, z0 - dx * hw + dz * hl],
        [x0 - dz * hw + dx * hl, z0 + dx * hw + dz * hl]
      ];
      const heightM = isRiver ? 8 : 6.5;
      const base = structPos.length / 3;
      for (const lift of [-2.5, heightM]) {
        for (const [cx, cz] of corners) {
          structPos.push(cx, 0, cz);
          structGround.push(g0);
          structLift.push(lift);
        }
      }
      for (let k = 0; k < 4; k++) {
        const a = base + k;
        const b = base + ((k + 1) % 4);
        structIdx.push(a, b, b + 4, a, b + 4, a + 4);
      }
      structIdx.push(base + 4, base + 5, base + 6, base + 4, base + 6, base + 7);

      // Wing walls flanking the outlet throat
      for (const side of [-1, 1] as const) {
        const wx = x0 + dz * side * (hw + 2) - dx * 2;
        const wz = z0 - dx * side * (hw + 2) - dz * 2;
        const wingCorners: [number, number][] = [
          [wx - dz * 1.2 - dx * 4, wz + dx * 1.2 - dz * 4],
          [wx + dz * 1.2 - dx * 4, wz - dx * 1.2 - dz * 4],
          [wx + dz * 1.2 + dx * 6, wz - dx * 1.2 + dz * 6],
          [wx - dz * 1.2 + dx * 6, wz + dx * 1.2 + dz * 6]
        ];
        const wb = structPos.length / 3;
        for (const lift of [-1.5, heightM * 0.85]) {
          for (const [cx, cz] of wingCorners) {
            structPos.push(cx, 0, cz);
            structGround.push(g0);
            structLift.push(lift);
          }
        }
        for (let k = 0; k < 4; k++) {
          const a = wb + k;
          const b = wb + ((k + 1) % 4);
          structIdx.push(a, b, b + 4, a, b + 4, a + 4);
        }
        structIdx.push(wb + 4, wb + 5, wb + 6, wb + 4, wb + 6, wb + 7);
      }
      const labelAlong = isRiver ? 480 : 340;
      const along = pointAlongChannel(o.channel, labelAlong);
      this.addLabel(o.name, along[0], along[1], along[2], this.outletGroup, false);

      // Continuous DEM-draped water surface (always on) + soft foam when discharging
      const cum = new Float32Array(o.channel.length);
      for (let i = 1; i < o.channel.length; i++) {
        cum[i] = cum[i - 1] + Math.hypot(o.channel[i][0] - o.channel[i - 1][0], o.channel[i][1] - o.channel[i - 1][1]);
      }
      const length = cum[cum.length - 1];
      const halfW = (widthM * ws) / 2;
      let waterMesh: THREE.Mesh | null = null;
      if (o.channel.length >= 2) {
        const wV: number[] = [];
        const wUV: number[] = [];
        const wI: number[] = [];
        for (let i = 0; i < o.channel.length; i++) {
          const [x, z, e] = o.channel[i];
          let tx = 0;
          let tz = 1;
          if (i < o.channel.length - 1) {
            tx = o.channel[i + 1][0] - x;
            tz = o.channel[i + 1][1] - z;
          } else {
            tx = x - o.channel[i - 1][0];
            tz = z - o.channel[i - 1][1];
          }
          const tl = Math.hypot(tx, tz) || 1;
          const nx = -tz / tl;
          const nz = tx / tl;
          // Placeholder Y — applyHeights / placeParticles overwrite with sceneY(elev)
          wV.push(x + nx * halfW * 0.92, e, z + nz * halfW * 0.92);
          wV.push(x - nx * halfW * 0.92, e, z - nz * halfW * 0.92);
          wUV.push(0, cum[i] / STREAK_REPEAT_M, 1, cum[i] / STREAK_REPEAT_M);
          if (i > 0) {
            const a = (i - 1) * 2;
            const b = i * 2;
            wI.push(a, a + 1, b, b, a + 1, b + 1);
          }
        }
        const wGeo = new THREE.BufferGeometry();
        wGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(wV), 3));
        wGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(wUV), 2));
        wGeo.setIndex(wI);
        wGeo.computeVertexNormals();
        const wMat = new THREE.MeshPhysicalMaterial({
          map: makeFlowStreakTexture(),
          color: isRiver ? 0x2474ad : 0x3a9fd4,
          roughness: 0.18,
          metalness: 0.03,
          transparent: true,
          opacity: isRiver ? 0.82 : 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2
        });
        waterMesh = new THREE.Mesh(wGeo, wMat);
        waterMesh.name = `ReleaseWater:${o.id}`;
        // Always visible: continuous Pushpavati / canal water on GIS alignment
        waterMesh.visible = true;
        waterMesh.renderOrder = 4;
        this.outletGroup.add(waterMesh);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3));
      geo.setDrawRange(0, 0);
      const mat = new THREE.PointsMaterial({
        color: 0xd9f0ff, size: 3.5, sizeAttenuation: true, transparent: true, opacity: 0.55, depthWrite: false
      });
      const points = new THREE.Points(geo, mat);
      points.name = `ReleaseFlow:${o.id}`;
      points.frustumCulled = false;
      points.renderOrder = 5;
      this.outletGroup.add(points);
      const s = new Float32Array(MAX_PARTICLES);
      const lateral = new Float32Array(MAX_PARTICLES);
      for (let i = 0; i < MAX_PARTICLES; i++) {
        s[i] = Math.random() * length;
        lateral[i] = (Math.random() * 2 - 1) * 0.35;
      }
      this.channels.push({
        outlet: o,
        cum,
        length,
        halfWidth: halfW,
        points,
        waterMesh,
        s,
        lateral,
        discharge: 0,
        stage_m: 0,
        velocity_mps: isRiver ? RIVER_BASE_VELOCITY_MPS : 0.2,
        channelWidth_m: widthM
      });
      if (isRiver) geo.setDrawRange(0, RIVER_BASE_PARTICLES);
    }

    this.addRibbonMesh(bankRibbon, 'ReleaseBanks', this.outletGroup, 0.95, -4);
    this.addRibbonMesh(channelRibbon, 'ReleaseChannels', this.outletGroup, 0.88, -6);
    if (structIdx.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(structPos), 3));
      geo.setIndex(structIdx);
      const mat = new THREE.MeshStandardMaterial({
        color: STRUCTURE_COLOR,
        roughness: 0.72,
        metalness: 0.05,
        side: THREE.DoubleSide
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'ReleaseStructures';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.outletGroup.add(mesh);
      this.meshes.push({ mesh, ground: new Float32Array(structGround), lift: new Float32Array(structLift) });
    }
  }

  /** nearOnly labels sit close together (outlets beside the dam), so they show only when the camera is near */
  private addLabel(text: string, x: number, z: number, elevation: number, target: THREE.Group, nearOnly: boolean) {
    const size = 40;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.font = `600 ${size}px system-ui, Segoe UI, sans-serif`;
    const w = Math.ceil(ctx.measureText(text).width) + 28;
    canvas.width = w;
    canvas.height = size + 22;
    ctx.font = `600 ${size}px system-ui, Segoe UI, sans-serif`;
    ctx.fillStyle = 'rgba(8, 40, 64, 0.8)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, canvas.height, 12);
    ctx.fill();
    ctx.fillStyle = '#a5f3fc';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 14, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
    sprite.center.set(0.5, 0);
    const h = 0.02;
    sprite.scale.set(h * (canvas.width / canvas.height), h, 1);
    sprite.position.set(x, 0, z);
    sprite.renderOrder = 20;
    target.add(sprite);
    this.labels.push({ sprite, elevation, lift: nearOnly ? 30 : 40, nearOnly });
  }

  private applyHeights() {
    const ve = this.options.verticalExaggeration;
    for (const { mesh, ground, lift } of this.meshes) {
      const p = mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setY(i, this.sceneY(ground[i], p.getX(i), p.getZ(i)) + lift[i] * ve);
      p.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
    }
    for (const l of this.labels) l.sprite.position.y = this.sceneY(l.elevation, l.sprite.position.x, l.sprite.position.z) + l.lift;
    for (const ch of this.channels) this.placeParticles(ch);
  }

  /**
   * Discharge (m³/s) for one outlet.
   * Stage uses a SIMULATED rating h ∝ Q^0.6; velocity is V = Q / A with A ≈ width × h.
   * Q = 0 keeps the GIS base channel and stops extra foam.
   */
  public setDischarge(outletId: string, discharge: number) {
    const ch = this.channels.find((c) => c.outlet.id === outletId);
    if (!ch) return;
    ch.discharge = Math.max(0, discharge);
    const ratingK = ch.outlet.kind === 'river_outlet' ? 55 : 18;
    ch.stage_m = ch.discharge > 0 ? Math.min(3.2, Math.pow(ch.discharge / ratingK, 0.6)) : 0;
    const area = Math.max(1.5, ch.channelWidth_m * Math.max(ch.stage_m, 0.35));
    ch.velocity_mps = ch.discharge > 0 ? ch.discharge / area : 0.18;
    const share = Math.min(1, ch.discharge / (ch.outlet.kind === 'river_outlet' ? 220 : 40));
    if (ch.waterMesh) {
      ch.waterMesh.visible = true;
      const wm = ch.waterMesh.material as THREE.MeshPhysicalMaterial;
      const base = ch.outlet.kind === 'river_outlet' ? 0.78 : 0.68;
      wm.opacity = base + 0.16 * share;
      wm.color.set(share > 0.55 ? 0x4aa3c8 : 0x2474ad);
      wm.roughness = 0.18 - 0.08 * share;
    }
    const isRiver = ch.outlet.kind === 'river_outlet';
    if (isRiver) ch.velocity_mps = Math.max(ch.velocity_mps, RIVER_BASE_VELOCITY_MPS);
    const released = ch.discharge > 0.5 ? Math.max(20, Math.round(180 * Math.sqrt(share))) : 0;
    // The river (nallah) always carries its base flow; the canal runs only when released
    const count = isRiver ? Math.max(RIVER_BASE_PARTICLES, released) : released;
    ch.points.geometry.setDrawRange(0, count);
    const mat = ch.points.material as THREE.PointsMaterial;
    mat.size = 2.2 + 4.0 * share;
    mat.opacity = 0.32 + 0.4 * share;
    mat.color.set(share > 0.5 ? 0xf5fbff : 0xd9f0ff);
    this.placeParticles(ch);
  }

  private placeParticles(ch: Channel) {
    const pos = ch.points.geometry.attributes.position as THREE.BufferAttribute;
    const n = ch.points.geometry.drawRange.count;
    const pts = ch.outlet.channel;
    for (let i = 0; i < Math.min(n, MAX_PARTICLES); i++) {
      const s = ch.s[i];
      let lo = 0;
      let hi = ch.cum.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (ch.cum[mid] <= s) lo = mid; else hi = mid;
      }
      const seg = lo;
      const a = pts[seg];
      const b = pts[Math.min(seg + 1, pts.length - 1)];
      const segLen = ch.cum[Math.min(seg + 1, pts.length - 1)] - ch.cum[seg] || 1;
      const t = (s - ch.cum[seg]) / segLen;
      const dx = (b[0] - a[0]) / segLen;
      const dz = (b[1] - a[1]) / segLen;
      const off = ch.lateral[i] * ch.halfWidth * 0.7;
      const x = a[0] + (b[0] - a[0]) * t - dz * off;
      const z = a[1] + (b[1] - a[1]) * t + dx * off;
      const g = a[2] + (b[2] - a[2]) * t;
      pos.setXYZ(i, x, this.sceneY(g + ch.stage_m, x, z) + 0.8, z);
    }
    pos.needsUpdate = true;

    // Keep continuous water ribbon draped tightly on DEM channel elevations
    if (ch.waterMesh) {
      const wp = ch.waterMesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pts.length; i++) {
        const e = pts[i][2];
        const y = this.sceneY(e + ch.stage_m, pts[i][0], pts[i][1]) + 0.45;
        wp.setY(i * 2, y);
        wp.setY(i * 2 + 1, y);
      }
      wp.needsUpdate = true;
      ch.waterMesh.geometry.computeVertexNormals();
      ch.waterMesh.geometry.computeBoundingSphere();
    }
  }

  /** Hide the close-set outlet labels when the camera is far away. */
  public updateLabels(camera: THREE.Camera) {
    for (const l of this.labels) {
      if (l.nearOnly) l.sprite.visible = camera.position.distanceTo(l.sprite.position) < NEAR_LABEL_DISTANCE;
    }
  }

  /** Advance the release particles; call every frame with the frame time in seconds. */
  public animate(dt: number) {
    if (!this.outletGroup.visible) return;
    const step = Math.min(dt, 0.1);
    for (const ch of this.channels) {
      const isRiver = ch.outlet.kind === 'river_outlet';
      if (ch.waterMesh && (isRiver || ch.discharge > 0)) {
        const map = (ch.waterMesh.material as THREE.MeshPhysicalMaterial).map;
        const vs = Math.max(isRiver ? RIVER_BASE_VELOCITY_MPS : 0.4, ch.velocity_mps) * TIME_LAPSE * 0.25;
        if (map) map.offset.y = (map.offset.y - (vs * step) / STREAK_REPEAT_M) % 1;
      }
      if (ch.discharge <= 0 && !isRiver) continue;
      const v = Math.max(0.4, ch.velocity_mps) * TIME_LAPSE;
      const n = ch.points.geometry.drawRange.count;
      for (let i = 0; i < n; i++) {
        // faster in mid-channel than near the banks
        ch.s[i] += v * step * (1.15 - 0.6 * Math.abs(ch.lateral[i]));
        if (ch.s[i] >= ch.length) ch.s[i] -= ch.length;
      }
      this.placeParticles(ch);
    }
  }

  public setVerticalExaggeration(ve: number) {
    if (ve === this.options.verticalExaggeration) return;
    this.options.verticalExaggeration = ve;
    this.applyHeights();
  }

  public setBasinExaggeration(bx: number | null) {
    const next = bx != null && bx > 1 ? bx : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.applyHeights();
  }

  public setTributariesVisible(visible: boolean) {
    this.tributaryGroup.visible = visible;
  }

  public setOutletsVisible(visible: boolean) {
    this.outletGroup.visible = visible;
  }

  public collectSprites(): THREE.Sprite[] {
    return this.labels.map((label) => label.sprite);
  }

  public dispose() {
    for (const { mesh } of this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    for (const ch of this.channels) {
      ch.points.geometry.dispose();
      (ch.points.material as THREE.Material).dispose();
      if (ch.waterMesh) {
        ch.waterMesh.geometry.dispose();
        (ch.waterMesh.material as THREE.MeshPhysicalMaterial).map?.dispose();
        (ch.waterMesh.material as THREE.Material).dispose();
      }
    }
    for (const { sprite } of this.labels) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
    }
  }
}
