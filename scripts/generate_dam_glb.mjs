/**
 * Pure Node GLB writer — realistic gravity-dam spillway for Dam Discharge Simulator.
 * Builds tapered piers, service bridge, curved spillway faces, broad apron, grass banks,
 * and embeds procedural PBR textures.
 *
 *   node scripts/generate_dam_glb.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'dam.json'), 'utf8'));
const OUT = path.join(ROOT, 'public', 'models', 'dam.glb');

const MAT = {
  concrete: 0,
  concreteWet: 1,
  steel: 2,
  grass: 3,
  soil: 4,
  waterUp: 5,
  waterDn: 6,
  rail: 7,
  roof: 8
};

function bayCenters(cfg) {
  const g = cfg.geometry;
  const gates = cfg.gates;
  const pier = g.pierThickness_m;
  const bayW = gates[0].width_m;
  const n = gates.length;
  const span = n * bayW + (n + 1) * pier;
  const x0 = -span / 2 + pier + bayW / 2;
  return Array.from({ length: n }, (_, i) => x0 + i * (bayW + pier));
}

/** CRC32 for PNG */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function makeConcreteTex(w = 256, h = 256, wet = false) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = hash2(x * 0.07, y * 0.07) * 0.5 + hash2(x * 0.21, y * 0.19) * 0.3;
      const streak = Math.pow(Math.max(0, Math.sin((x + y * 0.15) * 0.35) * 0.5 + hash2(x * 0.4, y) * 0.5), 2);
      const algae = wet ? streak * 0.35 : streak * 0.12 * (y / h);
      let r = 168 + n * 28 - algae * 40;
      let g = 170 + n * 26 - algae * 18;
      let b = 172 + n * 24 - algae * 8;
      if (wet) {
        r -= 28;
        g -= 22;
        b -= 16;
      }
      // Formwork seams
      if (x % 64 < 2 || y % 48 < 1) {
        r -= 18;
        g -= 18;
        b -= 18;
      }
      const i = (y * w + x) * 4;
      rgba[i] = Math.max(0, Math.min(255, r));
      rgba[i + 1] = Math.max(0, Math.min(255, g));
      rgba[i + 2] = Math.max(0, Math.min(255, b));
      rgba[i + 3] = 255;
    }
  }
  return encodePNG(w, h, rgba);
}
function makeSteelTex(w = 128, h = 128) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const rib = Math.abs(Math.sin((y / h) * Math.PI * 8)) < 0.12 ? 18 : 0;
      const n = hash2(x * 0.3, y * 0.3) * 14;
      const i = (y * w + x) * 4;
      rgba[i] = 32 + n + rib;
      rgba[i + 1] = 34 + n + rib;
      rgba[i + 2] = 38 + n + rib;
      rgba[i + 3] = 255;
    }
  }
  return encodePNG(w, h, rgba);
}
function makeGrassTex(w = 256, h = 256) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = hash2(x * 0.4, y * 0.4);
      const i = (y * w + x) * 4;
      rgba[i] = 55 + n * 35;
      rgba[i + 1] = 75 + n * 45;
      rgba[i + 2] = 42 + n * 25;
      rgba[i + 3] = 255;
    }
  }
  return encodePNG(w, h, rgba);
}

function boxMesh(sx, sy, sz, x, y, z, rx = 0) {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const cos = Math.cos(rx);
  const sin = Math.sin(rx);
  const local = [
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]
  ];
  const positions = [];
  const uvs = [];
  for (const [lx, ly, lz] of local) {
    const ry = ly * cos - lz * sin;
    const rz = ly * sin + lz * cos;
    positions.push(lx + x, ry + y, rz + z);
    uvs.push((lx / sx) + 0.5, (ly / sy) + 0.5);
  }
  const indices = [
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
    0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
    2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0
  ];
  return { positions, indices, uvs };
}

