import * as THREE from 'three';
import { OsmFeaturesPayload, OsmLinePoint, OsmBridge, OsmBuilding } from '../../types/osm';
import { elevationToSceneY } from '../../utils/coordinates';
import {
  GlbPrototype,
  pickBuildingAsset,
  preloadBuildingAssets,
  ROAD_ASPHALT,
  ROAD_WIDTH
} from '../../utils/sceneAssets';

export interface OsmFeaturesLayerOptions {
  verticalExaggeration: number;
  verticalDatum: number;
  visible?: boolean;
  /** Building heights are multiplied by this so houses read at basin scale (footprints stay true). */
  buildingHeightScale?: number;
  /** Road / river ribbon widths are multiplied by this so they read at basin scale. */
  lineWidthScale?: number;
  waterRefLevel?: number | null;
  /** Must match terrain basin stretch or roads/labels float above the bed. */
  basinExaggeration?: number | null;
  /** OSM stream/river ribbons (off for clean Pimpalgaon basin view). */
  waterwaysVisible?: boolean;
}

const WALL_COLOR = new THREE.Color('#e7dcc6');
const WATERWAY_COLOR = new THREE.Color('#4a90c2');
const DAM_COLOR = new THREE.Color('#cdbb92');
const DECK_COLOR = new THREE.Color('#bdb8ae');
const PARAPET_COLOR = new THREE.Color('#e5e1d8');
const PIER_COLOR = new THREE.Color('#8f8a80');
const DECK_THICKNESS_M = 1.8;
const PIER_SPACING_M = 24;

interface BuildingInstance {
  assetId: string;
  x: number;
  z: number;
  base: number;
  yaw: number;
  footprintW: number;
  footprintD: number;
  heightM: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

/**
 * Buildings, roads, rivers, secondary dams and place labels from OpenStreetMap.
 * Buildings use the professional GLB kit; roads are asphalt ribbons draped on the DEM.
 */
export class OsmFeaturesLayer {
  public group: THREE.Group;
  private options: Required<OsmFeaturesLayerOptions>;
  private meshes: { mesh: THREE.Mesh; ground: Float32Array; lift: Float32Array; liftIsScaled: boolean }[] = [];
  private labels: { sprite: THREE.Sprite; elevation: number; lift: number }[] = [];
  private buildingGroup = new THREE.Group();
  private buildingInstances: BuildingInstance[] = [];
  private buildingMeshes = new Map<string, THREE.InstancedMesh>();
  private buildingPrototypes = new Map<string, GlbPrototype>();
  private dummy = new THREE.Object3D();
  private disposed = false;
  private ready: Promise<void>;

  constructor(payload: OsmFeaturesPayload, options: OsmFeaturesLayerOptions) {
    this.options = {
      visible: true,
      buildingHeightScale: 2,
      lineWidthScale: 2.5,
      waterRefLevel: null,
      basinExaggeration: null,
      waterwaysVisible: true,
      ...options
    };
    this.group = new THREE.Group();
    this.group.name = 'OsmFeaturesGroup';
    this.group.visible = this.options.visible;
    this.buildingGroup.name = 'OsmGlbBuildings';
    this.group.add(this.buildingGroup);

    this.ready = this.buildGlbBuildings(payload);
    this.buildRibbons(payload);
    this.buildBridges(payload.bridges ?? []);
    for (const p of payload.places) {
      this.addLabel(p.name, p.x, p.z, p.elevation, p.kind === 'peak' ? 'peak' : p.kind === 'village' ? 'village' : 'hamlet');
    }
    this.applyHeights();
  }

