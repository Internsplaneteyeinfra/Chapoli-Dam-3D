import * as THREE from 'three';
import { elevationToSceneY } from '../../utils/coordinates';
import type { ChainagePayload } from '../../types/chainage';
import { RibbonBuilder } from './OsmFeaturesLayer';
import type { OsmLinePoint } from '../../types/osm';
import { chainageIndexAt, formatChainage as fmtCh } from '../../utils/chainageProfile';

export interface ChainageLayerOptions {
  verticalExaggeration: number;
  verticalDatum: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
  waterLevel?: number | null;
  visible?: boolean;
}

const LINE_COLOR = new THREE.Color('#38bdf8');
const TICK_COLOR = new THREE.Color('#7dd3fc');
const PIN_COLOR = new THREE.Color('#facc15');

/**
 * Survey chainage from the 10 m KML: each pin keeps its WGS84 lon/lat, converted
 * with the Pimpalgaon origin (EPSG:32643, X east, Z south).
 */
export class ChainageLayer {
  public group: THREE.Group;
  private options: Required<ChainageLayerOptions>;
  private payload: ChainagePayload;
  private ground: Float32Array;
  private ribbon: THREE.Mesh | null = null;
  private ticks: THREE.InstancedMesh | null = null;
  private dummy = new THREE.Object3D();
  private labels: { sprite: THREE.Sprite; i: number }[] = [];
  private cursor = new THREE.Group();
  private cursorTitle: THREE.Sprite | null = null;
  private cursorIndex = 0;
  private waterLevelM: number | null;

  constructor(payload: ChainagePayload, options: ChainageLayerOptions) {
    this.payload = payload;
    this.options = {
      waterRefLevel: null,
      basinExaggeration: null,
      waterLevel: null,
      visible: true,
      ...options
    };
    this.waterLevelM = options.waterLevel ?? options.waterRefLevel ?? null;
    this.group = new THREE.Group();
    this.group.name = 'PimpalgaonChainage';
    this.group.visible = this.options.visible;
    this.ground = new Float32Array(payload.points.length);
    this.ground.fill(Number.NaN);
    this.build();
    this.buildCursor();
  }

