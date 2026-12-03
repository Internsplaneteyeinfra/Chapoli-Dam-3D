import * as THREE from 'three';
import { loadGltf } from './glbLoader';
import { mergeMeshesForInstancing, MergedPrototype } from './geometryMerge';
import { TreeArchetype } from '../types/vegetation';

const baseUrl = () => {
  const base = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
  return String(base).endsWith('/') ? base : `${base}/`;
};

export interface TreeAssetDef {
  id: string;
  url: string;
  nativeW: number;
  nativeD: number;
  nativeH: number;
}

export interface BuildingAssetDef {
  id: string;
  url: string;
  kind: string;
  nativeW: number;
  nativeD: number;
  nativeH: number;
}

/** Professional tree GLBs used for instanced Western Ghats vegetation. */
export const TREE_ASSETS: TreeAssetDef[] = [
  { id: 'palm', url: 'assets/trees/palm.glb', nativeW: 6, nativeD: 6, nativeH: 10 },
  { id: 'broadleaf', url: 'assets/trees/broadleaf.glb', nativeW: 8, nativeD: 8, nativeH: 9.5 },
  { id: 'conifer', url: 'assets/trees/conifer.glb', nativeW: 10, nativeD: 10, nativeH: 11 },
  { id: 'birch', url: 'assets/trees/birch.glb', nativeW: 4.5, nativeD: 4.5, nativeH: 8.5 },
  { id: 'grass', url: 'assets/trees/grass.glb', nativeW: 2, nativeD: 2, nativeH: 1.6 },
  // High-poly hero canopies — sparse use only (see treeAssetForArchetype)
  { id: 'alantree', url: 'assets/trees/alantree.glb', nativeW: 8, nativeD: 8, nativeH: 12 },
  { id: 'tree', url: 'assets/trees/tree.glb', nativeW: 10, nativeD: 10, nativeH: 14 }
];

/** Professional building kit — OSM footprints pick a model by kind/size. */
export const BUILDING_ASSETS: BuildingAssetDef[] = [
  { id: 'residential/house_01', url: 'assets/buildings/residential/house_01.glb', kind: 'house', nativeW: 10, nativeD: 8, nativeH: 7 },
  { id: 'residential/house_02', url: 'assets/buildings/residential/house_02.glb', kind: 'house', nativeW: 9, nativeD: 9, nativeH: 6.5 },
  { id: 'residential/house_03', url: 'assets/buildings/residential/house_03.glb', kind: 'house', nativeW: 12, nativeD: 7, nativeH: 8 },
  { id: 'residential/row_house_01', url: 'assets/buildings/residential/row_house_01.glb', kind: 'row', nativeW: 18, nativeD: 8, nativeH: 9 },
  { id: 'apartments/apartment_lowrise', url: 'assets/buildings/apartments/apartment_lowrise.glb', kind: 'apt', nativeW: 18, nativeD: 12, nativeH: 14 },
  { id: 'apartments/apartment_midrise', url: 'assets/buildings/apartments/apartment_midrise.glb', kind: 'apt', nativeW: 22, nativeD: 14, nativeH: 24 },
  { id: 'apartments/apartment_highrise', url: 'assets/buildings/apartments/apartment_highrise.glb', kind: 'apt', nativeW: 20, nativeD: 16, nativeH: 42 },
  { id: 'commercial/commercial_01', url: 'assets/buildings/commercial/commercial_01.glb', kind: 'commercial', nativeW: 24, nativeD: 16, nativeH: 12 },
  { id: 'commercial/shop_block_01', url: 'assets/buildings/commercial/shop_block_01.glb', kind: 'shop', nativeW: 20, nativeD: 10, nativeH: 8 },
  { id: 'industrial/warehouse_01', url: 'assets/buildings/industrial/warehouse_01.glb', kind: 'warehouse', nativeW: 30, nativeD: 18, nativeH: 10 }
];

export interface GlbPrototype extends MergedPrototype {
  id: string;
  source: 'glb';
}

const treeCache = new Map<string, Promise<GlbPrototype | null>>();
const buildingCache = new Map<string, Promise<GlbPrototype | null>>();

function assetUrl(rel: string): string {
  return `${baseUrl()}${rel.replace(/^\//, '')}`;
}

function standUpright(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  // If the model is laid on its side (height smaller than footprint), tip it up
  if (size.y > 0 && size.y < Math.max(size.x, size.z) * 0.55) {
    root.rotation.x = -Math.PI / 2;
    root.updateMatrixWorld(true);
  }
}

async function loadPrototype(
  id: string,
  relUrl: string,
  fallback: { nativeW: number; nativeD: number; nativeH: number }
): Promise<GlbPrototype | null> {
  try {
    const gltf = await loadGltf(assetUrl(relUrl));
    standUpright(gltf.scene);
    const merged = mergeMeshesForInstancing(gltf.scene);
    if (merged.nativeH < 0.4) {
      console.warn(`[assets] ${id} rejected — collapsed height`);
      return null;
    }
    // Prefer textured GLB material; ensure double-side off for clean silhouettes
    const mat = merged.material as THREE.MeshStandardMaterial;
    if (mat.isMeshStandardMaterial) {
      mat.side = THREE.FrontSide;
      mat.roughness = Math.max(0.55, mat.roughness ?? 0.85);
      mat.metalness = Math.min(0.15, mat.metalness ?? 0.05);
      mat.vertexColors = false;
    }
    return {
      id,
      geometry: merged.geometry,
      material: merged.material,
      nativeW: merged.nativeW || fallback.nativeW,
      nativeD: merged.nativeD || fallback.nativeD,
      nativeH: merged.nativeH || fallback.nativeH,
      source: 'glb'
    };
  } catch (err) {
    console.warn(`[assets] failed to load ${id}`, err);
    return null;
  }
}