  public whenReady(): Promise<void> {
    return this.ready;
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

  private async buildGlbBuildings(payload: OsmFeaturesPayload) {
    const hs = this.options.buildingHeightScale;
    const byAsset = new Map<string, BuildingInstance[]>();

    for (const b of payload.buildings) {
      const metrics = footprintMetrics(b);
      if (!metrics) continue;
      const heightM = Math.max(3.5, b.height * hs);
      const assetId = pickBuildingAsset(b.kind, metrics.areaM2, heightM, b.id | 0);
      const inst: BuildingInstance = {
        assetId,
        x: metrics.cx,
        z: metrics.cz,
        base: b.base - 0.4,
        yaw: metrics.yaw,
        footprintW: metrics.width,
        footprintD: metrics.depth,
        heightM,
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1
      };
      if (!byAsset.has(assetId)) byAsset.set(assetId, []);
      byAsset.get(assetId)!.push(inst);
      this.buildingInstances.push(inst);
    }

    if (!this.buildingInstances.length) return;

    const prototypes = await preloadBuildingAssets([...byAsset.keys()]);
    if (this.disposed) return;
    this.buildingPrototypes = prototypes;

    if (!prototypes.size) {
      console.warn('[osm] Building GLBs missing — extruded fallback');
      this.buildExtrudedBuildings(payload);
      return;
    }

    for (const [assetId, list] of byAsset) {
      const proto = prototypes.get(assetId);
      if (!proto || !list.length) continue;
      for (const inst of list) {
        inst.scaleX = Math.max(0.3, inst.footprintW / Math.max(0.5, proto.nativeW));
        inst.scaleZ = Math.max(0.3, inst.footprintD / Math.max(0.5, proto.nativeD));
        inst.scaleY = Math.max(0.35, inst.heightM / Math.max(0.5, proto.nativeH));
      }
      const mat = (proto.material as THREE.Material).clone();
      const mesh = new THREE.InstancedMesh(proto.geometry, mat, list.length);
      mesh.name = `OsmBuilding:${assetId}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.userData = { isBuilding: true, assetId };
      this.buildingGroup.add(mesh);
      this.buildingMeshes.set(assetId, mesh);
    }
    this.updateBuildingMatrices();
  }

  /** Extruded box fallback when GLBs cannot load. */
  private buildExtrudedBuildings(payload: OsmFeaturesPayload) {
    const pos: number[] = [];
    const col: number[] = [];
    const ground: number[] = [];
    const lift: number[] = [];
    const idx: number[] = [];
    const hs = this.options.buildingHeightScale;

    for (const b of payload.buildings) {
      let fp = b.footprint.map(([x, z]) => new THREE.Vector2(x, z));
      if (fp.length < 3) continue;
      if (THREE.ShapeUtils.isClockWise(fp)) fp = fp.reverse();
      const base = b.base - 1.0;
      const top = b.height * hs + 1.0;
      const roof = new THREE.Color(b.roof);

      for (let i = 0; i < fp.length; i++) {
        const a = fp[i];
        const c = fp[(i + 1) % fp.length];
        const v = pos.length / 3;
        for (const [p, h] of [[a, 0], [c, 0], [c, top], [a, top]] as [THREE.Vector2, number][]) {
          pos.push(p.x, 0, p.y);
          ground.push(base);
          lift.push(h);
          const shade = h === 0 ? 0.82 : 1.0;
          col.push(WALL_COLOR.r * shade, WALL_COLOR.g * shade, WALL_COLOR.b * shade);
        }
        idx.push(v, v + 2, v + 1, v, v + 3, v + 2);
      }
      const tris = THREE.ShapeUtils.triangulateShape(fp, []);
      const r0 = pos.length / 3;
      for (const p of fp) {
        pos.push(p.x, 0, p.y);
        ground.push(base);
        lift.push(top);
        col.push(roof.r, roof.g, roof.b);
      }
      for (const [i, j, k] of tris) idx.push(r0 + i, r0 + k, r0 + j);
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.85, metalness: 0.02, side: THREE.FrontSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'OsmBuildingsExtruded';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { isBuilding: true };
    this.group.add(mesh);
    this.meshes.push({ mesh, ground: new Float32Array(ground), lift: new Float32Array(lift), liftIsScaled: false });
    this.applyHeights();
  }

  private updateBuildingMatrices() {
    const byAsset = new Map<string, BuildingInstance[]>();
    for (const inst of this.buildingInstances) {
      if (!byAsset.has(inst.assetId)) byAsset.set(inst.assetId, []);
      byAsset.get(inst.assetId)!.push(inst);
    }
    for (const [assetId, list] of byAsset) {
      const mesh = this.buildingMeshes.get(assetId);
      if (!mesh) continue;
      for (let i = 0; i < list.length; i++) {
        const inst = list[i];
        this.dummy.position.set(inst.x, this.sceneY(inst.base, inst.x, inst.z), inst.z);
        this.dummy.rotation.set(0, inst.yaw, 0);
        this.dummy.scale.set(inst.scaleX, inst.scaleY, inst.scaleZ);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  private buildRibbons(payload: OsmFeaturesPayload) {
    const ws = this.options.lineWidthScale;
    const roads = new RibbonBuilder();
    for (const r of payload.roads) {
      const asphalt = ROAD_ASPHALT[r.kind] || ROAD_ASPHALT.residential;
      const widthM = Math.max(r.width, ROAD_WIDTH[r.kind] || r.width);
      const c = new THREE.Color(asphalt);
      roads.addLine(r.points, widthM * ws, c, r.onDam ? 2.5 : 0.35);
    }
    // Centerline dashes on major carriageways
    const center = new RibbonBuilder();
    for (const r of payload.roads) {
      if (!/^(motorway|trunk|primary|secondary)$/.test(r.kind)) continue;
      const widthM = Math.max(r.width, ROAD_WIDTH[r.kind] || r.width);
      center.addLine(r.points, Math.max(0.35, widthM * 0.06) * ws, new THREE.Color('#f5f0d8'), r.onDam ? 3.0 : 0.55);
    }
    const rivers = new RibbonBuilder();
    if (this.options.waterwaysVisible) {
      for (const w of payload.waterways) rivers.addLine(w.points, w.width * ws, WATERWAY_COLOR, 0.6);
    }
    // Secondary OSM weirs only — primary Pimpalgaon dam is DamEmbankment on way 1302226048
    const dams = new RibbonBuilder();
    for (const d of payload.dams) {
      if (d.kind === 'dam') continue; // never draw a second dam wall / ribbon
      dams.addLine(d.points.map(([x, z, e]) => [x, z, e, true] as OsmLinePoint), 8 * ws, DAM_COLOR, 3.0);
      const mid = d.points[Math.floor(d.points.length / 2)];
      this.addLabel(d.name, mid[0], mid[1], mid[2], 'feature');
    }
    const ribbonLayers: [RibbonBuilder, string, number, number, number][] = [
      [roads, 'OsmRoads', -4, 1, 0.92],
      [center, 'OsmRoadCenterlines', -6, 0.95, 0.65],
      [dams, 'OsmSecondaryDams', -5, 1, 0.88]
    ];
    if (this.options.waterwaysVisible) {
      ribbonLayers.unshift([rivers, 'OsmWaterways', -3, 0.9, 0.35]);
    }
    for (const [builder, name, offset, opacity, roughness] of ribbonLayers) {
      const built = builder.build();
      if (!built) continue;
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness, metalness: name === 'OsmRoads' ? 0.08 : 0.02,
        side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset,
        transparent: opacity < 1, opacity
      });
      const mesh = new THREE.Mesh(built.geometry, mat);
      mesh.name = name;
      mesh.receiveShadow = true;
      mesh.renderOrder = name === 'OsmRoadCenterlines' ? 2 : 1;
      this.group.add(mesh);
      this.meshes.push({ mesh, ground: built.ground, lift: built.lift, liftIsScaled: true });
    }
  }

  /**
   * Bridges: a deck on a straight grade between the abutments (above full level where it
   * crosses the reservoir), parapets on both edges and piers down to the ground or bed.
   */
  private buildBridges(bridges: OsmBridge[]) {
    if (!bridges.length) return;
    const pos: number[] = [];
    const col: number[] = [];
    const ground: number[] = [];
    const lift: number[] = [];
    const idx: number[] = [];
    const ws = this.options.lineWidthScale;
    const vert = (x: number, z: number, elev: number, liftM: number, c: THREE.Color) => {
      pos.push(x, 0, z);
      ground.push(elev);
      lift.push(liftM);
      col.push(c.r, c.g, c.b);
      return pos.length / 3 - 1;
    };
    const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);

    for (const br of bridges) {
      const pts = br.points;
      if (pts.length < 2) continue;
      const half = (br.width * ws) / 2;
      const deckColor = new THREE.Color(br.color).lerp(DECK_COLOR, 0.6);
      // per-point left/right edge offsets
      const edges = pts.map((p, i) => {
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        let dx = next[0] - prev[0];
        let dz = next[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        return { nx: -dz * half, nz: dx * half, dx, dz };
      });
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0, d0] = pts[i];
        const [x1, z1, d1] = pts[i + 1];
        const e0 = edges[i];
        const e1 = edges[i + 1];
        // deck top
        const tl0 = vert(x0 + e0.nx, z0 + e0.nz, d0, 0, deckColor);
        const tr0 = vert(x0 - e0.nx, z0 - e0.nz, d0, 0, deckColor);
        const tl1 = vert(x1 + e1.nx, z1 + e1.nz, d1, 0, deckColor);
        const tr1 = vert(x1 - e1.nx, z1 - e1.nz, d1, 0, deckColor);
        quad(tl0, tr0, tr1, tl1);
        // deck sides (fascia) and parapets
        for (const sgn of [1, -1]) {
          const ax = x0 + sgn * e0.nx, az = z0 + sgn * e0.nz;
          const bx = x1 + sgn * e1.nx, bz = z1 + sgn * e1.nz;
          quad(vert(ax, az, d0, -DECK_THICKNESS_M, DECK_COLOR), vert(bx, bz, d1, -DECK_THICKNESS_M, DECK_COLOR),
            vert(bx, bz, d1, 0, DECK_COLOR), vert(ax, az, d0, 0, DECK_COLOR));
          quad(vert(ax, az, d0, 0, PARAPET_COLOR), vert(bx, bz, d1, 0, PARAPET_COLOR),
            vert(bx, bz, d1, 1.1, PARAPET_COLOR), vert(ax, az, d0, 1.1, PARAPET_COLOR));
        }
        // underside
        quad(vert(x0 - e0.nx, z0 - e0.nz, d0, -DECK_THICKNESS_M, PIER_COLOR), vert(x0 + e0.nx, z0 + e0.nz, d0, -DECK_THICKNESS_M, PIER_COLOR),
          vert(x1 + e1.nx, z1 + e1.nz, d1, -DECK_THICKNESS_M, PIER_COLOR), vert(x1 - e1.nx, z1 - e1.nz, d1, -DECK_THICKNESS_M, PIER_COLOR));
      }
      // piers at regular spacing along the span (not at the abutments)
      let along = 0;
      let nextPier = PIER_SPACING_M;
      for (let i = 1; i < pts.length - 1; i++) {
        along += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (along < nextPier) continue;
        nextPier += PIER_SPACING_M;
        const [x, z, deck, grd] = pts[i];
        if (deck - grd < 2.5) continue;
        const { dx, dz } = edges[i];
        const hw = half * 0.75; // across the deck
        const hl = 1.6;         // along the deck
        const corners: [number, number][] = [
          [x + (-dz) * hw + dx * hl, z + dx * hw + dz * hl],
          [x - (-dz) * hw + dx * hl, z - dx * hw + dz * hl],
          [x - (-dz) * hw - dx * hl, z - dx * hw - dz * hl],
          [x + (-dz) * hw - dx * hl, z + dx * hw - dz * hl]
        ];
        for (let k = 0; k < 4; k++) {
          const [ax, az] = corners[k];
          const [bx, bz] = corners[(k + 1) % 4];
          quad(vert(ax, az, grd - 1, 0, PIER_COLOR), vert(bx, bz, grd - 1, 0, PIER_COLOR),
            vert(bx, bz, deck, -DECK_THICKNESS_M, PIER_COLOR), vert(ax, az, deck, -DECK_THICKNESS_M, PIER_COLOR));
        }
      }
      if (br.name && (br.overReservoir || br.lengthM >= 100)) {
        const mid = pts[Math.floor(pts.length / 2)];
        this.addLabel(br.name, mid[0], mid[1], mid[2], 'feature');
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'OsmBridges';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { isBridge: true };
    this.group.add(mesh);
    // deck thickness / parapet heights are metres, scaled with the terrain like the ribbons
    this.meshes.push({ mesh, ground: new Float32Array(ground), lift: new Float32Array(lift), liftIsScaled: true });
  }

  /** Map-style text label standing above the ground at (x, z). */
  public addLabel(text: string, x: number, z: number, elevation: number, kind: 'village' | 'hamlet' | 'peak' | 'feature') {
    const font = kind === 'village' || kind === 'feature' ? 600 : 500;
    const size = kind === 'village' || kind === 'feature' ? 42 : 34;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.font = `${font} ${size}px system-ui, Segoe UI, sans-serif`;
    const label = kind === 'peak' ? `▲ ${text}` : text;
    const w = Math.ceil(ctx.measureText(label).width) + 28;
    canvas.width = w;
    canvas.height = size + 22;
    ctx.font = `${font} ${size}px system-ui, Segoe UI, sans-serif`;
    ctx.fillStyle = 'rgba(8, 14, 28, 0.72)';
    const r = 12;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, canvas.height, r);
    ctx.fill();
    ctx.fillStyle = kind === 'peak' ? '#fde68a' : kind === 'feature' ? '#bae6fd' : '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 14, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // Constant on-screen size (like map labels), anchored at its bottom edge above the point
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0);
    const screenH = kind === 'village' || kind === 'feature' ? 0.022 : 0.018;
    sprite.scale.set(screenH * (canvas.width / canvas.height), screenH, 1);
    sprite.position.set(x, 0, z);
    sprite.renderOrder = 20;
    sprite.name = `Label:${text}`;
    this.group.add(sprite);
    this.labels.push({ sprite, elevation, lift: kind === 'peak' ? 25 : 40 });
    this.placeLabel(this.labels[this.labels.length - 1]);
  }

  private placeLabel(l: { sprite: THREE.Sprite; elevation: number; lift: number }) {
    l.sprite.position.y = this.sceneY(l.elevation, l.sprite.position.x, l.sprite.position.z) + l.lift;
  }

  private applyHeights() {
    const ve = this.options.verticalExaggeration;
    for (const { mesh, ground, lift, liftIsScaled } of this.meshes) {
      const p = mesh.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        p.setY(i, this.sceneY(ground[i], p.getX(i), p.getZ(i)) + (liftIsScaled ? lift[i] * ve : lift[i]));
      }
      p.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
    }
    for (const l of this.labels) this.placeLabel(l);
  }

  public setVerticalExaggeration(ve: number) {
    if (ve === this.options.verticalExaggeration) return;
    this.options.verticalExaggeration = ve;
    this.applyHeights();
    this.updateBuildingMatrices();
  }

  public setBasinExaggeration(bx: number | null) {
    const next = bx != null && bx > 1 ? bx : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.applyHeights();
    this.updateBuildingMatrices();
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  public dispose() {
    this.disposed = true;
    for (const { mesh } of this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    for (const mesh of this.buildingMeshes.values()) {
      (mesh.material as THREE.Material).dispose();
    }
    this.buildingMeshes.clear();
    while (this.buildingGroup.children.length) this.buildingGroup.remove(this.buildingGroup.children[0]);
    for (const { sprite } of this.labels) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
    }
  }
}

function footprintMetrics(b: OsmBuilding): {
  cx: number; cz: number; width: number; depth: number; areaM2: number; yaw: number;
} | null {
  const fp = b.footprint;
  if (!fp || fp.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let cx = 0, cz = 0;
  for (const [x, z] of fp) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    cx += x; cz += z;
  }
  cx /= fp.length;
  cz /= fp.length;
  const width = Math.max(2, maxX - minX);
  const depth = Math.max(2, maxZ - minZ);
  // Yaw from the longest footprint edge so the house faces along the street
  let bestLen = 0;
  let yaw = 0;
  for (let i = 0; i < fp.length; i++) {
    const a = fp[i];
    const c = fp[(i + 1) % fp.length];
    const dx = c[0] - a[0];
    const dz = c[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len > bestLen) {
      bestLen = len;
      yaw = Math.atan2(dx, dz);
    }
  }
  // Shoelace area
  let area = 0;
  for (let i = 0; i < fp.length; i++) {
    const [x0, z0] = fp[i];
    const [x1, z1] = fp[(i + 1) % fp.length];
    area += x0 * z1 - x1 * z0;
  }
  return { cx, cz, width, depth, areaM2: Math.abs(area) * 0.5, yaw };
}

/** Flat ribbons along polylines, split wherever a point is flagged as not drawn. */
export class RibbonBuilder {
  private pos: number[] = [];
  private col: number[] = [];
  private ground: number[] = [];
  private lift: number[] = [];
  private idx: number[] = [];

  addLine(points: OsmLinePoint[], width: number, color: THREE.Color, lift: number) {
    let run: OsmLinePoint[] = [];
    const flush = () => {
      if (run.length >= 2) this.addRun(run, width, color, lift);
      run = [];
    };
    for (const p of points) {
      if (p[3]) run.push(p);
      else flush();
    }
    flush();
  }

  private addRun(run: OsmLinePoint[], width: number, color: THREE.Color, lift: number) {
    const half = width / 2;
    const start = this.pos.length / 3;
    for (let i = 0; i < run.length; i++) {
      const prev = run[Math.max(0, i - 1)];
      const next = run[Math.min(run.length - 1, i + 1)];
      let dx = next[0] - prev[0];
      let dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      const nx = -dz * half;
      const nz = dx * half;
      const [x, z, e] = run[i];
      this.pos.push(x + nx, 0, z + nz, x - nx, 0, z - nz);
      this.ground.push(e, e);
      this.lift.push(lift, lift);
      this.col.push(color.r, color.g, color.b, color.r, color.g, color.b);
      if (i > 0) {
        const v = start + (i - 1) * 2;
        this.idx.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
      }
    }
  }

  build(): { geometry: THREE.BufferGeometry; ground: Float32Array; lift: Float32Array } | null {
    if (!this.idx.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    geometry.setIndex(this.idx);
    return { geometry, ground: new Float32Array(this.ground), lift: new Float32Array(this.lift) };
  }
}
