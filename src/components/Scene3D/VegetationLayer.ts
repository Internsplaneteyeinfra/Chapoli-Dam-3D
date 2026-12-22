import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { VegetationPayload, TreeData } from '../../types/vegetation';
import { distanceToPolyline, elevationToSceneY } from '../../utils/coordinates';
import { GlbPrototype, preloadTreeAssets, treeAssetForArchetype } from '../../utils/sceneAssets';

export interface VegetationLayerOptions {
  visible?: boolean;
  verticalExaggeration: number;
  scaleMultiplier?: number;
  /** Elevations are drawn relative to this datum (0 for Chapoli). */
  verticalDatum?: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
  /** Keep trees and grass off the dam body. */
  damCentreline?: [number, number][];
  damHalfWidth_m?: number;
}

interface TreePlacement {
  tree: TreeData;
  assetId: string;
  rotY: number;
  /** World matrix of this instance (kept so level-of-detail re-bucketing is a copy, not a rebuild) */
  matrix: THREE.Matrix4;
}

/**
 * Level of detail. The tree GLBs are 13k-67k triangles each; drawing all ~2,400 of them (plus
 * their shadow pass) put ~35 M triangles on the GPU every frame. Only the trees nearest the
 * camera, up to a triangle budget, use the GLB; the rest use a ~100-triangle proxy of the same
 * size and colour. Re-bucketing runs only when the camera has moved, at most every 100 ms.
 */
const NEAR_TRIANGLE_BUDGET = 1_500_000;
const NEAR_MAX_DISTANCE = 900;
const LOD_INTERVAL_MS = 100;

/**
 * Western Ghats vegetation using professional tree GLBs (palm / broadleaf /
 * conifer / birch / grass) instanced at surveyed catchment coordinates.
 */
export class VegetationLayer {
  public group: THREE.Group;
  private payload: VegetationPayload;
  private options: VegetationLayerOptions;
  private dummy = new THREE.Object3D();
  private placements: TreePlacement[] = [];
  private byAsset = new Map<string, TreePlacement[]>();
  private meshesByAsset = new Map<string, THREE.InstancedMesh>();
  /** Low-poly proxies, one InstancedMesh per tree asset */
  private proxyByAsset = new Map<string, THREE.InstancedMesh>();
  private trisByAsset = new Map<string, number>();
  private lodCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private lodAt = 0;
  private lodDirty = true;
  private fallbackMeshes: THREE.InstancedMesh[] = [];
  private prototypes = new Map<string, GlbPrototype>();
  private disposed = false;
  private ready: Promise<void>;

  constructor(payload: VegetationPayload, options: VegetationLayerOptions) {
    this.payload = payload;
    this.options = {
      visible: true,
      scaleMultiplier: 1.0,
      ...options
    };
    this.group = new THREE.Group();
    this.group.name = 'VegetationAndTreesGroup';
    this.group.visible = this.options.visible ?? true;
    this.collectPlacements();
    this.ready = this.buildFromGlbs();
  }

  /** Resolves once professional GLB instances are on the scene (or fallback built). */
  public whenReady(): Promise<void> {
    return this.ready;
  }

  private collectPlacements() {
    const trees = this.payload.trees;
    if (!trees?.length) return;
    const cl = this.options.damCentreline;
    const damHalf = this.options.damHalfWidth_m ?? 0;
    for (const tree of trees) {
      if (cl && cl.length >= 2 && damHalf > 0) {
        const keepOff = damHalf + (tree.crownRadius || 8);
        if (distanceToPolyline(tree.localX, tree.localZ, cl) < keepOff) continue;
      }
      const assetId = treeAssetForArchetype(tree.type, tree.id);
      const placement: TreePlacement = {
        tree,
        assetId,
        rotY: (tree.id * 1.6180339887) % (Math.PI * 2),
        matrix: new THREE.Matrix4()
      };
      this.placements.push(placement);
      if (!this.byAsset.has(assetId)) this.byAsset.set(assetId, []);
      this.byAsset.get(assetId)!.push(placement);
    }
  }

