import * as THREE from 'three';

export interface SpillwayRow {
  left: THREE.Vector3;
  right: THREE.Vector3;
}

export interface SpillwayWaterHandle {
  update: (args: {
    dt: number;
    riverY: number;
    gateGapM: number;
    dischargeAtRow: (i: number) => number;
    velocityAtRow: (i: number) => number;
    riverSpeedMps?: number;
  }) => void;
  dispose: () => void;
  sheet: THREE.Mesh;
}

function makeBlueFlowMap(seed = 1): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, '#065a8a');
  g.addColorStop(0.5, '#087db8');
  g.addColorStop(1, '#065a8a');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 512);
  for (let i = 0; i < 90; i++) {
    const x = ((i * 37 + seed * 13) % 256);
    ctx.strokeStyle = `rgba(101,217,245,${0.08 + (i % 7) * 0.03})`;
    ctx.lineWidth = 1.2 + (i % 4);
    ctx.beginPath();
    let px = x;
    ctx.moveTo(px, 0);
    for (let y = 0; y <= 512; y += 8) {
      px += Math.sin(y * 0.07 + i * 0.4 + seed) * 2.8;
      ctx.lineTo(px, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 40; i++) {
    ctx.strokeStyle = `rgba(255,255,255,${0.06 + Math.random() * 0.16})`;
    ctx.lineWidth = 0.8 + Math.random() * 1.6;
    const x = Math.random() * 256;
    ctx.beginPath();
    let px = x;
    ctx.moveTo(px, 0);
    for (let y = 0; y <= 512; y += 10) {
      px += Math.sin(y * 0.11 + i) * 1.6;
      ctx.lineTo(px, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeFlowNormalMap(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(256, 256);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const n = Math.sin(x * 0.21 + y * 0.07) * 0.5 + Math.sin(x * 0.05 - y * 0.18) * 0.5;
      const nx = 128 + n * 48;
      const ny = 128 + Math.cos(x * 0.13 - y * 0.22) * 48;
      const i = (y * 256 + x) * 4;
      img.data[i] = nx;
      img.data[i + 1] = ny;
      img.data[i + 2] = 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function makeFoamPatchMap(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 7; i++) {
    const x = 28 + Math.random() * 72;
    const y = 28 + Math.random() * 72;
    const rx = 18 + Math.random() * 28;
    const ry = 8 + Math.random() * 16;
    const grd = ctx.createRadialGradient(x, y, 0, x, y, rx);
    grd.addColorStop(0, 'rgba(255,255,250,0.95)');
    grd.addColorStop(0.45, 'rgba(236,232,220,0.55)');
    grd.addColorStop(1, 'rgba(236,232,220,0)');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, Math.random() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const MAX_DEPTH_M = 4.4;

export function createSpillwayWater(
  scene: THREE.Object3D,
  rows: SpillwayRow[],
  riverDirection: THREE.Vector3
): SpillwayWaterHandle {
  if (rows.length < 2) throw new Error('Sample at least two spillway rows');

  const downstream = riverDirection.clone().setY(0);
  if (downstream.lengthSq() === 0) throw new Error('Set the river direction');
  downstream.normalize();
  const across = new THREE.Vector3(-downstream.z, 0, downstream.x);

  const n = rows.length;
  const centers = rows.map(({ left, right }) => left.clone().lerp(right, 0.5));
  const tangents = centers.map((c, i) => {
    const a = centers[Math.max(0, i - 1)];
    const b = centers[Math.min(n - 1, i + 1)];
    const t = b.clone().sub(a);
    if (t.lengthSq() < 1e-8) t.copy(downstream);
    return t.normalize();
  });
  const normals = tangents.map((t) => {
    const nr = new THREE.Vector3().crossVectors(across, t);
    if (nr.lengthSq() < 1e-8) nr.set(0, 1, 0);
    nr.normalize();
    if (nr.y < 0) nr.negate();
    return nr;
  });

  // 4 verts / row: LT, RT, LB, RB
  const positions = new Float32Array(n * 12);
  const uvs = new Float32Array(n * 8);
  const thickAttr = new Float32Array(n * 4);
  const indices: number[] = [];

  for (let i = 0; i < n; i++) {
    const v = i / (n - 1);
    uvs.set([0, v, 1, v, 0, v, 1, v], i * 8);
    if (i === n - 1) continue;
    const a = i * 4;
    const b = (i + 1) * 4;
    // Top
    indices.push(a, b, a + 1, a + 1, b, b + 1);
    // Left (outward)
    indices.push(a, a + 2, b + 2, a, b + 2, b);
    // Right (outward)
    indices.push(a + 1, b + 1, b + 3, a + 1, b + 3, a + 3);
  }
  // Outlet cap under the gate
  indices.push(0, 1, 3, 0, 3, 2);

  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(positions, 3);
  position.setUsage(THREE.DynamicDrawUsage);
  const thickness = new THREE.BufferAttribute(thickAttr, 1);
  thickness.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('thickness', thickness);
  geometry.setIndex(indices);

  const flowMap = makeBlueFlowMap(1);
  const flowMap2 = makeBlueFlowMap(3);
  const normalMap = makeFlowNormalMap();
  const uTime = { value: 0 };
  const uQ = { value: 0 };
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime,
      uQ,
      uFlow: { value: flowMap },
      uFlow2: { value: flowMap2 },
      uNormal: { value: normalMap },
      uDeep: { value: new THREE.Color(0x075078) },
      uMid: { value: new THREE.Color(0x087db8) },
      uHi: { value: new THREE.Color(0x65d9f5) },
      uFoam: { value: new THREE.Color(0xffffff) }
    },
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: `
      attribute float thickness;
      varying vec2 vUv;
      varying float vThick;
      varying vec3 vWorld;
      varying vec3 vN;
      void main() {
        vUv = uv;
        vThick = thickness;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uQ;
      uniform sampler2D uFlow;
      uniform sampler2D uFlow2;
      uniform sampler2D uNormal;
      uniform vec3 uDeep;
      uniform vec3 uMid;
      uniform vec3 uHi;
      uniform vec3 uFoam;
      varying vec2 vUv;
      varying float vThick;
      varying vec3 vWorld;
      varying vec3 vN;
      void main() {
        float qn = clamp(uQ / 80.0, 0.0, 1.0);
        vec2 flowA = vUv * vec2(2.2, 4.4);
        flowA.y -= uTime * (1.35 + qn * 1.1);
        flowA.x += 0.04 * sin(vUv.y * 14.0 + uTime * 3.2);
        vec2 flowB = vUv * vec2(3.6, 7.0);
        flowB.y -= uTime * (2.1 + qn * 1.4);
        flowB.x -= 0.03 * cos(vUv.y * 20.0 - uTime * 4.1);
        vec3 t1 = texture2D(uFlow, flowA).rgb;
        vec3 t2 = texture2D(uFlow2, flowB).rgb;
        vec3 ntex = texture2D(uNormal, flowA * 1.4 + vec2(uTime * 0.08, -uTime * 0.55)).xyz * 2.0 - 1.0;
        vec3 n = normalize(vN + vec3(ntex.x, 0.0, ntex.y) * 0.35);
        vec3 viewDir = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 2.6);
        float depthMix = clamp(vThick * 1.15 + 0.12, 0.0, 1.0);
        vec3 body = mix(uHi, uMid, depthMix);
        body = mix(body, uDeep, depthMix * 0.45);
        body = mix(body, t1, 0.38);
        body = mix(body, t2, 0.18);
        float edge = pow(max(abs(vUv.x - 0.5) * 2.0, 0.0), 2.4);
        float whitewater = (0.18 + 0.55 * qn) * (edge * 0.55 + vThick * 0.7);
        whitewater += 0.22 * qn * smoothstep(0.62, 1.0, vUv.y);
        float spark = pow(max(dot(reflect(-viewDir, n), vec3(0.25, 0.82, 0.5)), 0.0), 48.0);
        body = mix(body, uFoam, clamp(whitewater, 0.0, 0.85));
        body += uHi * fres * 0.35;
        body += vec3(0.92, 0.98, 1.0) * spark * 0.55;
        float alpha = mix(0.62, 0.92, depthMix) * (0.55 + 0.45 * (1.0 - edge * 0.35));
        gl_FragColor = vec4(body, alpha);
      }
    `
  });

  const sheet = new THREE.Mesh(geometry, material);
  sheet.frustumCulled = false;
  sheet.renderOrder = 2;
  sheet.castShadow = false;
  scene.add(sheet);

  const foamMap = makeFoamPatchMap();
  const foamGeometry = new THREE.PlaneGeometry(1, 1);
  foamGeometry.rotateX(-Math.PI / 2);
  const foam = Array.from({ length: 140 }, () => {
    const mesh = new THREE.Mesh(
      foamGeometry,
      new THREE.MeshBasicMaterial({
        map: foamMap,
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        depthTest: false
      })
    );
    mesh.visible = false;
    mesh.renderOrder = 4;
    scene.add(mesh);
    return {
      mesh,
      age: 0,
      lifetime: 0,
      speed: 0,
      drift: 0,
      spin: 0,
      sx: 1,
      sz: 1
    };
  });

  const dropletGeo = new THREE.SphereGeometry(0.055, 6, 5);
  const dropletMat = new THREE.MeshBasicMaterial({
    color: 0xe8f7ff,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    depthTest: true
  });
  const DROP_N = 240;
  const droplets = new THREE.InstancedMesh(dropletGeo, dropletMat, DROP_N);
  droplets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  droplets.frustumCulled = false;
  droplets.renderOrder = 5;
  droplets.count = DROP_N;
  scene.add(droplets);
  const dropPool = Array.from({ length: DROP_N }, () => ({
    alive: false,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    size: 0.06
  }));
  const dummy = new THREE.Object3D();
  const look = new THREE.Vector3();
  dummy.visible = false;
  dummy.scale.set(0, 0, 0);
  dummy.updateMatrix();
  for (let i = 0; i < DROP_N; i++) droplets.setMatrixAt(i, dummy.matrix);
  droplets.instanceMatrix.needsUpdate = true;

  const impact = new THREE.Vector3();
  const pointL = new THREE.Vector3();
  const pointR = new THREE.Vector3();
  const topL = new THREE.Vector3();
  const topR = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  let foamBudget = 0;
  let sprayBudget = 0;
  let nextFoam = 0;
  let nextDrop = 0;

  function update({
    dt,
    riverY,
    gateGapM,
    dischargeAtRow,
    velocityAtRow,
    riverSpeedMps = 1.2
  }: {
    dt: number;
    riverY: number;
    gateGapM: number;
    dischargeAtRow: (i: number) => number;
    velocityAtRow: (i: number) => number;
    riverSpeedMps?: number;
  }) {
    uTime.value += dt;
    const qGate = Math.max(0, dischargeAtRow(0));
    uQ.value = qGate;
    let hasFlow = false;
    let impactFlow = 0;
    let impactWidth = 0;

    let impactIndex = n;
    for (let i = n - 1; i >= 0; i--) {
      if (centers[i].y > riverY + 0.02) {
        impactIndex = i + 1;
        break;
      }
      if (i === 0) impactIndex = 0;
    }
    if (impactIndex < n) {
      const a = centers[Math.max(0, impactIndex - 1)];
      const b = centers[Math.min(n - 1, impactIndex)];
      const denom = Math.max(1e-4, a.y - b.y);
      const t = THREE.MathUtils.clamp((a.y - riverY) / denom, 0, 1);
      impact.copy(a).lerp(b, t);
      impact.y = riverY;
    }

    for (let i = 0; i < n; i++) {
      const { left, right } = rows[i];
      const width = left.distanceTo(right);
      const wetWidth = Math.max(width * 0.92, 0.35);
      const delayed = Math.max(0, dischargeAtRow(i));
      const discharge = Math.max(delayed, qGate > 0.04 ? qGate : 0);
      const velocity = Math.max(0.8, velocityAtRow(i));
      let depth = discharge / (velocity * wetWidth);
      if (i === 0) depth = Math.min(depth, Math.max(0, gateGapM));
      depth = Math.min(MAX_DEPTH_M, Math.max(0, depth));

      const bedY = centers[i].y;
      if (discharge > 0 && i === impactIndex) {
        impactFlow = discharge;
        impactWidth = wetWidth;
      }

      const pastPlunge = i > impactIndex + 3;
      const wet = depth > 0.012 && !pastPlunge;
      hasFlow = hasFlow || wet;
      const nr = normals[i];
      let lift = wet ? depth : 0;
      if (wet && bedY < riverY) {
        lift = Math.max(0.05, riverY - bedY + 0.04);
      }

      const insetBot = wet ? Math.min(0.22, width * 0.035) : 0;
      const insetTop = wet ? Math.min(0.55, 0.08 + lift * 0.06) : 0;
      tmp.copy(right).sub(left).normalize();

      pointL.copy(left).addScaledVector(tmp, insetBot);
      pointR.copy(right).addScaledVector(tmp, -insetBot);
      topL.copy(left).addScaledVector(tmp, insetTop).addScaledVector(nr, lift + 0.012);
      topR.copy(right).addScaledVector(tmp, -insetTop).addScaledVector(nr, lift + 0.012);
      if (!wet) {
        topL.copy(pointL);
        topL.y -= 0.02;
        topR.copy(pointR);
        topR.y -= 0.02;
      }

      const b = i * 4;
      position.setXYZ(b + 0, topL.x, topL.y, topL.z);
      position.setXYZ(b + 1, topR.x, topR.y, topR.z);
      position.setXYZ(b + 2, pointL.x, pointL.y, pointL.z);
      position.setXYZ(b + 3, pointR.x, pointR.y, pointR.z);
      const tn = lift / MAX_DEPTH_M;
      thickAttr[b] = tn;
      thickAttr[b + 1] = tn;
      thickAttr[b + 2] = tn;
      thickAttr[b + 3] = tn;
    }

    sheet.visible = hasFlow;
    position.needsUpdate = true;
    thickness.needsUpdate = true;
    if (hasFlow) geometry.computeVertexNormals();

    if (impactFlow > 0) {
      foamBudget += Math.min(90, 4.0 + Math.sqrt(impactFlow) * 1.8) * dt;
      sprayBudget += Math.min(200, 12 + Math.sqrt(impactFlow) * 4.2) * dt;

      while (foamBudget >= 1) {
        foamBudget -= 1;
        const particle = foam[nextFoam++ % foam.length];
        particle.age = 0;
        particle.lifetime = 2.2 + Math.random() * 3.4;
        particle.speed = riverSpeedMps * (0.55 + Math.random() * 0.9);
        particle.drift = (Math.random() - 0.5) * 1.1;
        particle.spin = (Math.random() - 0.5) * 0.8;
        particle.sx = 1.6 + Math.random() * 2.8;
        particle.sz = 0.7 + Math.random() * 1.8;
        particle.mesh.position
          .copy(impact)
          .addScaledVector(across, (Math.random() - 0.5) * impactWidth * 0.85)
          .addScaledVector(downstream, (Math.random() - 0.5) * 0.5);
        particle.mesh.position.y = riverY + 0.045;
        particle.mesh.rotation.y = Math.atan2(downstream.x, downstream.z) + particle.spin * 0.4;
        particle.mesh.scale.set(particle.sx, 1, particle.sz);
        particle.mesh.visible = true;
      }

      while (sprayBudget >= 1) {
        sprayBudget -= 1;
        const drop = dropPool[nextDrop++ % dropPool.length];
        drop.alive = true;
        drop.size = 0.09 + Math.random() * 0.18;
        drop.pos
          .copy(impact)
          .addScaledVector(across, (Math.random() - 0.5) * impactWidth * 0.7)
          .addScaledVector(downstream, (Math.random() - 0.35) * 0.55);
        drop.pos.y = riverY + 0.08 + Math.random() * 0.25;
        const outward = 1.6 + Math.random() * 4.8;
        drop.vel
          .copy(downstream)
          .multiplyScalar(outward)
          .addScaledVector(across, (Math.random() - 0.5) * 2.4);
        drop.vel.y = 2.4 + Math.random() * 4.6;
      }
    } else {
      foamBudget = 0;
      sprayBudget = 0;
    }

    for (const particle of foam) {
      const { mesh } = particle;
      if (!mesh.visible) continue;
      particle.age += dt;
      if (particle.age >= particle.lifetime) {
        mesh.visible = false;
        continue;
      }
      mesh.position.addScaledVector(downstream, particle.speed * dt);
      mesh.position.addScaledVector(across, particle.drift * dt);
      mesh.position.y = riverY + 0.045;
      const t = particle.age / particle.lifetime;
      const remaining = 1 - t;
      const breakup = 1 + t * 0.55 + Math.sin(t * 9.0 + particle.spin) * 0.12;
      mesh.scale.set(particle.sx * breakup, 1, particle.sz * (1 - t * 0.35));
      (mesh.material as THREE.MeshBasicMaterial).opacity = 0.88 * remaining * remaining;
    }

    let anyDrop = false;
    dummy.quaternion.identity();
    for (let i = 0; i < dropPool.length; i++) {
      const drop = dropPool[i];
      if (drop.alive) {
        drop.vel.y -= 16.5 * dt;
        drop.pos.addScaledVector(drop.vel, dt);
        if (drop.pos.y <= riverY + 0.02 || drop.pos.distanceTo(impact) > 7.5) {
          drop.alive = false;
        }
      }
      dummy.position.set(0, -999, 0);
      dummy.scale.set(0, 0, 0);
      dummy.quaternion.identity();
      if (drop.alive) {
        anyDrop = true;
        const spd = drop.vel.length();
        dummy.position.copy(drop.pos);
        dummy.scale.set(drop.size, drop.size, drop.size * Math.min(2.2, 1.1 + spd * 0.06));
        if (spd > 0.25) {
          look.copy(drop.pos).add(drop.vel);
          dummy.lookAt(look);
        }
      }
      dummy.updateMatrix();
      droplets.setMatrixAt(i, dummy.matrix);
    }
    droplets.visible = anyDrop;
    droplets.instanceMatrix.needsUpdate = true;
  }

  function dispose() {
    scene.remove(sheet);
    geometry.dispose();
    material.dispose();
    flowMap.dispose();
    flowMap2.dispose();
    normalMap.dispose();
    for (const { mesh } of foam) {
      scene.remove(mesh);
      (mesh.material as THREE.Material).dispose();
    }
    foamGeometry.dispose();
    foamMap.dispose();
    scene.remove(droplets);
    dropletGeo.dispose();
    dropletMat.dispose();
    droplets.dispose();
  }

  return { update, dispose, sheet };
}
