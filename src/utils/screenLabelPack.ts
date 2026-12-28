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
 * Keep every on-screen label readable: a label that would cover another is moved up (or aside)
 * instead of being hidden. Higher priority labels keep their own spot.
 */
export function packScreenLabels(
  camera: THREE.PerspectiveCamera,
  viewW: number,
  viewH: number,
  items: PackedSprite[],
  padPx = 4
) {
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const ranked = items
    .filter((it) => it.sprite.parent)
    .sort((a, b) => b.priority - a.priority);
  // sizeAttenuation is off on map labels, so scale maps straight to screen pixels
  const pxPerUnit = viewH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));

  for (const it of ranked) {
    it.sprite.getWorldPosition(_world);
    _world.project(camera);
    if (_world.z < -1 || _world.z > 1 || _world.x < -1.15 || _world.x > 1.15 || _world.y < -1.2 || _world.y > 1.2) {
      it.sprite.visible = false;
      continue;
    }
    const w = it.sprite.scale.x * pxPerUnit;
    const h = it.sprite.scale.y * pxPerUnit;
    const baseX = (_world.x * 0.5 + 0.5) * viewW - w * 0.5;
    const baseY = (-_world.y * 0.5 + 0.5) * viewH - h;
    // Keep the whole label on screen (the right margin clears the toolbar rail)
    const clampX = (x: number) => Math.max(4, Math.min(x, viewW - w - 44));
    const home = clampX(baseX);
    let atX = home;
    let atY = Math.max(4, baseY);
    search: for (const side of [0, 1, -1]) {
      for (let row = 0; row < 5; row++) {
        const x = clampX(home + side * (w + padPx));
        const y = Math.max(4, baseY - row * (h + padPx));
        if (!placed.some((b) => overlaps(x, y, w, h, b.x, b.y, b.w, b.h, padPx))) {
          atX = x;
          atY = y;
          break search;
        }
      }
    }
    placed.push({ x: atX, y: atY, w, h });
    it.sprite.visible = true;
    it.sprite.center.set(0.5 - (atX - baseX) / Math.max(w, 1), (atY - baseY) / Math.max(h, 1));
  }
}
