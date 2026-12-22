import * as THREE from 'three';
import { OsmFeaturesPayload, OsmLinePoint, OsmBridge, OsmBuilding, OsmRoad } from '../../types/osm';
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
const ASPHALT_COLOR = new THREE.Color('#3c3d40');
const DECK_COLOR = new THREE.Color('#c9c3b6');
const PARAPET_COLOR = new THREE.Color('#e4dfd4');
const PIER_COLOR = new THREE.Color('#8f897c');
const CAP_COLOR = new THREE.Color('#b7b0a3');
const RAIL_COLOR = new THREE.Color('#4b5563');
const DECK_THICKNESS_M = 1.55;
const BARRIER_H_M = 0.95;
const BARRIER_W_M = 0.38;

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
    const rank = (kind: string) => (kind === 'peak' ? 3 : kind === 'village' ? 2 : 1);
    const placed: { x: number; z: number }[] = [];
    for (const p of [...payload.places].sort((a, b) => rank(b.kind) - rank(a.kind))) {
      if (/pimpalgaon\s+jog[ae]/i.test(p.name)) continue;
      if (placed.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < 280)) continue;
      placed.push({ x: p.x, z: p.z });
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
    const joined = connectRoadsToBridges(payload.roads, payload.bridges ?? [], this.options.waterRefLevel);
    const roads = new RibbonBuilder();
    for (const r of joined) {
      const asphalt = ROAD_ASPHALT[r.kind] || ROAD_ASPHALT.residential;
      const widthM = Math.max(r.width, ROAD_WIDTH[r.kind] || r.width);
      const c = new THREE.Color(asphalt);
      roads.addLine(r.points, widthM * ws, c, r.onDam ? 2.5 : 0.35);
    }
    // Centerline dashes on major carriageways
    const center = new RibbonBuilder();
    for (const r of joined) {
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
      if (!/pimpalgaon\s+jog[ae]/i.test(d.name)) this.addLabel(d.name, mid[0], mid[1], mid[2], 'feature');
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
   * Highway / river bridges: cambered asphalt deck above water, crash barriers,
   * abutment walls, circular piers to the bed. FABDEM reads the reservoir as
   * ground, so over-water decks are lifted to a real clearance instead of sitting
   * on the water surface.
   */
  private buildBridges(bridges: OsmBridge[]) {
    if (!bridges.length) return;
    const pos: number[] = [];
    const col: number[] = [];
    const ground: number[] = [];
    const lift: number[] = [];
    const idx: number[] = [];
    const waterRef = this.options.waterRefLevel;
    const widthScale = Math.min(1.4, this.options.lineWidthScale * 0.55);
    const vert = (x: number, z: number, elev: number, liftM: number, c: THREE.Color) => {
      pos.push(x, 0, z);
      ground.push(elev);
      lift.push(liftM);
      col.push(c.r, c.g, c.b);
      return pos.length / 3 - 1;
    };
    const quad = (a: number, b: number, c0: number, d: number) => idx.push(a, b, c0, a, c0, d);

    for (const br of bridges) {
      if (br.points.length < 2) continue;
      const rawPts = densifyBridgePoints(br.points, 6);
      const rawDecks = bridgeDeckProfile(rawPts, br, waterRef);
      const { pts, decks } = extendBridgeOntoApproaches(rawPts, rawDecks, 16);
      const n = pts.length;
      const wet = br.overReservoir || (waterRef != null && pts.some((p) => p[3] < waterRef - 0.8));
      const half = (Math.max(6.2, br.width) * widthScale) / 2;
      const edges = pts.map((_, i) => {
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(n - 1, i + 1)];
        let dx = next[0] - prev[0];
        let dz = next[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        dx /= len;
        dz /= len;
        return { nx: -dz * half, nz: dx * half, dx, dz };
      });

      for (let i = 0; i < n - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const d0 = decks[i];
        const d1 = decks[i + 1];
        const e0 = edges[i];
        const e1 = edges[i + 1];
        const inner = 1 - BARRIER_W_M / Math.max(half, 1);
        const apron = i === 0 || i === n - 2;
        const topLift = apron ? 0.35 : 0.04;
        quad(
          vert(x0 + e0.nx * (apron ? 1 : inner), z0 + e0.nz * (apron ? 1 : inner), d0, topLift, ASPHALT_COLOR),
          vert(x0 - e0.nx * (apron ? 1 : inner), z0 - e0.nz * (apron ? 1 : inner), d0, topLift, ASPHALT_COLOR),
          vert(x1 - e1.nx * (apron ? 1 : inner), z1 - e1.nz * (apron ? 1 : inner), d1, topLift, ASPHALT_COLOR),
          vert(x1 + e1.nx * (apron ? 1 : inner), z1 + e1.nz * (apron ? 1 : inner), d1, topLift, ASPHALT_COLOR)
        );
        quad(
          vert(x0 - e0.nx, z0 - e0.nz, d0, -DECK_THICKNESS_M, PIER_COLOR),
          vert(x0 + e0.nx, z0 + e0.nz, d0, -DECK_THICKNESS_M, PIER_COLOR),
          vert(x1 + e1.nx, z1 + e1.nz, d1, -DECK_THICKNESS_M, PIER_COLOR),
          vert(x1 - e1.nx, z1 - e1.nz, d1, -DECK_THICKNESS_M, PIER_COLOR)
        );
        for (const sgn of [1, -1] as const) {
          const ax = x0 + sgn * e0.nx;
          const az = z0 + sgn * e0.nz;
          const bx = x1 + sgn * e1.nx;
          const bz = z1 + sgn * e1.nz;
          const ix0 = x0 + sgn * e0.nx * inner;
          const iz0 = z0 + sgn * e0.nz * inner;
          const ix1 = x1 + sgn * e1.nx * inner;
          const iz1 = z1 + sgn * e1.nz * inner;
          quad(
            vert(ax, az, d0, -DECK_THICKNESS_M, DECK_COLOR),
            vert(bx, bz, d1, -DECK_THICKNESS_M, DECK_COLOR),
            vert(bx, bz, d1, 0, DECK_COLOR),
            vert(ax, az, d0, 0, DECK_COLOR)
          );
          if (apron) continue;
          quad(
            vert(ax, az, d0, 0, PARAPET_COLOR),
            vert(bx, bz, d1, 0, PARAPET_COLOR),
            vert(bx, bz, d1, BARRIER_H_M, PARAPET_COLOR),
            vert(ax, az, d0, BARRIER_H_M, PARAPET_COLOR)
          );
          quad(
            vert(ix0, iz0, d0, BARRIER_H_M, PARAPET_COLOR),
            vert(ix1, iz1, d1, BARRIER_H_M, PARAPET_COLOR),
            vert(bx, bz, d1, BARRIER_H_M, PARAPET_COLOR),
            vert(ax, az, d0, BARRIER_H_M, PARAPET_COLOR)
          );
          quad(
            vert(ix0, iz0, d0, 0.04, PARAPET_COLOR),
            vert(ix1, iz1, d1, 0.04, PARAPET_COLOR),
            vert(ix1, iz1, d1, BARRIER_H_M, PARAPET_COLOR),
            vert(ix0, iz0, d0, BARRIER_H_M, PARAPET_COLOR)
          );
        }
      }

      const abut0 = Math.max(1, Math.round(16 / 6));
      const abut1 = Math.min(n - 2, n - 1 - Math.max(1, Math.round(16 / 6)));
      addBridgeAbutment(vert, quad, pts[abut0], edges[abut0], decks[abut0], 1);
      addBridgeAbutment(vert, quad, pts[abut1], edges[abut1], decks[abut1], -1);

      const spacing = br.kind === 'trunk' ? 22 : br.kind === 'primary' ? 18 : 16;
      let along = 0;
      let nextPier = Math.min(spacing, br.lengthM * 0.22);
      const pierR = br.kind === 'trunk' ? 1.15 : 0.85;
      for (let i = 1; i < n - 1; i++) {
        along += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        if (along < nextPier) continue;
        if (along > br.lengthM - 12) break;
        nextPier += spacing;
        const [x, z, , gnd] = pts[i];
        const deck = decks[i];
        const bed = pierBedElevation(gnd, waterRef, wet);
        if (deck - bed < 3.2) continue;
        const { dx, dz } = edges[i];
        addCircularPier(vert, quad, x, z, dx, dz, deck, bed, pierR);
        const capW = half * 0.82;
        const capL = 1.35;
        const capH = 0.7;
        const corners: [number, number][] = [
          [x + (-dz) * capW + dx * capL, z + dx * capW + dz * capL],
          [x - (-dz) * capW + dx * capL, z - dx * capW + dz * capL],
          [x - (-dz) * capW - dx * capL, z - dx * capW - dz * capL],
          [x + (-dz) * capW - dx * capL, z + dx * capW - dz * capL]
        ];
        for (let k = 0; k < 4; k++) {
          const [ax, az] = corners[k];
          const [bx, bz] = corners[(k + 1) % 4];
          quad(
            vert(ax, az, deck, -DECK_THICKNESS_M - capH, CAP_COLOR),
            vert(bx, bz, deck, -DECK_THICKNESS_M - capH, CAP_COLOR),
            vert(bx, bz, deck, -DECK_THICKNESS_M, CAP_COLOR),
            vert(ax, az, deck, -DECK_THICKNESS_M, CAP_COLOR)
          );
        }
      }

      // Handrail along the barrier top, posts every ~4 m
      let railAlong = 0;
      let nextPost = 0;
      for (let i = 0; i < n - 1; i++) {
        const seg = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        const e0 = edges[i];
        const [x0, z0] = pts[i];
        const d0 = decks[i];
        if (railAlong >= nextPost) {
          nextPost += 4;
          for (const sgn of [1, -1] as const) {
            const px = x0 + sgn * e0.nx * 0.92;
            const pz = z0 + sgn * e0.nz * 0.92;
            const hx = 0.07 * e0.dx;
            const hz = 0.07 * e0.dz;
            const wx = 0.05 * -e0.dz;
            const wz = 0.05 * e0.dx;
            const c0: [number, number][] = [
              [px - hx - wx, pz - hz - wz],
              [px + hx - wx, pz + hz - wz],
              [px + hx + wx, pz + hz + wz],
              [px - hx + wx, pz - hz + wz]
            ];
            for (let k = 0; k < 4; k++) {
              const [ax, az] = c0[k];
              const [bx, bz] = c0[(k + 1) % 4];
              quad(
                vert(ax, az, d0, BARRIER_H_M, RAIL_COLOR),
                vert(bx, bz, d0, BARRIER_H_M, RAIL_COLOR),
                vert(bx, bz, d0, BARRIER_H_M + 0.55, RAIL_COLOR),
                vert(ax, az, d0, BARRIER_H_M + 0.55, RAIL_COLOR)
              );
            }
          }
        }
        railAlong += seg;
      }

      const label = br.name || (br.kind === 'trunk' ? 'NH61 bridge' : null);
      if (label && (wet || br.lengthM >= 80)) {
        const mid = pts[Math.floor(n / 2)];
        this.addLabel(label, mid[0], mid[1], decks[Math.floor(n / 2)], 'feature');
      }
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.72, metalness: 0.06, side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'OsmBridges';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.renderOrder = 3;
    mesh.userData = { isBridge: true };
    this.group.add(mesh);
    this.meshes.push({ mesh, ground: new Float32Array(ground), lift: new Float32Array(lift), liftIsScaled: true });
  }

  /** Map-style text label standing above the ground at (x, z). */
  public addLabel(text: string, x: number, z: number, elevation: number, kind: 'village' | 'hamlet' | 'peak' | 'feature') {
    // Keep a single large dam title on the chainage pin — drop the short duplicate.
    if (/pimpalgaon\s+jog[ae]/i.test(text)) return;
    const minDist = kind === 'feature' ? 280 : kind === 'village' ? 200 : 160;
    if (this.labels.some((l) => Math.hypot(l.sprite.position.x - x, l.sprite.position.z - z) < minDist)) {
      return;
    }
    const font = kind === 'village' || kind === 'feature' ? 600 : 500;
    const size = 20;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    ctx.font = `${font} ${size}px system-ui, Segoe UI, sans-serif`;
    const label = kind === 'peak' ? `▲ ${text}` : text;
    const w = Math.ceil(ctx.measureText(label).width) + 12;
    canvas.width = w;
    canvas.height = size + 8;
    ctx.font = `${font} ${size}px system-ui, Segoe UI, sans-serif`;
    ctx.fillStyle = 'rgba(10, 26, 36, 0.45)';
    ctx.fillRect(0, 0, w, canvas.height);
    ctx.fillStyle = kind === 'peak' ? '#fde68a' : kind === 'feature' ? '#e2e8f0' : '#f1f5f9';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 6, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // Constant on-screen size (like map labels), anchored at its bottom edge above the point
    const mat = new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false });
    const sprite = new THREE.Sprite(mat);
    sprite.center.set(0.5, 0);
    const screenH = 0.013;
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

  public collectSprites(): THREE.Sprite[] {
    return this.labels.map((l) => l.sprite);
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

const ROAD_BRIDGE_SNAP_M = 28;

function connectRoadsToBridges(
  roads: OsmRoad[],
  bridges: OsmBridge[],
  waterRef: number | null
): OsmRoad[] {
  if (!bridges.length) return roads;
  const out = roads.map((r) => ({ ...r, points: r.points.map((p) => [...p] as OsmLinePoint) }));
  for (const br of bridges) {
    if (br.points.length < 2) continue;
    const bpts = densifyBridgePoints(br.points, 6);
    const decks = bridgeDeckProfile(bpts, br, waterRef);
    const abutments = [
      { x: bpts[0][0], z: bpts[0][1], deck: decks[0] },
      { x: bpts[bpts.length - 1][0], z: bpts[bpts.length - 1][1], deck: decks[decks.length - 1] }
    ];
    const rise = Math.max(
      0,
      abutments[0].deck - Math.min(bpts[0][3], bpts[bpts.length - 1][3]),
      abutments[1].deck - Math.min(bpts[0][3], bpts[bpts.length - 1][3])
    );
    const approachM = Math.min(240, Math.max(br.kind === 'trunk' ? 140 : 70, rise / 0.065));
    for (const ab of abutments) {
      let best: { road: OsmRoad; fromStart: boolean; dist: number } | null = null;
      for (const road of out) {
        const n = road.points.length;
        if (n < 2) continue;
        const d0 = Math.hypot(road.points[0][0] - ab.x, road.points[0][1] - ab.z);
        const d1 = Math.hypot(road.points[n - 1][0] - ab.x, road.points[n - 1][1] - ab.z);
        if (d0 <= ROAD_BRIDGE_SNAP_M && (!best || d0 < best.dist)) best = { road, fromStart: true, dist: d0 };
        if (d1 <= ROAD_BRIDGE_SNAP_M && (!best || d1 < best.dist)) best = { road, fromStart: false, dist: d1 };
      }
      if (best) raiseRoadEndToDeck(best.road, best.fromStart, ab.x, ab.z, ab.deck, approachM, waterRef);
    }
  }
  return out;
}

function raiseRoadEndToDeck(
  road: OsmRoad,
  fromStart: boolean,
  deckX: number,
  deckZ: number,
  deckElev: number,
  approachM: number,
  waterRef: number | null
) {
  let pts = densifyLinePoints(road.points, 8);
  const n0 = pts.length;
  const end = fromStart ? 0 : n0 - 1;
  pts[end][0] = deckX;
  pts[end][1] = deckZ;
  pts[end][3] = true;
  const orig = pts.map((p) => p[2]);
  let acc = 0;
  const step = fromStart ? 1 : -1;
  const last = fromStart ? n0 : -1;
  for (let i = end; i !== last; i += step) {
    if (i !== end) {
      const j = i - step;
      acc += Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    }
    const t = Math.min(1, acc / Math.max(1, approachM));
    const s = t * t * (3 - 2 * t);
    let elev = deckElev * (1 - s) + orig[i] * s;
    if (waterRef != null && acc < approachM) elev = Math.max(elev, waterRef + 0.6);
    pts[i][2] = Math.max(orig[i], elev);
    if (acc < approachM) pts[i][3] = true;
  }
  road.points = pts;
}

function densifyLinePoints(pts: OsmLinePoint[], stepM: number): OsmLinePoint[] {
  if (pts.length < 2) return pts.map((p) => [...p] as OsmLinePoint);
  const out: OsmLinePoint[] = [[...pts[0]] as OsmLinePoint];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / stepM));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        k === n ? b[3] : a[3] && b[3]
      ]);
    }
  }
  return out;
}

