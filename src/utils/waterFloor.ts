import * as THREE from 'three';

const CELL_M = 40;
const keyOf = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768);

interface Coverage {
  y: number;
  cells: Set<number>;
}

const cache = new WeakMap<THREE.BufferGeometry, Coverage | null>();

/** Grid footprint of a flat water mesh, built once per geometry (a level change makes a new one). */
function coverageOf(geo: THREE.BufferGeometry): Coverage | null {
  let found = cache.get(geo);
  if (found !== undefined) return found;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  const index = geo.getIndex();
  found = null;
  if (pos && index) {
    const cells = new Set<number>();
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      const xs = [pos.getX(a), pos.getX(b), pos.getX(c)];
      const zs = [pos.getZ(a), pos.getZ(b), pos.getZ(c)];
      for (let ix = Math.floor(Math.min(...xs) / CELL_M); ix <= Math.floor(Math.max(...xs) / CELL_M); ix++) {
        for (let iz = Math.floor(Math.min(...zs) / CELL_M); iz <= Math.floor(Math.max(...zs) / CELL_M); iz++) {
          cells.add(keyOf(ix, iz));
        }
      }
    }
    if (cells.size) found = { y: pos.getY(index.getX(0)), cells };
  }
  cache.set(geo, found);
  return found;
}

/** Scene height of the visible water at (x, z), or null where no water is drawn there. */
export function waterYAt(groups: (THREE.Object3D | null | undefined)[], x: number, z: number): number | null {
  const key = keyOf(Math.floor(x / CELL_M), Math.floor(z / CELL_M));
  let top: number | null = null;
  for (const group of groups) {
    if (!group?.visible) continue;
    for (const child of group.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible || !(mesh.userData.isWater || mesh.userData.isPermanentWater)) continue;
      const cover = coverageOf(mesh.geometry);
      if (cover?.cells.has(key)) top = Math.max(top ?? cover.y, cover.y);
    }
  }
  return top;
}
