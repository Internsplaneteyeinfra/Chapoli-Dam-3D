import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import {
  GeoTransform,
  elevationToSceneY,
  verticalDatumOf
} from '../../utils/coordinates';
import {
  EtCell,
  EtPayload,
  EtVariable,
  buildEtCells,
  etClasses,
  istToday,
  valueForCell
} from '../../utils/evapotranspiration';
import type { TerrainMesh } from './TerrainMesh';

/** Google Earth-style white label with black halo. */
function kmlLabel(text: string, selected: boolean): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const lines = text.split('\n');
  const size = selected ? 28 : lines.length > 1 ? 16 : 22;
  const sub = Math.max(12, size - 4);
  ctx.font = `700 ${size}px Arial, sans-serif`;
  let w = 16;
  for (let i = 0; i < lines.length; i++) {
    ctx.font = `700 ${i === 0 ? size : sub}px Arial, sans-serif`;
    w = Math.max(w, Math.ceil(ctx.measureText(lines[i]).width) + 16);
  }
  const h = 10 + size + (lines.length > 1 ? sub + 6 : 8);
  canvas.width = w;
  canvas.height = h;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  ctx.fillStyle = selected ? '#ffe566' : '#ffffff';
  let y = 8 + size / 2;
  lines.forEach((line, i) => {
    const fs = i === 0 ? size : sub;
    ctx.font = `700 ${fs}px Arial, sans-serif`;
    ctx.strokeText(line, 8, y);
    ctx.fillText(line, 8, y);
    y += fs + 4;
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: tex,
      depthTest: false,
      transparent: true,
      sizeAttenuation: false,
      toneMapped: false
    })
  );
  const sh = selected ? 0.048 : lines.length > 1 ? 0.038 : 0.032;
  sprite.scale.set(sh * (w / h), sh, 1);
  sprite.center.set(0, 0.5);
  sprite.renderOrder = selected ? 42 : 34;
  sprite.userData.etFull = lines.length > 1;
  return sprite;
}

const PIN_YELLOW = 0xfbbc04;
const AOI_CYAN = 0x2dc0fb;

export class EtPolygonLayer {
  readonly group = new THREE.Group();
  private aoiLine: THREE.Line | null = null;
  private aoiGlow: THREE.Line | null = null;
  private labels = new THREE.Group();
  private markers = new THREE.Group();
  private polyGroup = new THREE.Group();
  private cellsMesh: THREE.Mesh | null = null;
  private faceToCell: number[] = [];
  private polygonsOn = true;
  private pointsOn = true;
  cells: EtCell[] = [];
  private payload: EtPayload | null = null;
  private variable: EtVariable = 'ET0';
  private selectedId: string | null = null;
  private fullValues = false;
  private terrain: TerrainMesh | null = null;
  private geo: GeoTransform;
  private data: ChapoliData;
  private verticalExaggeration = 4;
  private waterRef: number | null = null;
  private basinEx: number | null = null;
  private waterLevelM: number | null = null;
  private pinHeadGeo = new THREE.SphereGeometry(7, 16, 12);
  private pinStemGeo = new THREE.ConeGeometry(3.2, 16, 10);
  private hitGeo = new THREE.SphereGeometry(22, 10, 8);
  private pinRingGeo = new THREE.RingGeometry(9, 14, 48).rotateX(-Math.PI / 2);

  constructor(data: ChapoliData) {
    this.data = data;
    this.geo = new GeoTransform(data.origin);
    this.group.name = 'EtPolygonLayer';
    this.group.visible = false;
    this.group.add(this.polyGroup);
    this.group.add(this.labels);
    this.group.add(this.markers);
  }

  setSceneTransform(opts: {
    verticalExaggeration: number;
    waterRefLevel: number | null;
    basinExaggeration: number | null;
    waterLevelM?: number | null;
    terrain?: TerrainMesh | null;
  }): void {
    this.verticalExaggeration = opts.verticalExaggeration;
    this.waterRef = opts.waterRefLevel;
    this.basinEx = opts.basinExaggeration;
    if (opts.waterLevelM != null) this.waterLevelM = opts.waterLevelM;
    if (opts.terrain) this.terrain = opts.terrain;
    if (this.payload) this.rebuild();
  }

  setPayload(payload: EtPayload | null): void {
    this.payload = payload;
    this.rebuild();
  }

  setVariable(variable: EtVariable): void {
    if (this.variable === variable) return;
    this.variable = variable;
    this.rebuild();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.rebuildPinsAndLabels();
    this.drawPolygons();
  }

  setFullValues(on: boolean): void {
    if (this.fullValues === on) return;
    this.fullValues = on;
    this.rebuildPinsAndLabels();
  }

  setCellsVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  setPolygonsVisible(visible: boolean): void {
    this.polygonsOn = visible;
    this.polyGroup.visible = visible;
  }

  setPointsVisible(visible: boolean): void {
    this.pointsOn = visible;
    this.labels.visible = visible;
    this.markers.visible = visible;
  }