function extendBridgeOntoApproaches(
  pts: OsmBridge['points'],
  decks: number[],
  extraM: number
): { pts: OsmBridge['points']; decks: number[] } {
  if (pts.length < 2) return { pts, decks };
  const extend = (from: OsmBridge['points'][number], toward: OsmBridge['points'][number], deck: number): OsmBridge['points'][number] => {
    let dx = from[0] - toward[0];
    let dz = from[1] - toward[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    return [from[0] + dx * extraM, from[1] + dz * extraM, deck, from[3]];
  };
  const start = extend(pts[0], pts[1], decks[0]);
  const end = extend(pts[pts.length - 1], pts[pts.length - 2], decks[decks.length - 1]);
  return {
    pts: [start, ...pts, end],
    decks: [decks[0], ...decks, decks[decks.length - 1]]
  };
}

function densifyBridgePoints(pts: OsmBridge['points'], stepM: number): OsmBridge['points'] {
  if (pts.length < 2) return pts;
  const out: OsmBridge['points'] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / stepM));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t
      ]);
    }
  }
  return out;
}

function bridgeDeckProfile(pts: OsmBridge['points'], br: OsmBridge, waterRef: number | null): number[] {
  const n = pts.length;
  const dist = [0];
  for (let i = 1; i < n; i++) {
    dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const span = dist[n - 1] || 1;
  const clearance = br.kind === 'trunk' ? 5.0 : br.kind === 'primary' ? 4.0 : br.kind === 'tertiary' ? 3.2 : 2.8;
  const wet = br.overReservoir || (waterRef != null && pts.some((p) => p[3] < waterRef - 0.8));
  const minW = wet && waterRef != null ? waterRef + clearance : Number.NEGATIVE_INFINITY;
  const abut = (p: OsmBridge['points'][number]) => {
    const land = waterRef == null || p[3] >= waterRef - 0.5;
    return Math.max(p[2], land ? p[3] + 1.15 : minW, minW);
  };
  const e0 = abut(pts[0]);
  const e1 = abut(pts[n - 1]);
  const camber = wet ? Math.min(2.4, span * 0.012) : Math.min(0.55, span * 0.003);
  return dist.map((s, i) => {
    const t = s / span;
    const grade = e0 + (e1 - e0) * t + camber * Math.sin(Math.PI * t);
    return Math.max(grade, pts[i][3] + 1.35, minW);
  });
}

function pierBedElevation(ground: number, waterRef: number | null, wet: boolean): number {
  if (wet && waterRef != null) return Math.min(ground, waterRef - 10);
  return ground - 0.5;
}

type VertFn = (x: number, z: number, elev: number, liftM: number, c: THREE.Color) => number;
type QuadFn = (a: number, b: number, c: number, d: number) => void;

function addCircularPier(
  vert: VertFn,
  quad: QuadFn,
  x: number,
  z: number,
  dx: number,
  dz: number,
  deck: number,
  bed: number,
  radius: number
) {
  const sides = 10;
  const rx = radius;
  const rz = radius * 0.78;
  const nx = -dz;
  const nz = dx;
  for (let s = 0; s < sides; s++) {
    const a0 = (s / sides) * Math.PI * 2;
    const a1 = ((s + 1) / sides) * Math.PI * 2;
    const p0x = x + Math.cos(a0) * rx * nx + Math.sin(a0) * rz * dx;
    const p0z = z + Math.cos(a0) * rx * nz + Math.sin(a0) * rz * dz;
    const p1x = x + Math.cos(a1) * rx * nx + Math.sin(a1) * rz * dx;
    const p1z = z + Math.cos(a1) * rx * nz + Math.sin(a1) * rz * dz;
    quad(
      vert(p0x, p0z, bed, 0, PIER_COLOR),
      vert(p1x, p1z, bed, 0, PIER_COLOR),
      vert(p1x, p1z, deck, -DECK_THICKNESS_M, PIER_COLOR),
      vert(p0x, p0z, deck, -DECK_THICKNESS_M, PIER_COLOR)
    );
  }
}

function addBridgeAbutment(
  vert: VertFn,
  quad: QuadFn,
  p: OsmBridge['points'][number],
  edge: { nx: number; nz: number; dx: number; dz: number },
  deck: number,
  intoSpan: 1 | -1
) {
  const [x, z, , gnd] = p;
  const bed = Math.min(gnd - 0.2, deck - 2.5);
  const along = 4.2 * intoSpan;
  const flare = 1.15;
  const corners: [number, number][] = [
    [x + edge.nx * flare, z + edge.nz * flare],
    [x - edge.nx * flare, z - edge.nz * flare],
    [x - edge.nx * flare + edge.dx * along, z - edge.nz * flare + edge.dz * along],
    [x + edge.nx * flare + edge.dx * along, z + edge.nz * flare + edge.dz * along]
  ];
  for (let k = 0; k < 4; k++) {
    const [ax, az] = corners[k];
    const [bx, bz] = corners[(k + 1) % 4];
    quad(
      vert(ax, az, bed, 0, CAP_COLOR),
      vert(bx, bz, bed, 0, CAP_COLOR),
      vert(bx, bz, deck, -DECK_THICKNESS_M, CAP_COLOR),
      vert(ax, az, deck, -DECK_THICKNESS_M, CAP_COLOR)
    );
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
