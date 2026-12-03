import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface MergedPrototype {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  nativeW: number;
  nativeD: number;
  nativeH: number;
}

/**
 * Merge mesh geometries for InstancedMesh.
 * Handles meshopt/quantized GLBs that otherwise collapse to a ~2 m cube.
 */
export function mergeMeshesForInstancing(root: THREE.Object3D): MergedPrototype {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  if (!Number.isFinite(size.x) || size.x <= 0) {
    throw new Error('Empty bounding box');
  }

  const prepared: THREE.BufferGeometry[] = [];
  let material: THREE.Material | null = null;
  let bestIdx = 0;
  let bestVerts = 0;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const g = normalizeGeometry(mesh.geometry, mesh.matrixWorld, box, size);
    if (!g) return;
    prepared.push(g);
    const verts = g.getAttribute('position')?.count || 0;
    if (verts > bestVerts) {
      bestVerts = verts;
      bestIdx = prepared.length - 1;
    }
    if (!material) {
      material = Array.isArray(mesh.material)
        ? mesh.material[0]?.clone()
        : mesh.material?.clone() ?? null;
    }
  });

  if (!prepared.length) throw new Error('No mesh geometries');

  const allHaveUv = prepared.every((g) => !!g.getAttribute('uv'));
  const allHaveColor = prepared.every((g) => !!g.getAttribute('color'));
  if (!allHaveUv || !allHaveColor) {
    for (const g of prepared) {
      if (!allHaveUv) {
        g.deleteAttribute('uv');
        g.deleteAttribute('uv1');
      }
      if (!allHaveColor) g.deleteAttribute('color');
    }
  }

  let merged: THREE.BufferGeometry | null = null;
  if (prepared.length === 1) {
    merged = prepared[0];
  } else {
    merged = mergeGeometries(prepared, false);
    if (!merged) {
      merged = prepared[bestIdx].clone();
      console.warn('mergeGeometries failed — using largest mesh part');
    }
    for (const g of prepared) {
      if (g !== merged) g.dispose();
    }
  }

  if (!merged?.getAttribute('position')) {
    throw new Error('Empty geometry after merge');
  }

  if (!merged.getAttribute('normal')) merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  return {
    geometry: merged,
    material:
      material ||
      new THREE.MeshStandardMaterial({ color: '#b4aea8', roughness: 0.88, metalness: 0.04 }),
    nativeW: size.x,
    nativeD: size.z,
    nativeH: size.y
  };
}

function normalizeGeometry(
  source: THREE.BufferGeometry,
  matrixWorld: THREE.Matrix4,
  box: THREE.Box3,
  size: THREE.Vector3
): THREE.BufferGeometry | null {
  let g = source.clone();
  if (g.index) g = g.toNonIndexed();
  dequantizeAttributes(g);
  g.applyMatrix4(matrixWorld);
  g.translate(-box.min.x - size.x * 0.5, -box.min.y, -box.min.z - size.z * 0.5);

  const keep = new Set(['position', 'normal', 'uv', 'uv1', 'color']);
  for (const name of Object.keys(g.attributes)) {
    if (!keep.has(name)) g.deleteAttribute(name);
  }
  g.clearGroups();
  if (!g.getAttribute('normal')) g.computeVertexNormals();

  const pos = g.getAttribute('position');
  if (!pos || pos.count < 3) {
    g.dispose();
    return null;
  }
  return g;
}

function dequantizeAttributes(geometry: THREE.BufferGeometry) {
  for (const name of ['position', 'normal', 'color', 'uv', 'uv1'] as const) {
    const attr = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (!attr) continue;
    const needsExpand =
      attr.normalized ||
      !(attr.array instanceof Float32Array) ||
      attr.array instanceof Float64Array;
    if (!needsExpand) continue;

    const itemSize = attr.itemSize;
    const count = attr.count;
    const out = new Float32Array(count * itemSize);
    for (let i = 0; i < count; i++) {
      const o = i * itemSize;
      if (itemSize >= 1) out[o] = attr.getX(i);
      if (itemSize >= 2) out[o + 1] = attr.getY(i);
      if (itemSize >= 3) out[o + 2] = attr.getZ(i);
      if (itemSize >= 4) out[o + 3] = attr.getW(i);
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(out, itemSize));
  }
}
