import * as THREE from 'three';
import type { SpillwayBayGeom } from './DamEmbankment';

export interface SpillwayReleaseState {
  q_m3s: number;
  opening_m: number;
}

/**
 * Per-gate nappe on the existing downstream face. Thickness, width, aeration
 * and toe spray follow calculated discharge (SIMULATED). Closed gates draw nothing.
 */
export class SpillwayReleaseLayer {
  public group = new THREE.Group();
  private bays: BayFx[] = [];
  private noise: THREE.DataTexture;

  constructor(bayGeoms: SpillwayBayGeom[]) {
    this.group.name = 'SpillwayReleaseLayer';
    this.noise = makeNoiseTex();
    for (const geom of bayGeoms) this.bays.push(this.buildBay(geom));
  }

  private buildBay(geom: SpillwayBayGeom): BayFx {
    const n = geom.chute.length;
    const pos = new Float32Array(n * 2 * 3);
    const uv = new Float32Array(n * 2 * 2);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      uv.set([0, i / Math.max(1, n - 1), 1, i / Math.max(1, n - 1)], i * 4);
      if (i === n - 1) continue;
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    const geo = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(pos, 3);
    position.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', position);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);

    const uniforms = {
      uTime: { value: 0 },
      uAeration: { value: 0 },
      uFlow: { value: 0.02 },
      uNoise: { value: this.noise }
    };
    const mat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        varying float vAlong;
        void main() {
          vUv = uv;
          vAlong = uv.y;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uAeration;
        uniform float uFlow;
        uniform sampler2D uNoise;
        varying vec2 vUv;
        varying float vAlong;
        void main() {
          vec2 f1 = vUv * vec2(3.0, 10.0) + vec2(0.0, -uTime * uFlow * 4.2);
          vec2 f2 = vUv * vec2(8.0, 22.0) + vec2(0.15 * sin(uTime), -uTime * uFlow * 7.5);
          float n1 = texture2D(uNoise, f1).r;
          float n2 = texture2D(uNoise, f2).r;
          float chop = n1 * 0.55 + n2 * 0.45;
          vec3 deep = vec3(0.10, 0.38, 0.55);
          vec3 mid = vec3(0.42, 0.72, 0.82);
          vec3 white = vec3(0.93, 0.96, 0.98);
          vec3 col = mix(deep, mid, chop);
          col = mix(col, white, uAeration * (0.35 + 0.65 * smoothstep(0.35, 0.9, chop)));
          float edge = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
          float foamToe = smoothstep(0.72, 1.0, vAlong) * uAeration;
          col = mix(col, white, foamToe * 0.85);
          float alpha = (0.55 + 0.4 * uAeration) * edge;
          alpha *= 0.35 + 0.65 * smoothstep(0.02, 0.15, chop);
          gl_FragColor = vec4(col, alpha);
        }
      `
    });
    const sheet = new THREE.Mesh(geo, mat);
    sheet.frustumCulled = false;
    sheet.renderOrder = 6;
    sheet.visible = false;
    this.group.add(sheet);

    const dropGeo = new THREE.SphereGeometry(0.55, 5, 4);
    const dropMat = new THREE.MeshBasicMaterial({
      color: 0xf4fbff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    });
    const DROP_N = 80;
    const drops = new THREE.InstancedMesh(dropGeo, dropMat, DROP_N);
    drops.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    drops.frustumCulled = false;
    drops.renderOrder = 7;
    drops.visible = false;
    this.group.add(drops);
    const dummy = new THREE.Object3D();
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    for (let i = 0; i < DROP_N; i++) drops.setMatrixAt(i, dummy.matrix);

    const foamGeo = new THREE.PlaneGeometry(1, 1);
    foamGeo.rotateX(-Math.PI / 2);
    const foamMat = new THREE.MeshBasicMaterial({
      color: 0xe8f2f8,
      transparent: true,
      opacity: 0.0,
      depthWrite: false
    });
    const foam = new THREE.Mesh(foamGeo, foamMat);
    foam.visible = false;
    foam.renderOrder = 5;
    this.group.add(foam);

    return {
      geom,
      sheet,
      position,
      uniforms,
      drops,
      dropState: Array.from({ length: DROP_N }, () => ({
        alive: false,
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        size: 0.4
      })),
      dummy,
      foam,
      foamAge: 0,
      q: 0
    };
  }

  public setDischarges(states: Record<string, SpillwayReleaseState>) {
    for (const bay of this.bays) {
      const s = states[bay.geom.id];
      bay.q = Math.max(0, s?.q_m3s ?? 0);
      const opening = Math.max(0, s?.opening_m ?? 0);
      const wet = bay.q > 0.4 && opening > 0.04;
      bay.sheet.visible = wet;
      if (!wet) {
        bay.drops.visible = false;
        bay.foam.visible = false;
        continue;
      }
      const width = Math.max(1.2, bay.geom.halfWidth * 2);
      const vel = Math.max(3.5, Math.sqrt(Math.max(0.4, bay.q / Math.max(width, 1)) * 9.8));
      let depth = bay.q / (vel * width);
      depth = Math.min(opening, Math.max(0.08, depth));
      depth = Math.min(2.8, depth);
      const aeration = THREE.MathUtils.clamp((bay.q - 8) / 160, 0, 1);
      const half = bay.geom.halfWidth * THREE.MathUtils.lerp(0.22, 0.98, THREE.MathUtils.clamp(bay.q / 90, 0, 1));
      const chute = bay.geom.chute;
      const across = bay.geom.across;
      for (let i = 0; i < chute.length; i++) {
        const t = i / Math.max(1, chute.length - 1);
        const taper = 1 - t * 0.12;
        const lift = depth * (1 - t * 0.35);
        const c = chute[i];
        const hx = across.x * half * taper;
        const hz = across.z * half * taper;
        bay.position.setXYZ(i * 2, c.x - hx, c.y + lift, c.z - hz);
        bay.position.setXYZ(i * 2 + 1, c.x + hx, c.y + lift, c.z + hz);
      }
      bay.position.needsUpdate = true;
      bay.sheet.geometry.computeVertexNormals();
      bay.uniforms.uAeration.value = aeration;
      bay.uniforms.uFlow.value = THREE.MathUtils.clamp(vel * 0.012, 0.02, 0.18);

      const toe = chute[chute.length - 1];
      bay.foam.visible = aeration > 0.05;
      bay.foam.position.set(toe.x, toe.y + 0.4, toe.z);
      const foamS = 4 + aeration * 14 + Math.sqrt(bay.q) * 0.35;
      bay.foam.scale.set(foamS, 1, foamS * 0.7);
      (bay.foam.material as THREE.MeshBasicMaterial).opacity = 0.15 + aeration * 0.45;
    }
  }

  public animate(dt: number) {
    const step = Math.min(0.08, dt);
    for (const bay of this.bays) {
      bay.uniforms.uTime.value += step;
      if (bay.q <= 0.4) continue;
      const chute = bay.geom.chute;
      const toe = chute[chute.length - 1];
      const across = bay.geom.across;
      const down = chute.length > 1
        ? chute[chute.length - 1].clone().sub(chute[Math.max(0, chute.length - 2)]).setY(0)
        : new THREE.Vector3(0, 0, 1);
      if (down.lengthSq() < 1e-6) down.set(1, 0, 0);
      down.normalize();
      const aeration = bay.uniforms.uAeration.value;
      const spawn = (4 + Math.sqrt(bay.q) * 2.2) * step * (0.4 + aeration);
      let budget = spawn;
      const ds = bay.dropState;
      let di = 0;
      while (budget >= 1) {
        budget -= 1;
        while (di < ds.length && ds[di].alive) di++;
        if (di >= ds.length) di = 0;
        const d = ds[di++];
        d.alive = true;
        d.size = 0.25 + Math.random() * 0.7 * (0.4 + aeration);
        d.p.copy(toe).addScaledVector(across, (Math.random() - 0.5) * bay.geom.halfWidth * 1.4);
        d.p.y += 0.4 + Math.random() * 1.2;
        d.v.copy(down).multiplyScalar(2 + Math.random() * 6);
        d.v.addScaledVector(across, (Math.random() - 0.5) * 4);
        d.v.y = 3 + Math.random() * 7 * (0.3 + aeration);
      }
      const dummy = bay.dummy;
      let any = false;
      for (let i = 0; i < ds.length; i++) {
        const d = ds[i];
        dummy.quaternion.identity();
        dummy.position.set(0, -999, 0);
        dummy.scale.set(0, 0, 0);
        if (d.alive) {
          d.v.y -= 22 * step;
          d.p.addScaledVector(d.v, step);
          if (d.p.y <= toe.y + 0.15 || d.p.distanceTo(toe) > 18) d.alive = false;
        }
        if (d.alive) {
          any = true;
          dummy.position.copy(d.p);
          dummy.scale.setScalar(d.size);
        }
        dummy.updateMatrix();
        bay.drops.setMatrixAt(i, dummy.matrix);
      }
      bay.drops.visible = any;
      bay.drops.instanceMatrix.needsUpdate = true;

      bay.foamAge += step;
      bay.foam.rotation.y = Math.sin(bay.foamAge * 0.7) * 0.2;
    }
  }

  public dispose() {
    for (const bay of this.bays) {
      this.group.remove(bay.sheet, bay.drops, bay.foam);
      bay.sheet.geometry.dispose();
      (bay.sheet.material as THREE.Material).dispose();
      bay.drops.geometry.dispose();
      (bay.drops.material as THREE.Material).dispose();
      bay.drops.dispose();
      bay.foam.geometry.dispose();
      (bay.foam.material as THREE.Material).dispose();
    }
    this.noise.dispose();
    this.bays = [];
  }
}

interface BayFx {
  geom: SpillwayBayGeom;
  sheet: THREE.Mesh;
  position: THREE.BufferAttribute;
  uniforms: {
    uTime: { value: number };
    uAeration: { value: number };
    uFlow: { value: number };
    uNoise: { value: THREE.Texture };
  };
  drops: THREE.InstancedMesh;
  dropState: { alive: boolean; p: THREE.Vector3; v: THREE.Vector3; size: number }[];
  dummy: THREE.Object3D;
  foam: THREE.Mesh;
  foamAge: number;
  q: number;
}

function makeNoiseTex(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const n = Math.random() * 255;
    data[i * 4] = n;
    data[i * 4 + 1] = n;
    data[i * 4 + 2] = n;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
