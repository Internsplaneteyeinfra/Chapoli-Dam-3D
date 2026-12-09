import * as THREE from 'three';
import type { SpillwayRow } from './spillway-water';

/**
 * Sample the GLB spillway ribbon: each station is 4 verts (L-top, R-top, L-bot, R-bot).
 * Returns world-space wet edges, sorted downstream, left.x <= right.x.
 */
export function sampleSpillwayRows(
  mesh: THREE.Mesh,
  minRiverY: number,
  apronExtra_m = 28
): SpillwayRow[] {
  mesh.updateWorldMatrix(true, false);
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  if (!pos || pos.count < 8) throw new Error(`Spillway ${mesh.name} has too few vertices`);
  if (pos.count % 4 !== 0) {
    return sampleByZBins(mesh, minRiverY, apronExtra_m);
  }

  const rows: SpillwayRow[] = [];
  const stations = pos.count / 4;
  const m = mesh.matrixWorld;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let i = 0; i < stations; i++) {
    a.fromBufferAttribute(pos, i * 4 + 0).applyMatrix4(m);
    b.fromBufferAttribute(pos, i * 4 + 1).applyMatrix4(m);
    let left = a.clone();
    let right = b.clone();
    if (left.x > right.x) {
      const tmp = left;
      left = right;
      right = tmp;
    }
    rows.push({ left, right });
  }
  rows.sort((p, q) => (p.left.z + p.right.z) / 2 - (q.left.z + q.right.z) / 2);
  verifyRows(rows, mesh.name);
  return extendBelowRiver(rows, minRiverY, apronExtra_m);
}

function sampleByZBins(mesh: THREE.Mesh, minRiverY: number, apronExtra_m: number): SpillwayRow[] {
  mesh.updateWorldMatrix(true, false);
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  const m = mesh.matrixWorld;
  const pts: THREE.Vector3[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m);
    pts.push(v.clone());
  }
  pts.sort((a, b) => a.z - b.z);
  const bins = 24;
  const z0 = pts[0].z;
  const z1 = pts[pts.length - 1].z;
  const rows: SpillwayRow[] = [];
  for (let i = 0; i < bins; i++) {
    const za = z0 + ((z1 - z0) * i) / (bins - 1);
    const band = pts.filter((p) => Math.abs(p.z - za) < (z1 - z0) / bins + 0.2);
    if (band.length < 2) continue;
    band.sort((a, b) => a.x - b.x);
    const top = band.slice().sort((a, b) => b.y - a.y);
    const left = top.reduce((p, c) => (c.x < p.x ? c : p), top[0]).clone();
    const right = top.reduce((p, c) => (c.x > p.x ? c : p), top[0]).clone();
    rows.push({ left, right });
  }
  verifyRows(rows, mesh.name);
  return extendBelowRiver(rows, minRiverY, apronExtra_m);
}

export function verifyRows(rows: SpillwayRow[], name: string) {
  if (rows.length < 2) throw new Error(`${name}: need at least two spillway rows`);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].left.x > rows[i].right.x + 1e-4) {
      throw new Error(`${name}: row ${i} left/right swapped`);
    }
    if (i > 0) {
      const zPrev = (rows[i - 1].left.z + rows[i - 1].right.z) * 0.5;
      const zNow = (rows[i].left.z + rows[i].right.z) * 0.5;
      if (zNow + 1e-3 < zPrev) throw new Error(`${name}: rows not monotonic downstream`);
    }
  }
}

function extendBelowRiver(rows: SpillwayRow[], minRiverY: number, extra_m: number): SpillwayRow[] {
  const last = rows[rows.length - 1];
  const lastY = Math.min(last.left.y, last.right.y);
  if (lastY <= minRiverY - 0.15) return rows;
  const n = 8;
  const out = rows.slice();
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const z = last.left.z + t * extra_m;
    const y = THREE.MathUtils.lerp(lastY, minRiverY - 0.55, t);
    out.push({
      left: new THREE.Vector3(last.left.x, y, z),
      right: new THREE.Vector3(last.right.x, y, z)
    });
  }
  const endY = Math.min(out[out.length - 1].left.y, out[out.length - 1].right.y);
  if (endY > minRiverY - 0.05) {
    throw new Error(`spillway toe ${endY.toFixed(2)} is not below river min ${minRiverY}`);
  }
  return out;
}

export function rowTravelTimes_s(rows: SpillwayRow[], velocity_m_s: number): number[] {
  const v = Math.max(0.8, velocity_m_s);
  const times = [0];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1].left.clone().lerp(rows[i - 1].right, 0.5);
    const b = rows[i].left.clone().lerp(rows[i].right, 0.5);
    times.push(times[i - 1] + a.distanceTo(b) / v);
  }
  return times;
}