/** Tapered pier: wider at base, thinner at top; deeper upstream-to-downstream */
function taperedPier(bottomW, topW, height, depthUS, depthDS, x, yBottom, zCenter) {
  const positions = [];
  const uvs = [];
  const hwB = bottomW / 2;
  const hwT = topW / 2;
  const z0 = zCenter - depthUS;
  const z1 = zCenter + depthDS;
  const y0 = yBottom;
  const y1 = yBottom + height;
  // 8 corners: bottom then top
  const corners = [
    [-hwB, y0, z0], [hwB, y0, z0], [hwB, y0, z1], [-hwB, y0, z1],
    [-hwT, y1, z0], [hwT, y1, z0], [hwT, y1, z1], [-hwT, y1, z1]
  ];
  for (const [px, py, pz] of corners) {
    positions.push(px + x, py, pz);
    uvs.push((px + hwB) / bottomW, (py - y0) / height);
  }
  const indices = [
    0, 1, 2, 0, 2, 3, // bottom
    4, 6, 5, 4, 7, 6, // top
    0, 4, 5, 0, 5, 1, // US
    1, 5, 6, 1, 6, 2, // R
    2, 6, 7, 2, 7, 3, // DS
    3, 7, 4, 3, 4, 0  // L
  ];
  return { positions, indices, uvs };
}

/** Ogee / curved spillway face as a thick ribbon for one bay */
function spillwayFace(cx, bayW, sillY, twY, zStart, zEnd, segs = 24) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const half = bayW * 0.48;
  const thick = 0.55;
  const drop = sillY - twY;

  function profile(t) {
    // Smooth ogee: steep near gate, flattens into apron
    const z = zStart + t * (zEnd - zStart);
    let y;
    if (t < 0.5) {
      const u = t / 0.5;
      y = sillY - drop * (0.15 * u + 0.85 * u * u);
    } else {
      const u = (t - 0.5) / 0.5;
      const yMid = sillY - drop * 0.575;
      y = yMid + (twY + 0.15 - yMid) * (1 - Math.pow(1 - u, 2));
    }
    return { y, z };
  }

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const { y, z } = profile(t);
    // Surface + underside
    positions.push(cx - half, y, z);
    positions.push(cx + half, y, z);
    positions.push(cx - half, y - thick, z);
    positions.push(cx + half, y - thick, z);
    uvs.push(0, t, 1, t, 0, t, 1, t);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    // Top face
    indices.push(a, a + 1, b + 1, a, b + 1, b);
    // Bottom
    indices.push(a + 2, b + 2, b + 3, a + 2, b + 3, a + 3);
    // Sides
    indices.push(a, b, b + 2, a, b + 2, a + 2);
    indices.push(a + 1, a + 3, b + 3, a + 1, b + 3, b + 1);
  }
  return { positions, indices, uvs, profile };
}

function spillwayPathPoints(sillY, twY, zStart, zEnd, segs = 20) {
  const pts = [];
  const drop = sillY - twY;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = zStart + t * (zEnd - zStart);
    let y;
    if (t < 0.5) {
      const u = t / 0.5;
      y = sillY - drop * (0.15 * u + 0.85 * u * u);
    } else {
      const u = (t - 0.5) / 0.5;
      const yMid = sillY - drop * 0.575;
      y = yMid + (twY + 0.15 - yMid) * (1 - Math.pow(1 - u, 2));
    }
    pts.push([y, z]);
  }
  return pts;
}

/** Sloping grassy bank heightfield (hides boxy edges) */
function bankTerrain(side, x0, x1, z0, z1, yWater, yCrest, nx = 12, nz = 16) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const sign = side < 0 ? -1 : 1;
  for (let iz = 0; iz <= nz; iz++) {
    for (let ix = 0; ix <= nx; ix++) {
      const u = ix / nx;
      const v = iz / nz;
      const x = x0 + (x1 - x0) * u;
      const z = z0 + (z1 - z0) * v;
      // Higher near abutment (outer), lower toward river / dam
      const edge = Math.pow(u, 1.1);
      const along = 0.35 + 0.65 * Math.sin(v * Math.PI);
      const noise = (hash2(ix * 1.7, iz * 2.3) - 0.5) * 1.8;
      const y = yWater + 1.2 + edge * (yCrest - yWater - 2) * along + noise;
      positions.push(x, y, z);
      uvs.push(u * 3, v * 3);
    }
  }
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iz * (nx + 1) + ix;
      const b = a + 1;
      const c = a + (nx + 1);
      const d = c + 1;
      if (sign < 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
  }
  return { positions, indices, uvs };
}

