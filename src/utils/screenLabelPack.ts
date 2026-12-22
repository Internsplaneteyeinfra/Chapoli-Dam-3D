import * as THREE from 'three';

export type PackedSprite = {
  sprite: THREE.Sprite;
  /** Higher stays visible when two labels collide. */
  priority: number;
};

const _world = new THREE.Vector3();

function overlaps(
  ax: number, ay: number, aw: number, ah: number,
  bx: number, by: number, bw: number, bh: number,
  pad: number
) {
  return ax - pad < bx + bw && ax + aw + pad > bx && ay - pad < by + bh && ay + ah + pad > by;
}

/**
 * Hide or horizontally stagger 3D sprites that would occupy the same screen pixels.
 */
export function packScreenLabels(
  camera: THREE.Camera,
  viewW: number,
  viewH: number,
  items: PackedSprite[],
  padPx = 8
) {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const ranked = items
    .filter((it) => it.sprite.parent && it.sprite.visible !== undefined)
    .sort((a, b) => b.priority - a.priority);

  for (const it of ranked) {
    it.sprite.getWorldPosition(_world);
    _world.project(camera);
    if (_world.z < -1 || _world.z > 1 || _world.x < -1.15 || _world.x > 1.15 || _world.y < -1.2 || _world.y > 1.2) {
      it.sprite.visible = false;
      continue;
    }
    const map = (it.sprite.material as THREE.SpriteMaterial).map;
    const img = map?.image as { width?: number; height?: number } | undefined;
    const aspect = img?.width && img.height ? img.width / img.height : 2.4;
    const h = 14;
    const w = h * aspect + 8;
    const baseX = (_world.x * 0.5 + 0.5) * viewW - w * 0.5;
    const y = (-_world.y * 0.5 + 0.5) * viewH - h;
    const shifts = [0, w + padPx, -(w + padPx), (w + padPx) * 2, -(w + padPx) * 2];
    let slot = -1;
    for (let s = 0; s < shifts.length; s++) {
      const x = baseX + shifts[s];
      let hit = false;
      for (const b of placed) {
        if (overlaps(x, y, w, h, b.x, b.y, b.w, b.h, padPx)) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        slot = s;
        placed.push({ x, y, w, h });
        break;
      }
    }
    if (slot < 0) {
      it.sprite.visible = false;
      it.sprite.center.set(0.5, 0);
      continue;
    }
    it.sprite.visible = true;
    it.sprite.center.set(0.5 - shifts[slot] / Math.max(w, 1), 0);
  }
}