  worldPosition(id: string): THREE.Vector3 | null {
    const cell = this.cells.find((c) => c.id === id);
    if (!cell) return null;
    const [x, z] = this.lonLatToLocal(cell.lon, cell.lat);
    return new THREE.Vector3(x, this.planeY() + 4, z);
  }

  /** Top-plan of the full AOI — all polygons in view. */
  overviewPose(): { cam: THREE.Vector3; look: THREE.Vector3 } | null {
    if (!this.cells.length) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const cell of this.cells) {
      const [x, z] = this.lonLatToLocal(cell.lon, cell.lat);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    const y = this.planeY();
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ, 800);
    return {
      look: new THREE.Vector3(cx, y, cz),
      cam: new THREE.Vector3(cx, y + span * 1.05, cz + span * 0.04)
    };
  }

  collectSprites(): THREE.Sprite[] {
    if (!this.group.visible || !this.pointsOn) return [];
    const out: THREE.Sprite[] = [];
    this.labels.children.forEach((c) => {
      if (c instanceof THREE.Sprite) out.push(c);
    });
    return out;
  }

  pick(raycaster: THREE.Raycaster): EtCell | null {
    if (!this.group.visible) return null;
    if (this.polygonsOn && this.cellsMesh) {
      const hits = raycaster.intersectObject(this.cellsMesh, false);
      if (hits.length) {
        const idx = this.faceToCell[hits[0].faceIndex ?? 0];
        if (idx != null && this.cells[idx]) return this.cells[idx];
      }
    }
    if (this.pointsOn) {
      const hits = raycaster.intersectObjects(this.markers.children, true);
      const hit = hits.find((h) => h.object.userData.etId);
      if (hit) {
        const id = hit.object.userData.etId as string;
        return this.cells.find((c) => c.id === id) ?? null;
      }
    }
    return null;
  }

  dispose(): void {
    this.clearDrawn();
    this.pinHeadGeo.dispose();
    this.pinStemGeo.dispose();
    this.hitGeo.dispose();
    this.pinRingGeo.dispose();
    this.group.clear();
  }

  private datum(): number {
    return verticalDatumOf(this.data.dem);
  }

  /** One horizontal plane at live water — not draped on waves or terrain. */
  private planeY(): number {
    const msl = this.waterLevelM ?? this.data.baseline_specs.frl_m;
    return (
      elevationToSceneY(
        msl,
        this.verticalExaggeration,
        this.datum(),
        this.waterRef,
        this.basinEx
      ) + 1.4
    );
  }

  private lonLatToLocal(lon: number, lat: number): [number, number] {
    const [e, n] = this.geo.wgs84ToUTM(lon, lat);
    return this.geo.utmToLocal(e, n);
  }

  private clearGroup(g: THREE.Group): void {
    g.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite || obj instanceof THREE.Line) {
        if (obj instanceof THREE.Sprite) {
          const mat = obj.material;
          mat.map?.dispose();
          mat.dispose();
        } else if (obj instanceof THREE.Mesh) {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        } else {
          const mat = obj.material;
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
          obj.geometry.dispose();
        }
      }
    });
    g.clear();
  }

  private clearDrawn(): void {
    for (const obj of [this.aoiLine, this.aoiGlow]) {
      if (!obj) continue;
      this.group.remove(obj);
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
    this.aoiLine = null;
    this.aoiGlow = null;
    this.clearGroup(this.polyGroup);
    this.cellsMesh = null;
    this.faceToCell = [];
    this.clearGroup(this.labels);
    this.clearGroup(this.markers);
  }

  private rebuild(): void {
    this.clearDrawn();
    if (!this.payload?.points?.length) return;
    this.cells = buildEtCells(this.payload, istToday());
    this.drawAoi();
    this.drawPolygons();
    this.rebuildPinsAndLabels();
    this.polyGroup.visible = this.polygonsOn;
    this.labels.visible = this.pointsOn;
    this.markers.visible = this.pointsOn;
  }

  private drawPolygons(): void {
    this.clearGroup(this.polyGroup);
    this.cellsMesh = null;
    this.faceToCell = [];
    const y = this.planeY();
    const positions: number[] = [];
    const colors: number[] = [];
    const borderPos: number[] = [];
    const borderCol: number[] = [];
    const halfW = 18;

    const pushStrip = (
      ax: number,
      az: number,
      bx: number,
      bz: number,
      yy: number,
      cr: number,
      cg: number,
      cb: number
    ) => {
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz) || 1;
      const nx = (-dz / len) * halfW;
      const nz = (dx / len) * halfW;
      const yb = yy + 0.35;
      const quad = [
        ax - nx, yb, az - nz, ax + nx, yb, az + nz, bx + nx, yb, bz + nz,
        ax - nx, yb, az - nz, bx + nx, yb, bz + nz, bx - nx, yb, bz - nz
      ];
      borderPos.push(...quad);
      for (let i = 0; i < 6; i++) borderCol.push(cr, cg, cb);
    };

    const colourOf = new Map(etClasses(this.cells, this.variable).map((c) => [c.value, new THREE.Color(c.colour)]));
    this.cells.forEach((cell, ci) => {
      if (cell.ringLonLat.length < 3) return;
      const local = cell.ringLonLat.map(([lon, lat]) => this.lonLatToLocal(lon, lat));
      const selected = cell.id === this.selectedId;
      // Vertex colours are linear; the class colour converts to it
      let { r, g, b } = colourOf.get(valueForCell(cell, this.variable).toFixed(2))!;
      if (selected) {
        r = Math.min(1, r + 0.18);
        g = Math.min(1, g + 0.12);
        b = Math.min(1, b + 0.08);
      }
      const contour = local.map(([x, z]) => new THREE.Vector2(x, z));
      let faces: number[][] = [];
      try {
        faces = THREE.ShapeUtils.triangulateShape(contour, []);
      } catch {
        faces = [];
      }
      if (!faces.length) {
        for (let i = 1; i < local.length - 1; i++) faces.push([0, i, i + 1]);
      }
      for (const face of faces) {
        for (const k of face) {
          const p = local[k];
          if (!p) continue;
          positions.push(p[0], y, p[1]);
          colors.push(r, g, b);
        }
        this.faceToCell.push(ci);
      }
      for (let i = 0; i < local.length; i++) {
        const a = local[i];
        const bp = local[(i + 1) % local.length];
        if (selected) pushStrip(a[0], a[1], bp[0], bp[1], y, 1, 0.9, 0.4);
        else pushStrip(a[0], a[1], bp[0], bp[1], y, 0.06, 0.09, 0.14);
      }
    });

    if (!positions.length) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: false,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        toneMapped: false
      })
    );
    mesh.renderOrder = 8;
    mesh.userData.isEtCells = true;
    this.cellsMesh = mesh;
    this.polyGroup.add(mesh);
    if (borderPos.length) {
      const egeom = new THREE.BufferGeometry();
      egeom.setAttribute('position', new THREE.Float32BufferAttribute(borderPos, 3));
      egeom.setAttribute('color', new THREE.Float32BufferAttribute(borderCol, 3));
      const edges = new THREE.Mesh(
        egeom,
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
          depthWrite: true,
          toneMapped: false
        })
      );
      edges.renderOrder = 9;
      this.polyGroup.add(edges);
    }
  }

  private drawAoi(): void {
    if (!this.payload?.aoi?.length) return;
    const pts = this.payload.aoi.map(([lon, lat]) => {
      const [x, z] = this.lonLatToLocal(lon, lat);
      return new THREE.Vector3(x, this.planeY() + 0.08, z);
    });
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    this.aoiGlow = new THREE.Line(
      g.clone(),
      new THREE.LineBasicMaterial({
        color: AOI_CYAN,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        toneMapped: false
      })
    );
    this.aoiLine = new THREE.Line(
      g,
      new THREE.LineBasicMaterial({ color: AOI_CYAN, depthWrite: false, toneMapped: false })
    );
    this.aoiLine.renderOrder = 24;
    this.aoiGlow.renderOrder = 23;
    this.group.add(this.aoiGlow);
    this.group.add(this.aoiLine);
  }

  private rebuildPinsAndLabels(): void {
    this.clearGroup(this.labels);
    this.clearGroup(this.markers);
    const y = this.planeY();
    for (const cell of this.cells) {
      const [x, z] = this.lonLatToLocal(cell.lon, cell.lat);
      const selected = cell.id === this.selectedId;
      const color = selected ? 0xffe566 : PIN_YELLOW;
      const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false, depthWrite: false });
      const head = new THREE.Mesh(this.pinHeadGeo, mat);
      head.position.set(x, y + 18, z);
      const stem = new THREE.Mesh(this.pinStemGeo, mat);
      stem.position.set(x, y + 8, z);
      stem.rotation.x = Math.PI;
      const ring = new THREE.Mesh(
        this.pinRingGeo,
        new THREE.MeshBasicMaterial({
          color: selected ? 0xffe566 : 0x0f172a,
          side: THREE.DoubleSide,
          toneMapped: false,
          depthWrite: false
        })
      );
      ring.position.set(x, y + 0.2, z);
      ring.scale.setScalar(selected ? 1.15 : 0.85);
      const hit = new THREE.Mesh(
        this.hitGeo,
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false,
          toneMapped: false
        })
      );
      hit.position.set(x, y + 10, z);
      head.userData.etId = cell.id;
      stem.userData.etId = cell.id;
      ring.userData.etId = cell.id;
      hit.userData.etId = cell.id;
      const s = selected ? 1.35 : 1;
      head.scale.setScalar(s);
      stem.scale.setScalar(s);
      head.renderOrder = 28;
      stem.renderOrder = 27;
      ring.renderOrder = 26;
      this.markers.add(stem);
      this.markers.add(head);
      this.markers.add(ring);
      this.markers.add(hit);

      const text =
        selected || this.fullValues
          ? `${cell.id}\nET0 ${cell.et0.toFixed(2)}  WET0 ${cell.wet0.toFixed(2)}`
          : cell.id;
      const sprite = kmlLabel(text, selected);
      sprite.position.set(x + 16, y + 20, z);
      sprite.userData.etLabel = true;
      this.labels.add(sprite);
    }
  }
}