function mergeMeshes(parts) {
  const positions = [];
  const uvs = [];
  const indices = [];
  let offset = 0;
  for (const p of parts) {
    positions.push(...p.positions);
    if (p.uvs) uvs.push(...p.uvs);
    else {
      for (let i = 0; i < p.positions.length / 3; i++) uvs.push(0, 0);
    }
    for (const idx of p.indices) indices.push(idx + offset);
    offset += p.positions.length / 3;
  }
  return { positions, indices, uvs };
}

function buildModel(cfg) {
  const g = cfg.geometry;
  const gates = cfg.gates;
  const centers = bayCenters(cfg);
  const crestY = g.crestElevation_m;
  const sillY = g.sillElevation_m;
  const foundY = g.foundationElevation_m;
  const pierT = g.pierThickness_m;
  const bayW = gates[0].width_m;
  const gateH = gates[0].height_m;
  const twY = g.tailwaterElevation_m;
  const resY = g.reservoirElevation_m;
  const n = gates.length;
  const span = n * bayW + (n + 1) * pierT;
  const pierX0 = -span / 2 + pierT / 2;
  const riverLen = g.riverLength_m ?? 95;
  const resLen = g.reservoirLength_m ?? 120;

  // Gate plane recessed under bridge
  const gateZ = 2.0;
  const spillZ0 = 3.2;
  const spillZ1 = 36;
  const apronZ1 = 58;

  const texConcrete = makeConcreteTex(256, 256, false);
  const texConcreteWet = makeConcreteTex(256, 256, true);
  const texSteel = makeSteelTex();
  const texGrass = makeGrassTex();

  const nodes = [];
  const meshes = [];
  const accessors = [];
  const bufferViews = [];
  const images = [];
  const textures = [];
  const binParts = [];
  let binOffset = 0;

  const materials = [
    {
      name: 'AgedConcrete',
      pbrMetallicRoughness: {
        baseColorFactor: [0.88, 0.89, 0.9, 1],
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: 0.88
      }
    },
    {
      name: 'WetConcrete',
      pbrMetallicRoughness: {
        baseColorFactor: [0.72, 0.74, 0.75, 1],
        baseColorTexture: { index: 1 },
        metallicFactor: 0,
        roughnessFactor: 0.68
      }
    },
    {
      name: 'SteelGate',
      pbrMetallicRoughness: {
        baseColorFactor: [0.22, 0.23, 0.25, 1],
        baseColorTexture: { index: 2 },
        metallicFactor: 0.45,
        roughnessFactor: 0.42
      }
    },
    {
      name: 'Grass',
      pbrMetallicRoughness: {
        baseColorFactor: [0.42, 0.48, 0.34, 1],
        baseColorTexture: { index: 3 },
        metallicFactor: 0,
        roughnessFactor: 0.95
      }
    },
    {
      name: 'SoilRock',
      pbrMetallicRoughness: { baseColorFactor: [0.42, 0.38, 0.32, 1], metallicFactor: 0, roughnessFactor: 0.96 }
    },
    {
      name: 'ReservoirWater',
      pbrMetallicRoughness: { baseColorFactor: [0.38, 0.45, 0.43, 1], metallicFactor: 0, roughnessFactor: 0.12 }
    },
    {
      name: 'Tailwater',
      pbrMetallicRoughness: { baseColorFactor: [0.34, 0.42, 0.4, 1], metallicFactor: 0, roughnessFactor: 0.15 }
    },
    {
      name: 'DarkRail',
      pbrMetallicRoughness: { baseColorFactor: [0.12, 0.13, 0.14, 1], metallicFactor: 0.55, roughnessFactor: 0.4 }
    },
    {
      name: 'ShelterRoof',
      pbrMetallicRoughness: { baseColorFactor: [0.72, 0.58, 0.38, 1], metallicFactor: 0, roughnessFactor: 0.75 }
    }
  ];

  function align4(n) { return (n + 3) & ~3; }

  function addBufferData(bytes, target) {
    const padded = Buffer.alloc(align4(bytes.length));
    bytes.copy(padded);
    const viewIndex = bufferViews.length;
    const bv = { buffer: 0, byteOffset: binOffset, byteLength: bytes.length };
    if (target) bv.target = target;
    bufferViews.push(bv);
    binParts.push(padded);
    binOffset += padded.length;
    return viewIndex;
  }

  function addAccessor(data, type, componentType, count, target) {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const viewIndex = addBufferData(bytes, target);
    const acc = { bufferView: viewIndex, componentType, count, type };
    if (type === 'VEC3' || type === 'VEC2') {
      const stride = type === 'VEC3' ? 3 : 2;
      const min = Array(stride).fill(Infinity);
      const max = Array(stride).fill(-Infinity);
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < stride; k++) {
          const v = data[i * stride + k];
          min[k] = Math.min(min[k], v);
          max[k] = Math.max(max[k], v);
        }
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  }

  // Embed images
  for (const png of [texConcrete, texConcreteWet, texSteel, texGrass]) {
    const viewIndex = addBufferData(png, null);
    const imgIndex = images.length;
    images.push({ mimeType: 'image/png', bufferView: viewIndex });
    textures.push({ source: imgIndex, sampler: 0 });
  }

  function addMeshNode(name, meshData, parentChildren, matIndex, translation) {
    const pos = new Float32Array(meshData.positions);
    const idxArr = meshData.indices;
    const use32 = idxArr.length > 65535 || Math.max(...idxArr) > 65535;
    const idx = use32 ? new Uint32Array(idxArr) : new Uint16Array(idxArr);
    const posAcc = addAccessor(pos, 'VEC3', 5126, pos.length / 3, 34962);
    const idxAcc = addAccessor(idx, 'SCALAR', use32 ? 5125 : 5123, idx.length, 34963);
    const prim = {
      attributes: { POSITION: posAcc },
      indices: idxAcc,
      material: matIndex,
      mode: 4
    };
    if (meshData.uvs && meshData.uvs.length) {
      const uv = new Float32Array(meshData.uvs);
      prim.attributes.TEXCOORD_0 = addAccessor(uv, 'VEC2', 5126, uv.length / 2, 34962);
    }
    const meshIndex = meshes.length;
    meshes.push({ name, primitives: [prim] });
    const nodeIndex = nodes.length;
    const node = { name, mesh: meshIndex };
    if (translation) node.translation = translation;
    nodes.push(node);
    parentChildren.push(nodeIndex);
    return nodeIndex;
  }

  function addEmptyNode(name, parentChildren, translation, extras) {
    const nodeIndex = nodes.length;
    const node = { name };
    if (translation) node.translation = translation;
    if (extras) node.extras = extras;
    nodes.push(node);
    parentChildren.push(nodeIndex);
    return nodeIndex;
  }

  const rootChildren = [];
  nodes.push({ name: 'DamRoot', children: rootChildren });
  const structureChildren = [];
  const structureIndex = addEmptyNode(cfg.nodes.structure, rootChildren);
  nodes[structureIndex].children = structureChildren;

  // Upstream gravity bulkhead (holds reservoir) — open on spillway face
  addMeshNode(
    'UpstreamBulkhead',
    boxMesh(span + pierT * 2 + 8, crestY - foundY, 6, 0, foundY + (crestY - foundY) / 2, -4),
    structureChildren,
    MAT.concrete
  );
  addMeshNode(
    'CrestDeck',
    boxMesh(span + 16, 0.5, 5.5, 0, crestY + 0.25, 0.5),
    structureChildren,
    MAT.concrete
  );

  // Tapered piers
  for (let i = 0; i <= n; i++) {
    const px = pierX0 + i * (bayW + pierT);
    addMeshNode(
      `Pier_${i}`,
      taperedPier(pierT * 1.35, pierT * 0.85, crestY - foundY + 2.5, 8, 10, px, foundY, 1.5),
      structureChildren,
      MAT.concrete
    );
  }

  // Service bridge + rails
  addMeshNode('ServiceBridge', boxMesh(span + 10, 0.4, 3.2, 0, crestY + 0.55, 1.2), structureChildren, MAT.concrete);
  addMeshNode('Rail_Top_US', boxMesh(span + 8, 1.0, 0.1, 0, crestY + 1.4, -0.2), structureChildren, MAT.rail);
  addMeshNode('Rail_Top_DS', boxMesh(span + 8, 1.0, 0.1, 0, crestY + 1.4, 2.6), structureChildren, MAT.rail);

  // Lower maintenance walkway
  const walkY = sillY + gateH * 0.55;
  addMeshNode('MaintWalk', boxMesh(span + 4, 0.22, 1.4, 0, walkY, gateZ + 1.8), structureChildren, MAT.concrete);
  addMeshNode('Rail_Walk_US', boxMesh(span + 2, 0.85, 0.08, 0, walkY + 0.7, gateZ + 1.15), structureChildren, MAT.rail);
  addMeshNode('Rail_Walk_DS', boxMesh(span + 2, 0.85, 0.08, 0, walkY + 0.7, gateZ + 2.45), structureChildren, MAT.rail);

  // Broad continuous apron
  addMeshNode(
    'DownstreamApron',
    boxMesh(span + 18, 0.8, apronZ1 - spillZ1 + 8, 0, twY - 0.9, (spillZ1 + apronZ1) / 2 + 2),
    structureChildren,
    MAT.concreteWet
  );

  // End abutments
  addMeshNode('Abutment_L', boxMesh(10, crestY - foundY, 22, -span / 2 - 8, foundY + (crestY - foundY) / 2, 2), structureChildren, MAT.concrete);
  addMeshNode('Abutment_R', boxMesh(10, crestY - foundY, 22, span / 2 + 8, foundY + (crestY - foundY) / 2, 2), structureChildren, MAT.concrete);

  centers.forEach((cx, i) => {
    const gate = gates[i];
    const id = String(i + 1).padStart(2, '0');

    // Deep bay recess soffit / headwall
    addMeshNode(`BayHead_${id}`, boxMesh(bayW - 0.3, 2.2, 1.2, cx, sillY + gateH + 0.8, gateZ - 1.2), structureChildren, MAT.concrete);
    addMeshNode(`BaySill_${id}`, boxMesh(bayW - 0.2, 0.7, 2.8, cx, sillY - 0.35, gateZ + 0.4), structureChildren, MAT.concreteWet);

    // Guide rails
    addMeshNode(`GuideRail_L_${id}`, boxMesh(0.22, gateH + 1.5, 0.28, cx - bayW / 2 + 0.2, sillY + gateH / 2, gateZ), structureChildren, MAT.steel);
    addMeshNode(`GuideRail_R_${id}`, boxMesh(0.22, gateH + 1.5, 0.28, cx + bayW / 2 - 0.2, sillY + gateH / 2, gateZ), structureChildren, MAT.steel);

    // Hoist shelter on deck
    addMeshNode(`HoistShelter_${id}`, boxMesh(2.4, 1.6, 2.2, cx, crestY + 1.9, 1.0), structureChildren, MAT.concrete);
    addMeshNode(`HoistRoof_${id}`, boxMesh(2.8, 0.25, 2.6, cx, crestY + 2.85, 1.0), structureChildren, MAT.roof);

    // Curved spillway face (wet concrete only — no extra white sheen strip)
    const face = spillwayFace(cx, bayW, sillY - 0.2, twY, spillZ0, spillZ1, 28);
    addMeshNode(`Spillway_${id}`, face, structureChildren, MAT.concreteWet);

    // Gate assembly — closedY at sill mid-panel
    const gateChildren = [];
    const closedY = sillY + gate.height_m / 2;
    const gateIndex = addEmptyNode(gate.id, rootChildren, [cx, closedY, gateZ], {
      travel_m: gate.travel_m,
      closedY
    });
    nodes[gateIndex].children = gateChildren;

    addMeshNode(`${gate.id}_Panel`, boxMesh(gate.width_m - 0.35, gate.height_m, gate.thickness_m, 0, 0, 0), gateChildren, MAT.steel);
    for (let r = 0; r < 6; r++) {
      const ry = -gate.height_m / 2 + ((r + 1) * gate.height_m) / 7;
      addMeshNode(
        `${gate.id}_Rib_${r}`,
        boxMesh(gate.width_m - 0.45, 0.2, gate.thickness_m + 0.14, 0, ry, gate.thickness_m / 2),
        gateChildren,
        MAT.steel
      );
    }

    // Anchors for release FX (follow spillway curve)
    const path = spillwayPathPoints(sillY, twY, spillZ0, spillZ1, 16);
    addEmptyNode(cfg.nodes.outlets[i], structureChildren, [cx, sillY, gateZ + 0.35]);
    addEmptyNode(cfg.nodes.chuteStarts[i], structureChildren, [cx, path[2][0], path[2][1]]);
    addEmptyNode(cfg.nodes.chuteEnds[i], structureChildren, [cx, path[path.length - 1][0], path[path.length - 1][1] + 4]);
  });

  // Continuous grassy banks (no bright neon strips / hide soil boxes from default view)
  addMeshNode(
    'BankGrass_R',
    bankTerrain(1, span / 2 + 1, span / 2 + 48, -30, 75, twY - 0.5, crestY + 3, 16, 20),
    structureChildren,
    MAT.grass
  );
  addMeshNode(
    'BankGrass_L',
    bankTerrain(-1, -span / 2 - 48, -span / 2 - 1, -30, 75, twY - 0.5, crestY + 3, 16, 20),
    structureChildren,
    MAT.grass
  );
  // Soil only at waterline under grass (lower, less visible)
  addMeshNode(
    'BankSoil_R',
    boxMesh(14, 2.2, 36, span / 2 + 16, twY - 1.6, 28),
    structureChildren,
    MAT.soil
  );
  addMeshNode(
    'BankSoil_L',
    boxMesh(14, 2.2, 36, -span / 2 - 16, twY - 1.6, 28),
    structureChildren,
    MAT.soil
  );
  addMeshNode(
    'ForeBank_R',
    bankTerrain(1, 50, 78, 42, 72, twY - 0.5, twY + 6, 10, 10),
    structureChildren,
    MAT.grass
  );

  // Waters — slate / grey-green like reference
  addMeshNode(
    cfg.nodes.reservoir,
    boxMesh(span + 80, 1.5, resLen, 0, resY - 0.65, -8 - resLen / 2),
    rootChildren,
    MAT.waterUp
  );
  addMeshNode(
    cfg.nodes.tailwater,
    boxMesh(span + 55, 1.3, riverLen, 0, twY - 0.55, spillZ1 + riverLen / 2 - 8),
    rootChildren,
    MAT.waterDn
  );
  addMeshNode(
    'StillingPool',
    boxMesh(span + 20, 1.0, 22, 0, twY - 0.35, spillZ1 + 6),
    rootChildren,
    MAT.waterDn
  );

  nodes[0].children = rootChildren;

  const bin = Buffer.concat(binParts);
  const gltf = {
    asset: { version: '2.0', generator: 'generate_dam_glb.mjs v2' },
    scenes: [{ name: 'Scene', nodes: [0] }],
    scene: 0,
    nodes,
    meshes,
    materials,
    textures,
    images,
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.length }]
  };
  return { gltf, bin };
}

