import * as THREE from 'three';
import { VegetationPayload, TreeData } from '../../types/vegetation';
import { elevationToSceneY } from '../../utils/coordinates';
import { GlbPrototype, preloadTreeAssets, treeAssetForArchetype } from '../../utils/sceneAssets';

export interface VegetationLayerOptions {
  visible?: boolean;
  verticalExaggeration: number;
  scaleMultiplier?: number;
  /** Elevations are drawn relative to this datum (0 for Chapoli). */
  verticalDatum?: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
}

interface TreePlacement {
  tree: TreeData;
  assetId: string;
  rotY: number;
}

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
    for (const tree of trees) {
      const assetId = treeAssetForArchetype(tree.type, tree.id);
      const placement: TreePlacement = {
        tree,
        assetId,
        rotY: (tree.id * 1.6180339887) % (Math.PI * 2)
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
      const mat = (proto.material as THREE.Material).clone();
      const mesh = new THREE.InstancedMesh(proto.geometry, mat, list.length);
      mesh.name = `Trees:${assetId}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      mesh.userData = { isVegetation: true, assetId };
      this.group.add(mesh);
      this.meshesByAsset.set(assetId, mesh);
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
        const baseY = this.sceneY(t.elevation);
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
      const baseY = this.sceneY(t.elevation);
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

  private sceneY(elevation: number): number {
    return elevationToSceneY(
      elevation,
      this.options.verticalExaggeration,
      this.options.verticalDatum ?? 0,
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null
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
        const baseY = this.sceneY(tree.elevation);
        const targetH = Math.max(1.2, tree.height) * sm;
        const uniform = targetH / Math.max(0.5, proto.nativeH);
        const crown = tree.type === 'large_canopy' ? 1.25 : tree.type === 'shrub' ? 1.4 : 1.05;
        this.dummy.position.set(tree.localX, baseY, tree.localZ);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(uniform * crown, uniform, uniform * crown);
        this.dummy.updateMatrix();
        mesh.setMatrixAt(i, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  public setVerticalExaggeration(ve: number) {
    if (this.options.verticalExaggeration === ve) return;
    this.options.verticalExaggeration = ve;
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
    const all = [...this.meshesByAsset.values(), ...this.fallbackMeshes];
    for (const mesh of all) {
      // Shared GLB geometries stay cached; only dispose cloned materials / fallback geos
      if (mesh.name.includes('Fallback')) mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
    this.meshesByAsset.clear();
    this.fallbackMeshes = [];
    while (this.group.children.length) this.group.remove(this.group.children[0]);
  }
}
