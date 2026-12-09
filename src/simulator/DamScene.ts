import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { DamConfig, GateRuntimeState, SimFrameExtras } from './types';
import { computeGateDischarge, liftFromOpeningPct, sumDischarge } from './discharge';
import { initialPool, localVelocity_m_s, stepPool, type PoolConfig, type PoolState } from './pool';
import { createSpillwayWater, type SpillwayWaterHandle } from './spillway-water';
import { QHistory } from './qHistory';
import { rowTravelTimes_s, sampleSpillwayRows } from './spillwaySample';

interface SpillwayBay {
  rows: ReturnType<typeof sampleSpillwayRows>;
  water: SpillwayWaterHandle;
  history: QHistory;
  rowTimes: number[];
  lastRowQ: number;
}

function makeRippleLayer(scale: number, contrast: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#087db8';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 40 * scale; i++) {
    const y = Math.random() * 256;
    ctx.strokeStyle = `rgba(170,210,240,${0.04 * contrast + Math.random() * 0.08 * contrast})`;
    ctx.lineWidth = 1 + Math.random() * (1.8 / scale);
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= 256; x += 5) {
      ctx.lineTo(x, y + Math.sin(x * 0.05 * scale + i) * (2.4 / scale));
    }
    ctx.stroke();
  }
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = `rgba(160,205,235,${0.04 + Math.random() * 0.06})`;
    ctx.beginPath();
    ctx.ellipse(Math.random() * 256, Math.random() * 256, 12 + Math.random() * 28, 4 + Math.random() * 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Warm medium-gray concrete with aggregate + waterline algae */
function makeAgedConcreteTexture(wet = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  // Warm medium gray (not cold charcoal)
  ctx.fillStyle = wet ? '#a29e96' : '#c9c5bc';
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 1800; i++) {
    const n = Math.random();
    const shade = wet ? 120 + n * 35 : 148 + n * 40;
    ctx.fillStyle = `rgba(${shade},${shade - 2},${shade - 6},${0.12 + n * 0.12})`;
    ctx.fillRect(Math.random() * 512, Math.random() * 512, 1 + Math.random() * 3, 1 + Math.random() * 3);
  }

  // Soft form lines
  for (let x = 0; x < 512; x += 72) {
    ctx.strokeStyle = 'rgba(110,105,98,0.14)';
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }

  // Algae / damp near bottom of texture (waterline)
  for (let i = 0; i < (wet ? 35 : 14); i++) {
    const x = Math.random() * 512;
    const grd = ctx.createLinearGradient(x, 200, x, 512);
    grd.addColorStop(0, 'rgba(70,85,60,0)');
    grd.addColorStop(0.5, `rgba(65,82,55,${wet ? 0.22 : 0.1})`);
    grd.addColorStop(1, `rgba(55,70,48,${wet ? 0.3 : 0.14})`);
    ctx.fillStyle = grd;
    ctx.fillRect(x, 180, 4 + Math.random() * 9, 332);
  }

  // Subtle damp patches (avoid large circular smudges)
  for (let i = 0; i < (wet ? 18 : 8); i++) {
    ctx.fillStyle = `rgba(80,78,72,${0.06 + Math.random() * 0.08})`;
    ctx.fillRect(Math.random() * 512, 260 + Math.random() * 240, 12 + Math.random() * 40, 8 + Math.random() * 18);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeSteelTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#9aa3ab';
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 26) {
    ctx.fillStyle = '#b4bcc3';
    ctx.fillRect(0, y, 256, 5);
    ctx.fillStyle = '#7e868e';
    ctx.fillRect(0, y + 5, 256, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeGrassTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  // Muted natural grass (not neon)
  ctx.fillStyle = '#3f7a32';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1600; i++) {
    const r = 50 + Math.random() * 50;
    const g = 95 + Math.random() * 70;
    const b = 35 + Math.random() * 30;
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 2 + Math.random() * 4);
  }
  // Soft shade variation
  for (let i = 0; i < 20; i++) {
    ctx.fillStyle = `rgba(40,50,30,${0.04 + Math.random() * 0.06})`;
    ctx.beginPath();
    ctx.ellipse(Math.random() * 256, Math.random() * 256, 20 + Math.random() * 40, 12 + Math.random() * 25, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Planar UVs from local positions so textures don't sample as a single dark texel */
function ensurePlanarUVs(geo: THREE.BufferGeometry, scale = 0.08) {
  const pos = geo.getAttribute('position');
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Blend XZ / XY so vertical faces get coverage
    uv[i * 2] = (x + z * 0.35) * scale;
    uv[i * 2 + 1] = (y + z * 0.2) * scale;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

export class DamScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private root: THREE.Object3D | null = null;
  private gateRoots: THREE.Object3D[] = [];
  private closedY: number[] = [];
  private bays: SpillwayBay[] = [];
  private simTime_s = 0;
  private readonly riverDirection = new THREE.Vector3(0, 0, 1);
  private labelSprites: THREE.Sprite[] = [];
  private clock = new THREE.Clock();
  private cfg: DamConfig;
  private disposed = false;
  private animId = 0;
  private reservoirRipple: THREE.CanvasTexture | null = null;
  private riverRipple: THREE.CanvasTexture | null = null;
  private poolRippleB: THREE.CanvasTexture | null = null;
  private poolSurface: THREE.Mesh | null = null;
  private poolUniforms: {
    uTime: { value: number };
    uHalfWidth: { value: number };
    uEnergy: { value: number };
  } | null = null;
  private lastArriving_m3s = 0;
  private gaugeRoot: THREE.Group | null = null;
  private concreteTex: THREE.CanvasTexture | null = null;
  private concreteWetTex: THREE.CanvasTexture | null = null;
  private steelTex: THREE.CanvasTexture | null = null;
  private grassTex: THREE.CanvasTexture | null = null;
  onFrame: ((states: GateRuntimeState[], totalQ: number, extras: SimFrameExtras) => void) | null = null;
  states: GateRuntimeState[] = [];
  private poolCfg: PoolConfig;
  private pool: PoolState;
  private tailwaterMeshes: THREE.Object3D[] = [];
  private tailwaterBaseY = 0;
  poolElevation_m = 76;

  constructor(canvas: HTMLCanvasElement, cfg: DamConfig) {
    this.cfg = cfg;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene.background = new THREE.Color(0x9eb0b8);
    this.scene.fog = new THREE.Fog(0xa8b6bc, 160, 480);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.4, 1200);
    this.applyCameraPreset('reset');

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(...cfg.camera.target);
    this.controls.enableDamping = true;
    // 0.25: the camera stops ~0.25 s after release instead of drifting on for ~0.9 s (default 0.05)
    this.controls.dampingFactor = 0.25;
    this.controls.maxPolarAngle = Math.PI * 0.78;
    this.controls.minPolarAngle = 0.05;
    this.controls.minDistance = 12;
    this.controls.maxDistance = 320;

    // Sunny daylight like the concept image
    this.scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x7a8a6a, 0.95));
    const key = new THREE.DirectionalLight(0xf2efe6, 1.15);
    key.position.set(40, 130, 80);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 5;
    key.shadow.camera.far = 260;
    key.shadow.camera.left = -90;
    key.shadow.camera.right = 90;
    key.shadow.camera.top = 90;
    key.shadow.camera.bottom = -50;
    key.shadow.bias = -0.0001;
    key.shadow.normalBias = 0.04;
    key.shadow.radius = 3;
    this.scene.add(key);
    const fillL = new THREE.DirectionalLight(0xd4ecff, 0.55);
    fillL.position.set(-60, 80, 30);
    this.scene.add(fillL);
    const bounce = new THREE.DirectionalLight(0xb5d4a8, 0.35);
    bounce.position.set(0, 30, -80);
    this.scene.add(bounce);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.42));
    const bay = new THREE.PointLight(0xfff8ee, 0.55, 70, 2);
    bay.position.set(0, 94, 10);
    this.scene.add(bay);

    this.poolCfg = {
      bedElevation_m: cfg.hydraulics.pool?.bedElevation_m ?? 74,
      minElevation_m: cfg.hydraulics.pool?.minElevation_m ?? cfg.geometry.tailwaterElevation_m,
      maxElevation_m: cfg.hydraulics.pool?.maxElevation_m ?? cfg.geometry.tailwaterElevation_m + 3.5,
      surfaceArea_m2: cfg.hydraulics.pool?.surfaceArea_m2 ?? 2800,
      outflowK: cfg.hydraulics.pool?.outflowK ?? 48,
      timeScale: cfg.hydraulics.pool?.timeScale ?? 14
    };
    this.pool = initialPool(this.poolCfg);
    this.poolElevation_m = this.pool.elevation_m;

    this.states = cfg.gates.map((g) => ({
      id: g.id,
      label: g.label,
      targetOpening_pct: g.defaultOpening_pct,
      currentOpening_pct: g.defaultOpening_pct,
      lift_m: liftFromOpeningPct(g.defaultOpening_pct, g.travel_m),
      discharge_m3s: 0,
      regime: 'closed',
      message: ''
    }));
  }

  private applyCameraPreset(name: string) {
    const p = this.cfg.camera.presets[name] ?? {
      position: this.cfg.camera.position,
      target: this.cfg.camera.target
    };
    this.camera.position.set(...p.position);
    if (this.controls) {
      this.controls.target.set(...p.target);
      this.controls.update();
    }
  }

  async load(url: string): Promise<void> {
    const loader = new GLTFLoader();
    const bust = this.cfg.meta.glbCacheKey ?? Date.now();
    const gltf = await loader.loadAsync(`${url}?v=${encodeURIComponent(String(bust))}`);
    this.root = gltf.scene;
    this.reservoirRipple = makeRippleLayer(1, 0.7);
    this.riverRipple = makeRippleLayer(1.4, 1);
    this.poolRippleB = makeRippleLayer(2.6, 1.35);
    this.concreteTex = makeAgedConcreteTexture(false);
    this.concreteWetTex = makeAgedConcreteTexture(true);
    this.steelTex = makeSteelTexture();
    this.grassTex = makeGrassTexture();

    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        // Hide leftover wet-sheen strips (closed-bay false positives)
        if (/WetSheen/i.test(m.name) || /WetSheen/i.test(m.parent?.name ?? '')) {
          m.visible = false;
          return;
        }
        const label = `${m.name} ${m.parent?.name ?? ''}`;
        // Softer overcast: skip heavy self-shadow on spillways (reads as black slabs)
        m.castShadow = !/Spillway|Stilling|Water/i.test(label);
        m.receiveShadow = true;
        const geo = m.geometry as THREE.BufferGeometry;
        if (geo) {
          if (!geo.getAttribute('normal')) geo.computeVertexNormals();
          if (!/Spillway_/i.test(m.name)) ensurePlanarUVs(geo, 0.07);
        }
        this.enhanceMaterial(m);
      }
    });
    this.scene.add(this.root);

    this.gateRoots = this.cfg.nodes.gates.map((name) => {
      const obj = this.root!.getObjectByName(name);
      if (!obj) throw new Error(`Missing gate node: ${name}`);
      return obj;
    });
    this.closedY = this.gateRoots.map((g) => g.position.y);

    this.installPoolSurface();
    this.tailwaterBaseY = this.poolCfg.minElevation_m;
    this.addStaffGauge();

    this.addBackdropHills();
    this.addGateNumberSprites();
    this.buildSpillwayWater();
    this.applyGateTransforms();
    this.recomputeHydraulics();
    this.updateSpillwayWater(0);
  }

  private objectLabel(obj: THREE.Object3D): string {
    const parts: string[] = [];
    let o: THREE.Object3D | null = obj;
    while (o) {
      if (o.name) parts.push(o.name);
      o = o.parent;
    }
    return parts.join(' ');
  }

  private enhanceMaterial(mesh: THREE.Mesh) {
    const name = this.objectLabel(mesh);
    // Always clone so we don't mutate shared GLB materials incorrectly
    const src = mesh.material as THREE.MeshStandardMaterial;
    if (!src || !('color' in src)) return;
    const mat = src.clone();
    mesh.material = mat;

    // Strip broken embedded GLB textures (often decode dark / wrong)
    mat.map = null;
    mat.emissiveMap = null;
    mat.normalMap = null;
    mat.metalnessMap = null;
    mat.roughnessMap = null;
    mat.aoMap = null;
    mat.emissive.set(0x000000);
    mat.side = THREE.DoubleSide;

    if (/Reservoir/i.test(name)) {
      mat.color.set(0x087db8);
      mat.roughness = 0.22;
      mat.metalness = 0.04;
      mat.transparent = true;
      mat.opacity = 0.9;
      mat.map = this.reservoirRipple;
      if (mat.map) mat.map.repeat.set(6, 6);
      mat.envMapIntensity = 0.35;
      mat.needsUpdate = true;
      return;
    }

    if (/Tailwater|StillingPool/i.test(name)) {
      mesh.visible = false;
      return;
    }

    if (/Gate_|Steel|Guide|Hoist|Rib/i.test(name)) {
      mat.color.set(0xb0b6bc);
      mat.metalness = 0.08;
      mat.roughness = 0.48;
      mat.map = this.steelTex;
      if (mat.map) mat.map.repeat.set(1.2, 2);
      mat.needsUpdate = true;
      return;
    }

    if (/ForeBank/i.test(name)) {
      mesh.visible = false;
      return;
    }

    if (/Grass|BankGrass/i.test(name)) {
      mat.color.set(0x6a7c5e);
      mat.roughness = 0.95;
      mat.metalness = 0;
      mat.map = this.grassTex;
      if (mat.map) mat.map.repeat.set(3, 3);
      mat.side = THREE.FrontSide;
      mat.needsUpdate = true;
      return;
    }

    if (/Soil|Rock|RiverBed|Foundation/i.test(name)) {
      mat.color.set(0x6e655a);
      mat.roughness = 0.96;
      mat.metalness = 0;
      mat.side = THREE.FrontSide;
      mat.needsUpdate = true;
      return;
    }

    if (/Rail/i.test(name)) {
      mat.color.set(0x3a3d40);
      mat.metalness = 0.12;
      mat.roughness = 0.5;
      mat.needsUpdate = true;
      return;
    }

    if (/Roof|ShelterRoof/i.test(name)) {
      mat.color.set(0xc4a06a);
      mat.roughness = 0.8;
      mat.metalness = 0;
      mat.needsUpdate = true;
      return;
    }

    if (/Spillway|BaySill|Apron/i.test(name)) {
      mat.color.set(0x9c9890);
      mat.roughness = 0.55;
      mat.metalness = 0;
      mat.map = this.concreteWetTex;
      if (mat.map) mat.map.repeat.set(2.2, 2.2);
      mat.envMapIntensity = 0.25;
      mat.needsUpdate = true;
      return;
    }

    mat.color.set(0xd0ccc4);
    mat.roughness = 0.72;
    mat.metalness = 0;
    mat.map = this.concreteTex;
    if (mat.map) mat.map.repeat.set(1.6, 1.6);
    mat.needsUpdate = true;
  }

  private installPoolSurface() {
    const geo = new THREE.PlaneGeometry(72, 110, 80, 110);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      const taper = THREE.MathUtils.clamp((z + 55) / 110, 0, 1);
      pos.setX(i, pos.getX(i) * (0.62 + 0.38 * taper));
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();

    const uTime = { value: 0 };
    const uHalfWidth = { value: 19.5 };
    const uEnergy = { value: 0 };
    this.poolUniforms = { uTime, uHalfWidth, uEnergy };
    const rippleA = this.riverRipple!;
    const rippleB = this.poolRippleB!;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime,
        uHalfWidth,
        uEnergy,
        uFlowA: { value: rippleA },
        uFlowB: { value: rippleB },
        uSky: { value: new THREE.Color(0x9adcf5) },
        uDeep: { value: new THREE.Color(0x075078) },
        uMid: { value: new THREE.Color(0x087db8) },
        uHi: { value: new THREE.Color(0x65d9f5) }
      },
      transparent: true,
      depthWrite: true,
      side: THREE.FrontSide,
      vertexShader: `
        uniform float uTime;
        uniform float uEnergy;
        varying vec3 vWorld;
        varying vec3 vN;
        float riverH(vec2 p, float t, float en) {
          float z = p.y;
          float x = p.x;
          float h = 0.0;
          h += sin(z * 0.42 - t * 1.35 + sin(x * 0.19) * 1.7) * 0.11;
          h += sin(z * 0.95 - t * 2.15 + x * 0.27) * 0.055;
          h += sin(z * 1.85 + x * 0.62 - t * 2.9) * 0.028;
          h += sin(z * 0.16 - t * 0.55 + x * 0.07) * 0.14;
          h += sin(z * 3.4 - t * 4.2 + sin(x * 1.1 + t * 0.4) * 2.0) * 0.012;
          float near = 1.0 - smoothstep(34.0, 72.0, z);
          h *= 0.65 + en * 0.55 + near * en * 0.5;
          return h;
        }
        void main() {
          vec3 p = position;
          vec4 wp0 = modelMatrix * vec4(p, 1.0);
          float en = clamp(uEnergy / 90.0, 0.0, 1.0);
          p.y += riverH(wp0.xz, uTime, en);
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorld = wp.xyz;
          float e = 0.35;
          float hx = riverH(wp0.xz + vec2(e, 0.0), uTime, en) - riverH(wp0.xz - vec2(e, 0.0), uTime, en);
          float hz = riverH(wp0.xz + vec2(0.0, e), uTime, en) - riverH(wp0.xz - vec2(0.0, e), uTime, en);
          vN = normalize(vec3(-hx, 2.0 * e, -hz));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uHalfWidth;
        uniform float uEnergy;
        uniform sampler2D uFlowA;
        uniform sampler2D uFlowB;
        uniform vec3 uSky;
        uniform vec3 uDeep;
        uniform vec3 uMid;
        uniform vec3 uHi;
        varying vec3 vWorld;
        varying vec3 vN;
        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        void main() {
          float en = clamp(uEnergy / 90.0, 0.0, 1.0);
          vec2 flow = vWorld.xz;
          vec2 uvA = flow * vec2(0.07, 0.05) + vec2(0.012 * sin(uTime * 0.4), -uTime * (0.045 + en * 0.03));
          vec2 uvB = flow * vec2(0.16, 0.11) + vec2(0.02 * cos(uTime * 0.33), -uTime * (0.08 + en * 0.05));
          float r1 = texture2D(uFlowA, uvA).r;
          float r2 = texture2D(uFlowB, uvB).g;
          float chop = r1 * 0.55 + r2 * 0.45;
          vec3 n = normalize(vN);
          vec3 viewDir = normalize(cameraPosition - vWorld);
          float fres = pow(1.0 - clamp(dot(n, viewDir), 0.0, 1.0), 2.4);
          vec3 water = mix(uMid, uDeep, 0.28 + 0.4 * chop);
          water = mix(water, uHi, 0.08 + 0.1 * fres);
          float spark = pow(max(dot(reflect(-viewDir, n), vec3(0.22, 0.85, 0.4)), 0.0), 42.0);
          float nearDam = 1.0 - smoothstep(34.0, 64.0, vWorld.z);
          float nse = hash(floor(flow * 2.4 + vec2(0.0, -uTime * 3.5)));
          float streak = smoothstep(0.62, 0.92, chop + nse * 0.25);
          float foam = nearDam * (0.12 + 0.55 * en) * streak;
          foam *= 0.35 + 0.65 * (0.5 + 0.5 * sin(flow.x * 1.7 + flow.y * 0.35 - uTime * 2.8));
          vec3 col = mix(water, uSky, fres * 0.28);
          col += uHi * spark * 0.45;
          col = mix(col, vec3(0.95, 0.98, 1.0), clamp(foam, 0.0, 0.55));
          float bank = 1.0 - smoothstep(uHalfWidth - 5.0, uHalfWidth, abs(vWorld.x));
          float heel = smoothstep(22.0, 30.0, vWorld.z) * (1.0 - smoothstep(118.0, 132.0, vWorld.z));
          gl_FragColor = vec4(col, 0.9 * bank * heel);
        }
      `
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(0, this.poolCfg.minElevation_m, 78);
    mesh.renderOrder = 1;
    mesh.receiveShadow = true;
    mesh.name = 'SimPoolSurface';
    this.scene.add(mesh);
    this.poolSurface = mesh;
    this.tailwaterMeshes = [mesh];
  }

  private addStaffGauge() {
    const minE = this.poolCfg.minElevation_m;
    const maxE = this.poolCfg.maxElevation_m;
    const height = maxE - minE + 0.6;
    const group = new THREE.Group();
    group.name = 'StaffGauge';

    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, height, 0.08),
      new THREE.MeshStandardMaterial({ color: 0xf3efe4, roughness: 0.72, metalness: 0 })
    );
    board.position.set(0, height / 2, 0);
    group.add(board);

    for (let e = minE; e <= maxE + 0.01; e += 0.5) {
      const y = e - minE;
      const major = Math.abs(e - Math.round(e)) < 0.02;
      const tick = new THREE.Mesh(
        new THREE.BoxGeometry(major ? 0.32 : 0.18, 0.035, 0.06),
        new THREE.MeshBasicMaterial({ color: 0x1a1a1a })
      );
      tick.position.set(0.18, y, 0.05);
      group.add(tick);
      if (major) {
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 64;
        const ctx = canvas.getContext('2d')!;
        ctx.clearRect(0, 0, 128, 64);
        ctx.fillStyle = '#111827';
        ctx.font = 'bold 36px Segoe UI, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(e.toFixed(0), 4, 32);
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        const spr = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true })
        );
        spr.scale.set(1.35, 0.68, 1);
        spr.position.set(0.95, y, 0.1);
        group.add(spr);
      }
    }

    // Standing in the channel, downstream of bay 3, facing the River-level camera
    group.position.set(12.4, minE, 41.5);
    group.rotation.y = 0.55;
    this.scene.add(group);
    this.gaugeRoot = group;
  }

  private makeNumberSprite(n: number): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(8, 18, 80, 60);
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 5;
    ctx.strokeRect(8, 18, 80, 60);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 52px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), 48, 52);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const spr = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, depthTest: true, transparent: true, opacity: 1 })
    );
    spr.scale.set(2.4, 2.4, 1);
    return spr;
  }

  private addBackdropHills() {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    const sky = ctx.createLinearGradient(0, 0, 0, 512);
    sky.addColorStop(0, '#8ea2aa');
    sky.addColorStop(0.55, '#a7b6bb');
    sky.addColorStop(1, '#c2cdc8');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1024, 512);
    const hills = [
      { x: 120, y: 340, rx: 280, ry: 140, color: '#3d6a45' },
      { x: 520, y: 355, rx: 340, ry: 150, color: '#4a7a4e' },
      { x: 900, y: 345, rx: 300, ry: 135, color: '#3a6642' },
      { x: 340, y: 380, rx: 220, ry: 110, color: '#558554' },
      { x: 740, y: 385, rx: 210, ry: 100, color: '#4e7c4c' }
    ];
    for (const h of hills) {
      ctx.fillStyle = h.color;
      ctx.beginPath();
      ctx.ellipse(h.x, h.y, h.rx, h.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, fog: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(420, 160), mat);
    mesh.position.set(0, 118, -95);
    this.scene.add(mesh);
  }

  private addGateNumberSprites() {
    for (let i = 0; i < this.gateRoots.length; i++) {
      const outlet = this.worldPos(this.cfg.nodes.outlets[i], this.gateRoots[i].position.clone());
      const spr = this.makeNumberSprite(i + 1);
      spr.position.set(outlet.x, this.cfg.geometry.crestElevation_m + 3.8, outlet.z + 1.5);
      this.scene.add(spr);
      this.labelSprites.push(spr);
    }
  }

  private worldPos(name: string, fallback: THREE.Vector3): THREE.Vector3 {
    const o = this.root?.getObjectByName(name);
    if (!o) return fallback.clone();
    const v = new THREE.Vector3();
    o.getWorldPosition(v);
    return v;
  }

  private buildSpillwayWater() {
    const minRiverY = this.poolCfg.minElevation_m;
    const drop = Math.max(0.5, this.cfg.geometry.sillElevation_m - minRiverY);
    const chuteVel = localVelocity_m_s(drop, this.cfg.hydraulics.g_m_s2, 8, 16);

    for (let i = 0; i < this.cfg.gates.length; i++) {
      const name = `Spillway_${String(i + 1).padStart(2, '0')}`;
      const mesh = this.root?.getObjectByName(name) as THREE.Mesh | undefined;
      if (!mesh?.isMesh) throw new Error(`Missing spillway mesh ${name}`);
      const rows = sampleSpillwayRows(mesh, minRiverY);
      const lastY = Math.min(rows[rows.length - 1].left.y, rows[rows.length - 1].right.y);
      if (lastY > minRiverY - 0.05) {
        throw new Error(`${name} toe ${lastY.toFixed(2)} does not reach below river ${minRiverY}`);
      }
      const water = createSpillwayWater(this.scene, rows, this.riverDirection);
      water.sheet.name = `SpillwaySheet_${i + 1}`;
      this.bays.push({
        rows,
        water,
        history: new QHistory(20),
        rowTimes: rowTravelTimes_s(rows, chuteVel),
        lastRowQ: 0
      });
    }
  }

  setTarget(gateIndex: number, pct: number) {
    this.states[gateIndex].targetOpening_pct = Math.min(100, Math.max(0, pct));
  }

  setPreset(name: string) {
    this.applyCameraPreset(name);
  }

  setCamera(position: [number, number, number], target: [number, number, number]) {
    this.controls.target.set(...target);
    this.camera.position.set(...position);
    this.controls.update();
    this.camera.position.set(...position);
    this.controls.target.set(...target);
  }

  getCameraPose() {
    return {
      position: this.camera.position.toArray() as [number, number, number],
      target: this.controls.target.toArray() as [number, number, number]
    };
  }

  getWaterDebug() {
    const meshY = this.poolSurface
      ? (() => {
          const v = new THREE.Vector3();
          this.poolSurface!.getWorldPosition(v);
          return v.y;
        })()
      : null;
    const totalQ = sumDischarge(this.states.map((s) => s.discharge_m3s));
    return {
      totalQ_m3s: totalQ,
      arriving_m3s: this.lastArriving_m3s,
      outflow_m3s: this.pool.outflow_m3s,
      volume_m3: this.pool.volume_m3,
      elev_m: this.pool.elevation_m,
      meshWorldY_m: meshY,
      gates: this.bays.map((bay, i) => ({
        id: this.states[i]?.id,
        open: this.states[i]?.currentOpening_pct,
        Q: this.states[i]?.discharge_m3s,
        lastRowQ: bay.lastRowQ,
        travel_s: bay.rowTimes[bay.rowTimes.length - 1] ?? 0,
        visible: bay.water.sheet.visible
      }))
    };
  }

  resize(w: number, h: number) {
    if (w < 1 || h < 1) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private applyGateTransforms() {
    for (let i = 0; i < this.gateRoots.length; i++) {
      const travel = this.cfg.gates[i].travel_m;
      const lift = liftFromOpeningPct(this.states[i].currentOpening_pct, travel);
      this.states[i].lift_m = lift;
      this.gateRoots[i].position.y = this.closedY[i] + lift;
    }
  }

  private recomputeHydraulics() {
    const h = this.cfg.hydraulics;
    for (let i = 0; i < this.states.length; i++) {
      const g = this.cfg.gates[i];
      const r = computeGateDischarge({
        opening_m: this.states[i].lift_m,
        width_m: g.width_m,
        sillElevation_m: this.cfg.geometry.sillElevation_m,
        upstreamWaterLevel_m: h.upstreamWaterLevel_m,
        downstreamWaterLevel_m: h.downstreamWaterLevel_m,
        Cd: h.Cd,
        g_m_s2: h.g_m_s2,
        minOpening_m: h.minOpening_m,
        submergenceLimit: h.submergenceLimit
      });
      this.states[i].discharge_m3s = r.Q_m3s;
      this.states[i].regime = r.regime;
      this.states[i].message = r.message;
    }
  }

  private updateSpillwayWater(dt: number) {
    if (this.reservoirRipple) {
      this.reservoirRipple.offset.x += dt * 0.01;
      this.reservoirRipple.offset.y += dt * 0.007;
    }

    const riverY = this.pool.elevation_m;
    if (this.poolUniforms) {
      this.poolUniforms.uTime.value += dt;
      const rise = Math.max(0, riverY - this.poolCfg.minElevation_m);
      this.poolUniforms.uHalfWidth.value = 16.5 + rise * 1.7;
    }

    this.simTime_s += dt;
    const g = this.cfg.hydraulics.g_m_s2;
    let poolInflow = 0;

    for (let i = 0; i < this.bays.length; i++) {
      const bay = this.bays[i];
      const Q = this.states[i].discharge_m3s;
      const lift = this.states[i].lift_m;
      bay.history.push(this.simTime_s, Q);

      const delayedQ = (row: number) => {
        if (row <= 0) return Q;
        return bay.history.sample(this.simTime_s - bay.rowTimes[row]);
      };
      const dischargeAtRow = (row: number) => delayedQ(row);
      const velocityAtRow = (row: number) => {
        const c = bay.rows[row];
        const y = (c.left.y + c.right.y) * 0.5;
        return localVelocity_m_s(Math.max(0.4, y - riverY), g, 10, 18);
      };

      bay.water.update({
        dt,
        riverY,
        gateGapM: lift,
        dischargeAtRow,
        velocityAtRow,
        riverSpeedMps: 1.2
      });

      bay.lastRowQ = delayedQ(bay.rows.length - 1);
      poolInflow += bay.lastRowQ;
    }

    this.lastArriving_m3s = poolInflow;
    if (this.poolUniforms) this.poolUniforms.uEnergy.value = poolInflow;
    this.pool = stepPool(this.pool, dt, poolInflow, this.poolCfg);
    this.poolElevation_m = this.pool.elevation_m;
    if (this.poolSurface) this.poolSurface.position.y = this.pool.elevation_m;
  }

  start() {
    if (this.animId) cancelAnimationFrame(this.animId);
    this.disposed = false;
    const loop = () => {
      if (this.disposed) return;
      this.animId = requestAnimationFrame(loop);
      const rawDt = this.clock.getDelta();
      const dt = Math.min(0.08, rawDt);
      const dtGate = Math.min(0.25, rawDt);
      const speed = this.cfg.animation.gateTravelSpeed_pct_per_s;

      for (const s of this.states) {
        const d = s.targetOpening_pct - s.currentOpening_pct;
        if (Math.abs(d) < 0.05) s.currentOpening_pct = s.targetOpening_pct;
        else s.currentOpening_pct += Math.sign(d) * Math.min(Math.abs(d), speed * dtGate);
      }

      this.applyGateTransforms();
      this.recomputeHydraulics();
      try {
        this.updateSpillwayWater(dt);
      } catch (err) {
        console.error('[DamScene] water update failed', err);
      }
      this.controls.update();
      this.renderer.render(this.scene, this.camera);

      const total = sumDischarge(this.states.map((s) => s.discharge_m3s));
      this.onFrame?.(this.states.map((s) => ({ ...s })), total, {
        downstreamSim_m: this.pool.elevation_m,
        poolOutflow_m3s: this.pool.outflow_m3s
      });
    };
    loop();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.animId);
    for (const bay of this.bays) bay.water.dispose();
    this.bays = [];
    this.controls.dispose();
    this.renderer.dispose();
  }
}