function encodeGlb(gltf, bin) {
  let json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (json.length % 4)) % 4;
  if (jsonPad) json = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binPadded = binPad ? Buffer.concat([bin, Buffer.alloc(binPad, 0)]) : bin;
  const total = 12 + 8 + json.length + 8 + binPadded.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(json.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  json.copy(out, 20);
  const binChunkStart = 20 + json.length;
  out.writeUInt32LE(binPadded.length, binChunkStart);
  out.writeUInt32LE(0x004e4942, binChunkStart + 4);
  binPadded.copy(out, binChunkStart + 8);
  return out;
}

const { gltf, bin } = buildModel(CONFIG);
const glb = encodeGlb(gltf, bin);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, glb);

const names = gltf.nodes.map((n) => n.name);
const required = [
  'DamStructure', 'Gate_01', 'Gate_02', 'Gate_03', 'Gate_04', 'Gate_05',
  'Outlet_01', 'Outlet_02', 'Outlet_03', 'Outlet_04', 'Outlet_05',
  'ChuteStart_01', 'ChuteStart_02', 'ChuteStart_03', 'ChuteStart_04', 'ChuteStart_05',
  'ChuteEnd_01', 'ChuteEnd_02', 'ChuteEnd_03', 'ChuteEnd_04', 'ChuteEnd_05',
  'ReservoirSurface', 'TailwaterSurface',
  'Spillway_01', 'ServiceBridge', 'Pier_0'
];
const missing = required.filter((n) => !names.includes(n));
if (missing.length) {
  console.error('Missing nodes:', missing);
  process.exit(1);
}
console.log(`Wrote ${OUT} (${glb.byteLength} bytes)`);
console.log('Verified nodes OK · materials', gltf.materials.length, '· textures', gltf.textures.length);
console.log({
  reservoirY: CONFIG.geometry.reservoirElevation_m,
  tailwaterY: CONFIG.geometry.tailwaterElevation_m,
  sillY: CONFIG.geometry.sillElevation_m,
  cameraY: CONFIG.camera.position[1]
});
