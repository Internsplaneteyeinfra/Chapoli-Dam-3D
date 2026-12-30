/** Water seen around the dam in the river view: foam below the gates. */
import * as THREE from 'three';
import { FRL_M } from '../../simulator/pimpalgaonGates';

/** A gate running full, for scaling the foam (m³/s) */
const FULL_GATE_Q = 178;
const PER_GATE = 220;

/**
 * Foam and spray where each gate's water lands, and churning water from there to the river.
 * Everything is in the gated section's own frame: +z downstream.
 */
export function createSpillFoam(structure: THREE.Group, model: THREE.Object3D, apronY: number, endZ: number, flow: THREE.Texture) {
  structure.updateMatrixWorld(true);
  const toes: THREE.Vector3[] = [];
  for (let i = 1; i <= 5; i++) {
    const bay = model.getObjectByName(`Spillway_0${i}`);
    if (!bay) continue;
    const world = new THREE.Box3().setFromObject(bay);
    const local = new THREE.Box3();
    for (let corner = 0; corner < 8; corner++) {
      local.expandByPoint(structure.worldToLocal(new THREE.Vector3(
        corner & 1 ? world.max.x : world.min.x, corner & 2 ? world.max.y : world.min.y, corner & 4 ? world.max.z : world.min.z)));
    }
    toes.push(new THREE.Vector3((local.min.x + local.max.x) / 2, apronY, local.max.z));
  }
  if (!toes.length) return null;

  const puff = document.createElement('canvas');
  puff.width = puff.height = 64;
  const ink = puff.getContext('2d')!;
  const fade = ink.createRadialGradient(32, 32, 2, 32, 32, 30);
  fade.addColorStop(0, 'rgba(255,255,255,0.92)');
  fade.addColorStop(0.45, 'rgba(235,248,255,0.5)');
  fade.addColorStop(1, 'rgba(220,242,255,0)');
  ink.fillStyle = fade;
  ink.fillRect(0, 0, 64, 64);

  const seeds = Float32Array.from({ length: toes.length * PER_GATE * 3 }, Math.random);
  const positions = new Float32Array(toes.length * PER_GATE * 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  const foam = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: 7, map: new THREE.CanvasTexture(puff), transparent: true, opacity: 0.7, depthWrite: false
  }));
  foam.frustumCulled = false;

  const start = Math.min(...toes.map(t => t.z));
  const span = Math.max(...toes.map(t => t.x)) - Math.min(...toes.map(t => t.x)) + 14;
  const ripple = flow.clone();
  ripple.repeat.set(5, 2);
  const pool = new THREE.Mesh(new THREE.PlaneGeometry(span, endZ - start),
    new THREE.MeshLambertMaterial({ map: ripple, color: 0xbfe3f5, transparent: true, depthWrite: false }));
  pool.rotation.x = -Math.PI / 2;
  pool.position.set((toes[0].x + toes[toes.length - 1].x) / 2, apronY + 0.5, (start + endZ) / 2);
  structure.add(pool, foam);
  foam.visible = pool.visible = false;

  const shown = toes.map(() => 0);
  let time = 0;
  return {
    tick(dt: number, discharges: number[]) {
      time += dt;
      let total = 0;
      toes.forEach((toe, gate) => {
        shown[gate] += ((discharges[gate] ?? 0) - shown[gate]) * Math.min(1, dt * 1.2);
        const share = Math.min(1, shown[gate] / FULL_GATE_Q);
        total += share;
        for (let k = 0; k < PER_GATE; k++) {
          const i = (gate * PER_GATE + k) * 3;
          if (share < 0.01 || k > PER_GATE * (0.25 + 0.75 * share)) {
            positions.set([toe.x, toe.y - 50, toe.z], i);
            continue;
          }
          // Each puff is thrown up and carried downstream, then starts again at the toe
          const age = (time * (0.6 + seeds[i] * 0.5) + seeds[i + 1]) % 1;
          const reach = 6 + 22 * share;
          positions.set([
            toe.x + (seeds[i + 2] - 0.5) * (8 + 6 * age),
            toe.y + 1 + 4 * age * (1 - age) * (2 + 9 * share) * (0.4 + seeds[i]),
            toe.z - 3 + age * reach * (0.5 + seeds[i + 1])
          ], i);
        }
      });
      foam.visible = pool.visible = total > 0.01;
      (pool.material as THREE.MeshLambertMaterial).opacity = Math.min(0.92, 0.35 + total / 3);
      ripple.offset.y = (ripple.offset.y - dt * (0.4 + total / 5)) % 1;
      geometry.attributes.position.needsUpdate = true;
    }
  };
}