export function loadTreePrototype(id: string): Promise<GlbPrototype | null> {
  if (!treeCache.has(id)) {
    const entry = TREE_ASSETS.find((t) => t.id === id);
    if (!entry) {
      treeCache.set(id, Promise.resolve(null));
    } else {
      treeCache.set(id, loadPrototype(id, entry.url, entry));
    }
  }
  return treeCache.get(id)!;
}

export function loadBuildingPrototype(id: string): Promise<GlbPrototype | null> {
  if (!buildingCache.has(id)) {
    const entry = BUILDING_ASSETS.find((b) => b.id === id);
    if (!entry) {
      buildingCache.set(id, Promise.resolve(null));
    } else {
      buildingCache.set(id, loadPrototype(id, entry.url, entry));
    }
  }
  return buildingCache.get(id)!;
}

export async function preloadTreeAssets(ids?: string[]): Promise<Map<string, GlbPrototype>> {
  const want = ids?.length ? [...new Set(ids)] : TREE_ASSETS.map((t) => t.id);
  const out = new Map<string, GlbPrototype>();
  await Promise.all(
    want.map(async (id) => {
      const p = await loadTreePrototype(id);
      if (p) out.set(id, p);
    })
  );
  return out;
}

export async function preloadBuildingAssets(ids?: string[]): Promise<Map<string, GlbPrototype>> {
  const want = ids?.length ? [...new Set(ids)] : BUILDING_ASSETS.map((b) => b.id);
  const out = new Map<string, GlbPrototype>();
  await Promise.all(
    want.map(async (id) => {
      const p = await loadBuildingPrototype(id);
      if (p) out.set(id, p);
    })
  );
  return out;
}

/** Map catchment tree archetypes onto professional GLB silhouettes. */
export function treeAssetForArchetype(type: TreeArchetype, seed: number): string {
  const r = ((seed * 1.6180339887) % 1 + 1) % 1;
  switch (type) {
    case 'large_canopy':
      // Sparse hero GLBs (~4%) so every professional model appears without crushing FPS
      if (r < 0.02) return 'alantree';
      if (r < 0.04) return 'tree';
      if (r < 0.24) return 'palm';
      if (r < 0.72) return 'broadleaf';
      return 'conifer';
    case 'medium_forest':
      if (r < 0.55) return 'broadleaf';
      if (r < 0.85) return 'conifer';
      return 'birch';
    case 'small_tree':
      if (r < 0.65) return 'birch';
      return 'broadleaf';
    case 'shrub':
    default:
      return 'grass';
  }
}

export function pickBuildingAsset(kind: string, areaM2: number, heightM: number, seed: number): string {
  const k = kind.toLowerCase();
  const pick = (ids: string[]) => ids[Math.abs(seed) % ids.length];

  if (/warehouse|industrial|factory|shed/.test(k) || areaM2 > 1400) {
    return 'industrial/warehouse_01';
  }
  if (/commercial|retail|shop|office/.test(k) || (areaM2 > 280 && heightM < 12 && seed % 5 === 0)) {
    return pick(['commercial/commercial_01', 'commercial/shop_block_01']);
  }
  if (/apartments|residential/.test(k) && areaM2 > 280) {
    if (heightM >= 28) return 'apartments/apartment_highrise';
    if (heightM >= 14) return 'apartments/apartment_midrise';
    return 'apartments/apartment_lowrise';
  }
  if (areaM2 > 900 || heightM > 28) {
    if (heightM >= 28) return 'apartments/apartment_highrise';
    if (heightM >= 14) return 'apartments/apartment_midrise';
    return 'apartments/apartment_lowrise';
  }
  if (areaM2 > 220 && heightM >= 8) {
    return pick(['residential/row_house_01', 'commercial/shop_block_01']);
  }
  if (/house|yes/.test(k) || areaM2 < 220) {
    return pick([
      'residential/house_01',
      'residential/house_02',
      'residential/house_03'
    ]);
  }
  return pick(['residential/house_01', 'residential/house_02', 'residential/house_03']);
}

/** Dark asphalt palette for professional road ribbons (Google Maps–style). */
export const ROAD_ASPHALT: Record<string, string> = {
  motorway: '#1a1a1c',
  trunk: '#1c1c1e',
  primary: '#202022',
  secondary: '#242426',
  tertiary: '#262628',
  residential: '#2a2a2c',
  unclassified: '#2c2c2e',
  living_street: '#2e2e30',
  service: '#323234',
  track: '#3a342c',
  footway: '#3c3a36',
  path: '#3a3834',
  cycleway: '#32363a',
  pedestrian: '#3e3c38'
};

export const ROAD_WIDTH: Record<string, number> = {
  motorway: 14,
  trunk: 12,
  primary: 10,
  secondary: 8.5,
  tertiary: 7,
  residential: 5.5,
  unclassified: 5,
  living_street: 5,
  service: 3.5,
  track: 3,
  footway: 2,
  path: 1.6,
  cycleway: 2.2,
  pedestrian: 3
};