  private async buildFromGlbs() {
    if (!this.placements.length) return;
    const prototypes = await preloadTreeAssets([...this.byAsset.keys()]);
    if (this.disposed) return;
    this.prototypes = prototypes;

    if (!prototypes.size) {
      console.warn('[vegetation] No tree GLBs loaded — procedural fallback');
      this.buildProceduralFallback();
      return;
    }

    for (const [assetId, list] of this.byAsset) {
      const proto = prototypes.get(assetId);
      if (!proto || !list.length) continue;
      const tris = Math.round((proto.geometry.index ? proto.geometry.index.count : proto.geometry.getAttribute('position').count) / 3);
      this.trisByAsset.set(assetId, tris);
      const mat = (proto.material as THREE.Material).clone();
      const nearCap = Math.max(1, Math.min(list.length, Math.ceil(NEAR_TRIANGLE_BUDGET / Math.max(1, tris))));
      const mesh = new THREE.InstancedMesh(proto.geometry, mat, nearCap);
      mesh.name = `Trees:${assetId}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.count = 0;
      mesh.userData = { isVegetation: true, assetId };
      this.group.add(mesh);
      this.meshesByAsset.set(assetId, mesh);

      const proxy = new THREE.InstancedMesh(buildProxyGeometry(proto), new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.85, metalness: 0.02, flatShading: true
      }), list.length);
      proxy.name = `TreesLod:${assetId}`;
      proxy.castShadow = true;
      proxy.receiveShadow = true;
      proxy.count = 0;
      proxy.userData = { isVegetation: true, assetId, lod: true };
      this.group.add(proxy);
      this.proxyByAsset.set(assetId, proxy);
    }
    this.updateMatrices();
  }

  /** Lightweight cones/spheres if GLBs fail to load. */
  private buildProceduralFallback() {
    const foliageMat = new THREE.MeshStandardMaterial({
      roughness: 0.8,
      metalness: 0.04,
      flatShading: true
    });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2b1c, roughness: 0.92 });
    const trunkGeom = new THREE.CylinderGeometry(0.3, 0.45, 1, 5);
    trunkGeom.translate(0, 0.5, 0);
    const canopyGeom = new THREE.IcosahedronGeometry(1, 1);

    const trunks = this.placements.filter((p) => p.tree.type !== 'shrub');
    if (trunks.length) {
      const mesh = new THREE.InstancedMesh(trunkGeom, trunkMat, trunks.length);
      mesh.name = 'TreeTrunksFallback';
      this.group.add(mesh);
      this.fallbackMeshes.push(mesh);
      for (let i = 0; i < trunks.length; i++) {
        const t = trunks[i].tree;
        const sm = this.options.scaleMultiplier ?? 1;
        const baseY = this.sceneY(t.elevation, t.localX, t.localZ);
        const trunkH = t.height * 0.35 * sm;
        const trunkR = Math.max(0.2, t.crownRadius * 0.07) * sm;
        this.dummy.position.set(t.localX, baseY, t.localZ);
        this.dummy.rotation.set(0, trunks[i].rotY, 0);
        this.dummy.scale.set(trunkR, trunkH, trunkR);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    const canopy = new THREE.InstancedMesh(canopyGeom, foliageMat, this.placements.length);
    canopy.name = 'TreeCanopyFallback';
    this.group.add(canopy);
    this.fallbackMeshes.push(canopy);
    for (let i = 0; i < this.placements.length; i++) {
      const t = this.placements[i].tree;
      const sm = this.options.scaleMultiplier ?? 1;
      const baseY = this.sceneY(t.elevation, t.localX, t.localZ);
      const y = t.type === 'shrub' ? baseY + t.height * 0.35 * sm : baseY + t.height * 0.55 * sm;
      this.dummy.position.set(t.localX, y, t.localZ);
      this.dummy.rotation.set(0, this.placements[i].rotY, 0);
      this.dummy.scale.set(t.crownRadius * sm, t.height * 0.35 * sm, t.crownRadius * sm);
      this.dummy.updateMatrix();
      canopy.setMatrixAt(i, this.dummy.matrix);
      canopy.setColorAt(i, new THREE.Color(t.color));
    }
    canopy.instanceMatrix.needsUpdate = true;
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
  }

  /** (x, z) keeps the basin stretch inside the reservoir; the valley below the dam stays at landscape scale */
  private sceneY(elevation: number, x?: number, z?: number): number {
    return elevationToSceneY(
      elevation,
      this.options.verticalExaggeration,
      this.options.verticalDatum ?? 0,
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      x,
      z
    );
  }

  public updateMatrices() {
    if (!this.meshesByAsset.size) return;
    const sm = this.options.scaleMultiplier ?? 1.0;
    for (const [assetId, list] of this.byAsset) {
      const proto = this.prototypes.get(assetId);
      const mesh = this.meshesByAsset.get(assetId);
      if (!proto || !mesh) continue;
      for (let i = 0; i < list.length; i++) {
        const { tree, rotY } = list[i];
        const baseY = this.sceneY(tree.elevation, tree.localX, tree.localZ);
        const targetH = Math.max(1.2, tree.height) * sm;
        const uniform = targetH / Math.max(0.5, proto.nativeH);
        const crown = tree.type === 'large_canopy' ? 1.25 : tree.type === 'shrub' ? 1.4 : 1.05;
        this.dummy.position.set(tree.localX, baseY, tree.localZ);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(uniform * crown, uniform, uniform * crown);
        this.dummy.updateMatrix();
        list[i].matrix.copy(this.dummy.matrix);
      }
    }
    this.lodDirty = true;
    this.applyLod();
  }

  /**
   * Call every frame with the camera; re-buckets near / proxy trees only when the camera has
   * moved noticeably, at most every LOD_INTERVAL_MS.
   */
  public updateLod(camera: THREE.Camera) {
    if (!this.meshesByAsset.size || !this.group.visible) return;
    const now = performance.now();
    if (!this.lodDirty && now - this.lodAt < LOD_INTERVAL_MS) return;
    const moved = camera.position.distanceTo(this.lodCamPos);
    if (!this.lodDirty && moved < 15) return;
    this.lodCamPos.copy(camera.position);
    this.lodAt = now;
    this.lodDirty = false;
    this.applyLod();
  }

  private applyLod() {
    if (!this.meshesByAsset.size) return;
    const cam = this.lodCamPos;
    const haveCam = Number.isFinite(cam.x);
    const order = this.placements.map((p, i) => {
      const e = p.matrix.elements;
      const d2 = haveCam ? (e[12] - cam.x) ** 2 + (e[13] - cam.y) ** 2 + (e[14] - cam.z) ** 2 : Infinity;
      return { i, d2 };
    });
    order.sort((a, b) => a.d2 - b.d2);
    const nearCount = new Map<string, number>();
    const farCount = new Map<string, number>();
    let budget = NEAR_TRIANGLE_BUDGET;
    const maxD2 = NEAR_MAX_DISTANCE * NEAR_MAX_DISTANCE;
    for (const { i, d2 } of order) {
      const p = this.placements[i];
      const near = this.meshesByAsset.get(p.assetId);
      const far = this.proxyByAsset.get(p.assetId);
      if (!near || !far) continue;
      const tris = this.trisByAsset.get(p.assetId) ?? 0;
      const n = nearCount.get(p.assetId) ?? 0;
      if (d2 <= maxD2 && tris <= budget && n < near.instanceMatrix.count) {
        near.setMatrixAt(n, p.matrix);
        nearCount.set(p.assetId, n + 1);
        budget -= tris;
      } else {
        const f = farCount.get(p.assetId) ?? 0;
        far.setMatrixAt(f, p.matrix);
        farCount.set(p.assetId, f + 1);
      }
    }
    for (const [assetId, mesh] of this.meshesByAsset) {
      mesh.count = nearCount.get(assetId) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      const proxy = this.proxyByAsset.get(assetId)!;
      proxy.count = farCount.get(assetId) ?? 0;
      proxy.instanceMatrix.needsUpdate = true;
      proxy.computeBoundingSphere();
    }
  }

  public setVerticalExaggeration(ve: number) {
    if (this.options.verticalExaggeration === ve) return;
    this.options.verticalExaggeration = ve;
    this.updateMatrices();
  }

  public setBasinExaggeration(bx: number | null) {
    const next = bx != null && bx > 1 ? bx : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.updateMatrices();
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  public setScaleMultiplier(scale: number) {
    this.options.scaleMultiplier = scale;
    this.updateMatrices();
  }

  public dispose() {
    this.disposed = true;
    const all = [...this.meshesByAsset.values(), ...this.proxyByAsset.values(), ...this.fallbackMeshes];
    for (const mesh of all) {
      // Shared GLB geometries stay cached; only dispose cloned materials / fallback / proxy geos
      if (mesh.name.includes('Fallback') || mesh.name.startsWith('TreesLod:')) mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
    this.meshesByAsset.clear();
    this.proxyByAsset.clear();
    this.fallbackMeshes = [];
    while (this.group.children.length) this.group.remove(this.group.children[0]);
  }
}

/** Proxy canopy colour: the model's foliage colour, or a leaf green when that is a pale bark tone. */
function foliageColor(proto: GlbPrototype): THREE.Color {
  const c = rawFoliageColor(proto);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  // merged GLBs keep their first material; for birch that is the pale bark, not the leaves
  return hsl.s < 0.18 && hsl.l > 0.45 ? new THREE.Color(0x5f8f3e) : c;
}

/** Average colour of a prototype's foliage (vertex colours if present, else its material colour). */
function rawFoliageColor(proto: GlbPrototype): THREE.Color {
  const col = proto.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
  const pos = proto.geometry.getAttribute('position') as THREE.BufferAttribute;
  if (col) {
    // top half of the model = canopy
    let r = 0, g = 0, b = 0, n = 0;
    const box = proto.geometry.boundingBox ?? (proto.geometry.computeBoundingBox(), proto.geometry.boundingBox!);
    const mid = (box.min.y + box.max.y) / 2;
    for (let i = 0; i < col.count; i += 7) {
      if (pos.getY(i) < mid) continue;
      r += col.getX(i); g += col.getY(i); b += col.getZ(i); n++;
    }
    if (n) return new THREE.Color(r / n, g / n, b / n);
  }
  const m = proto.material as THREE.MeshStandardMaterial;
  const base = m.color ? m.color.clone() : new THREE.Color(0x3f6b34);
  // Textured models carry their colour in the map (material colour is often white): average it
  const img = m.map?.image as CanvasImageSource | undefined;
  if (img) {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, 16, 16);
      const px = ctx.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 128) continue; // skip transparent leaf-card pixels
        r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
      }
      if (n) {
        const tex = new THREE.Color().setRGB(r / n / 255, g / n / 255, b / n / 255, THREE.SRGBColorSpace);
        return base.multiply(tex);
      }
    } catch {
      /* unreadable texture: fall back to the material colour */
    }
  }
  return base;
}

/** ~100-triangle tree of the prototype's size: a 6-sided trunk and a faceted canopy. */
function buildProxyGeometry(proto: GlbPrototype): THREE.BufferGeometry {
  const box = proto.geometry.boundingBox ?? (proto.geometry.computeBoundingBox(), proto.geometry.boundingBox!);
  const h = Math.max(0.5, box.max.y - box.min.y);
  const w = Math.max(0.3, Math.max(box.max.x - box.min.x, box.max.z - box.min.z));
  const cxm = (box.min.x + box.max.x) / 2;
  const czm = (box.min.z + box.max.z) / 2;
  const trunkH = h * 0.45;
  const trunk = new THREE.CylinderGeometry(w * 0.035, w * 0.05, trunkH, 6, 1);
  trunk.translate(cxm, box.min.y + trunkH / 2, czm);
  const canopy = new THREE.IcosahedronGeometry(1, 1);
  canopy.scale(w * 0.46, h * 0.36, w * 0.46);
  canopy.translate(cxm, box.min.y + h * 0.62, czm);
  const leaf = foliageColor(proto);
  const paint = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g.index ? g.toNonIndexed() : g;
  };
  const parts = [paint(trunk, new THREE.Color(0x4a3524)), paint(canopy, leaf)];
  for (const g of parts) { g.deleteAttribute('uv'); }
  const merged = mergeGeometries(parts, false)!;
  merged.computeVertexNormals();
  merged.computeBoundingSphere();
  return merged;
}