  public drape(sample: (x: number, z: number) => number | null, fallback: number) {
    const pts = this.payload.points;
    for (let i = 0; i < pts.length; i++) {
      this.ground[i] = sample(pts[i].x, pts[i].z) ?? fallback;
    }
    this.applyHeights();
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

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  /** Keep the centreline on the live water plane (or the bed where the pin is dry). */
  public setWaterLevel(level: number, waterRef: number | null = level) {
    this.waterLevelM = level;
    this.options.waterRefLevel = waterRef;
    this.applyHeights();
  }

  public collectSprites(): THREE.Sprite[] {
    return this.labels.map((l) => l.sprite);
  }

  /** Chainage marks plus the live station title, used so dam-scale text can step aside. */
  public collectLabelSprites(): THREE.Sprite[] {
    const sprites = this.collectSprites();
    if (this.cursorTitle) sprites.push(this.cursorTitle);
    return sprites;
  }

  public dispose() {
    this.ribbon?.geometry.dispose();
    (this.ribbon?.material as THREE.Material | undefined)?.dispose();
    this.ticks?.geometry.dispose();
    (this.ticks?.material as THREE.Material | undefined)?.dispose();
    for (const { sprite } of this.labels) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
    }
    this.cursor.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose?.();
      const mat = mesh.material as THREE.Material | undefined;
      mat?.dispose?.();
    });
    this.cursorTitle?.material.map?.dispose();
    this.cursorTitle?.material.dispose();
  }

  private sceneY(elev: number, x: number, z: number): number {
    return elevationToSceneY(
      elev,
      this.options.verticalExaggeration,
      this.options.verticalDatum,
      this.options.waterRefLevel,
      this.options.basinExaggeration,
      x,
      z
    );
  }

  private build() {
    const pts = this.payload.points;
    const line: OsmLinePoint[] = pts.map((p) => [p.x, p.z, 0, true]);
    const ribbon = new RibbonBuilder();
    ribbon.addLine(line, 5.4, LINE_COLOR, 0.95);
    const built = ribbon.build();
    if (built) {
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.28,
        metalness: 0.05,
        emissive: LINE_COLOR,
        emissiveIntensity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -12,
        polygonOffsetUnits: -12
      });
      this.ribbon = new THREE.Mesh(built.geometry, mat);
      this.ribbon.name = 'ChainageLine';
      this.ribbon.renderOrder = 8;
      this.group.add(this.ribbon);
    }

    const tickCount = Math.ceil(pts.length / 10);
    const geo = new THREE.BoxGeometry(0.7, 2.2, 0.7);
    const tmat = new THREE.MeshStandardMaterial({
      color: TICK_COLOR,
      roughness: 0.45,
      metalness: 0.12
    });
    this.ticks = new THREE.InstancedMesh(geo, tmat, tickCount);
    this.ticks.name = 'ChainageTicks100m';
    this.ticks.castShadow = false;
    this.ticks.frustumCulled = true;
    this.ticks.renderOrder = 8;
    this.group.add(this.ticks);

    for (let i = 0; i < pts.length; i++) {
      const ch = pts[i].chainage_m;
      if (ch % 1000 !== 0 && i !== 0 && i !== pts.length - 1) continue;
      this.addLabel(fmtCh(ch), i);
    }
    this.applyHeights();
  }

  private buildCursor() {
    const mat = new THREE.MeshStandardMaterial({
      color: PIN_COLOR,
      emissive: PIN_COLOR,
      emissiveIntensity: 0.35,
      roughness: 0.35,
      metalness: 0.15
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2.6, 8.4, 12), mat);
    cone.rotation.x = Math.PI;
    cone.position.y = 4.2;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1.7, 14, 14), mat);
    ball.position.y = 8.6;
    this.cursor.name = 'ChainageCursor';
    this.cursor.renderOrder = 9;
    this.cursor.add(cone, ball);
    this.group.add(this.cursor);
  }

  public setCursor(chainage_m: number, title?: string | null) {
    this.cursorIndex = chainageIndexAt(this.payload, chainage_m);
    this.setCursorTitle(title ?? fmtCh(this.payload.points[this.cursorIndex].chainage_m));
    this.applyCursor();
  }

  public cameraPose(chainage_m: number): { cam: THREE.Vector3; tgt: THREE.Vector3 } | null {
    const pts = this.payload.points;
    if (!pts.length) return null;
    const i = chainageIndexAt(this.payload, chainage_m);
    const a = pts[Math.max(0, i - 10)];
    const b = pts[Math.min(pts.length - 1, i + 10)];
    let tx = b.x - a.x;
    let tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const rx = -tz;
    const rz = tx;
    const p = pts[i];
    const y = this.yOf(i);
    return {
      cam: new THREE.Vector3(p.x - tx * 175 + rx * 78, y + 62, p.z - tz * 175 + rz * 78),
      tgt: new THREE.Vector3(p.x + tx * 48, y + 10, p.z + tz * 48)
    };
  }

  private addLabel(text: string, i: number) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.font = '600 20px system-ui, Segoe UI, sans-serif';
    const w = Math.ceil(ctx.measureText(text).width) + 12;
    canvas.width = w;
    canvas.height = 28;
    ctx.font = '600 20px system-ui, Segoe UI, sans-serif';
    ctx.fillStyle = 'rgba(10, 26, 36, 0.45)';
    ctx.fillRect(0, 0, w, 28);
    ctx.fillStyle = '#f1f5f9';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 6, 15);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0);
    sprite.scale.set(0.013 * (w / 28), 0.013, 1);
    sprite.renderOrder = 21;
    sprite.name = `Chainage:${text}`;
    const p = this.payload.points[i];
    sprite.position.set(p.x, 0, p.z);
    this.group.add(sprite);
    this.labels.push({ sprite, i });
  }

  private yOf(i: number): number {
    const pts = this.payload.points;
    const ground = Number.isFinite(this.ground[i]) ? this.ground[i] : Number.NaN;
    const water = this.waterLevelM ?? this.options.waterRefLevel;
    // Flooded: sit on the water surface. Dry bank: sit on the ground.
    const e =
      water != null && Number.isFinite(water) && (!Number.isFinite(ground) || ground < water - 0.05)
        ? water
        : Number.isFinite(ground)
          ? ground
          : (water ?? 685);
    return this.sceneY(e, pts[i].x, pts[i].z);
  }

  private setCursorTitle(text: string) {
    if (this.cursorTitle) {
      this.cursor.remove(this.cursorTitle);
      this.cursorTitle.material.map?.dispose();
      this.cursorTitle.material.dispose();
      this.cursorTitle = null;
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.font = '700 34px system-ui, Segoe UI, sans-serif';
    const w = Math.ceil(ctx.measureText(text).width) + 28;
    canvas.width = w;
    canvas.height = 48;
    ctx.font = '700 34px system-ui, Segoe UI, sans-serif';
    ctx.fillStyle = 'rgba(8, 16, 28, 0.82)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, 48, 10);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 14, 25);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0);
    sprite.scale.set(0.018 * (w / 48), 0.018, 1);
    sprite.position.y = 16;
    sprite.renderOrder = 22;
    this.cursor.add(sprite);
    this.cursorTitle = sprite;
  }

  private applyCursor() {
    const pts = this.payload.points;
    const i = this.cursorIndex;
    const p = pts[i];
    if (!p) return;
    this.cursor.position.set(p.x, this.yOf(i) + 0.4 * this.options.verticalExaggeration, p.z);
  }

  private applyHeights() {
    const pts = this.payload.points;
    const yOf = (i: number) => this.yOf(i);

    if (this.ribbon) {
      const pos = this.ribbon.geometry.attributes.position as THREE.BufferAttribute;
      // RibbonBuilder writes 2 verts per point (left/right)
      for (let i = 0; i < pts.length; i++) {
        const y = yOf(i) + 0.22 * this.options.verticalExaggeration;
        pos.setY(i * 2, y);
        pos.setY(i * 2 + 1, y);
      }
      pos.needsUpdate = true;
      this.ribbon.geometry.computeBoundingSphere();
    }

    if (this.ticks) {
      let k = 0;
      for (let i = 0; i < pts.length; i += 10) {
        this.dummy.position.set(pts[i].x, yOf(i) + 0.35 * this.options.verticalExaggeration, pts[i].z);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.ticks.setMatrixAt(k++, this.dummy.matrix);
      }
      this.ticks.count = k;
      this.ticks.instanceMatrix.needsUpdate = true;
      this.ticks.computeBoundingSphere();
    }

    for (const l of this.labels) {
      l.sprite.position.y = yOf(l.i) + 14;
    }
    this.applyCursor();
  }
}
