import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TributaryNetworkPayload } from '../../types/tributaries';
import { elevationToSceneY } from '../../utils/coordinates';
import type { TerrainMesh } from './TerrainMesh';

export interface KmlTributaryPipesOptions {
  verticalExaggeration: number;
  verticalDatum: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
  visible?: boolean;
}

function visualOrder(order: number): number {
  return Math.max(1, Math.min(8, 1 + Math.log2(Math.max(1, order))));
}

function pipeRadius(order: number): number {
  return 3.6 + visualOrder(order) * 2.2;
}

/** Same palette as the KML LineStyle (Strahler order). */
function colorForOrder(order: number): [number, number, number] {
  if (order <= 1) return [1, 1, 0];
  if (order <= 2) return [0, 1, 0];
  if (order <= 5) return [1, 0.5, 0];
  if (order <= 15) return [1, 0, 1];
  return [1, 0, 0];
}

/** One short arrow per tile; most of the tile is empty so they do not smear into dashes. */
function makeArrowTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, w, h);

  // CanvasTexture flipY: v+ (flow) maps to the top of the canvas — tip points downstream.
  const cx = w * 0.5;
  const tipY = h * 0.02;
  const wingY = h * 0.34;
  const throatY = h * 0.22;
  const shaftY = h * 0.48;
  const wing = w * 0.48;
  const shaft = w * 0.16;

  const draw = (fill: string, stroke: string | null, line: number) => {
    g.beginPath();
    g.moveTo(cx, tipY);
    g.lineTo(cx + wing, wingY);
    g.lineTo(cx + shaft, throatY);
    g.lineTo(cx + shaft, shaftY);
    g.lineTo(cx - shaft, shaftY);
    g.lineTo(cx - shaft, throatY);
    g.lineTo(cx - wing, wingY);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = line;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.stroke();
    }
  };
  draw('#ffffff', 'rgba(18, 48, 88, 0.7)', 5);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function ribbonAlong(pts: THREE.Vector3[], halfW: number, lift: number, vRepeat: number): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let dist = 0;
  const up = new THREE.Vector3(0, 1, 0);
  const tan = new THREE.Vector3();
  const side = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[Math.min(i + 1, pts.length - 1)];
    const p = pts[Math.max(i - 1, 0)];
    tan.copy(i === 0 ? b : i === pts.length - 1 ? a : b).sub(i === 0 ? a : i === pts.length - 1 ? p : p);
    if (i !== 0 && i !== pts.length - 1) tan.copy(b).sub(p);
    else if (i === 0) tan.copy(b).sub(a);
    else tan.copy(a).sub(p);
    if (tan.lengthSq() < 1e-8) tan.set(0, 0, 1);
    else tan.normalize();
    side.crossVectors(up, tan);
    if (side.lengthSq() < 1e-8) side.set(1, 0, 0);
    else side.normalize();
    if (i > 0) dist += a.distanceTo(pts[i - 1]);
    const y = a.y + lift;
    pos.push(a.x - side.x * halfW, y, a.z - side.z * halfW);
    pos.push(a.x + side.x * halfW, y, a.z + side.z * halfW);
    const v = dist / Math.max(12, vRepeat);
    uv.push(0, v, 1, v);
    if (i > 0) {
      const r = (i - 1) * 2;
      idx.push(r, r + 1, r + 2, r + 1, r + 3, r + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Channel-network KML as dark-blue 3D pipes with white arrows travelling
 * from each tributary's first vertex to its last (KML order = flow direction).
 */
export class KmlTributaryPipesLayer {
  public group: THREE.Group;
  private options: Required<KmlTributaryPipesOptions>;
  private payload: TributaryNetworkPayload;
  private terrain: TerrainMesh;
  private pipeMesh: THREE.Mesh | null = null;
  private pipeMat: THREE.ShaderMaterial | null = null;
  private arrowMesh: THREE.Mesh | null = null;
  private arrowMat: THREE.ShaderMaterial | null = null;
  private arrowTex: THREE.CanvasTexture | null = null;
  private draped: { order: number; color: [number, number, number]; pts: THREE.Vector3[]; lengthM: number }[] = [];
  private lookDir = new THREE.Vector3();

  constructor(payload: TributaryNetworkPayload, terrain: TerrainMesh, options: KmlTributaryPipesOptions) {
    this.payload = payload;
    this.terrain = terrain;
    this.options = {
      waterRefLevel: null,
      basinExaggeration: null,
      visible: true,
      ...options
    };
    this.group = new THREE.Group();
    this.group.name = 'KmlTributaryPipes';
    this.drape();
    this.rebuildMeshes();
    this.group.visible = this.options.visible !== false;
  }

  private sceneY(elevation: number, x: number, z: number): number {
    return elevationToSceneY(
      elevation,
      this.options.verticalExaggeration,
      this.options.verticalDatum,
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      x,
      z
    );
  }

  private drape() {
    this.draped = [];
    for (const seg of this.payload.segments) {
      let run: THREE.Vector3[] = [];
      const flush = () => {
        this.simplify(run);
        if (run.length >= 2) {
          let lengthM = 0;
          for (let i = 1; i < run.length; i++) lengthM += run[i].distanceTo(run[i - 1]);
          this.draped.push({
            order: seg.order,
            color: seg.color ?? colorForOrder(seg.order),
            pts: run,
            lengthM
          });
        }
        run = [];
      };
      for (const [x, z] of seg.points) {
        const sampled = this.terrain.sampleSurfaceElevation(x, z);
        if (sampled == null || !Number.isFinite(sampled)) {
          flush();
          continue;
        }
        run.push(new THREE.Vector3(x, this.sceneY(sampled, x, z) + pipeRadius(seg.order) * 0.55, z));
      }
      flush();
    }
  }

  private simplify(pts: THREE.Vector3[]) {
    if (pts.length <= 36) return;
    const step = Math.ceil(pts.length / 32);
    const kept: THREE.Vector3[] = [pts[0]];
    for (let i = step; i < pts.length - 1; i += step) kept.push(pts[i]);
    kept.push(pts[pts.length - 1]);
    pts.length = 0;
    pts.push(...kept);
  }

  private rebuildMeshes() {
    if (this.pipeMesh) {
      this.group.remove(this.pipeMesh);
      this.pipeMesh.geometry.dispose();
      this.pipeMat?.dispose();
      this.pipeMesh = null;
      this.pipeMat = null;
    }
    if (this.arrowMesh) {
      this.group.remove(this.arrowMesh);
      this.arrowMesh.geometry.dispose();
      this.arrowMat?.dispose();
      this.arrowMesh = null;
      this.arrowMat = null;
    }
    this.arrowTex?.dispose();
    this.arrowTex = null;

    const pipeGeos: THREE.BufferGeometry[] = [];
    const ribbonGeos: THREE.BufferGeometry[] = [];

    for (const seg of this.draped) {
      if (seg.pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(seg.pts, false, 'catmullrom', 0.15);
      const tubular = Math.max(6, Math.min(48, seg.pts.length * 2));
      const r = pipeRadius(seg.order);
      const pipe = new THREE.TubeGeometry(curve, tubular, r, 12, false);
      const nVert = pipe.attributes.position.count;
      const col = new Float32Array(nVert * 3);
      const tint = new THREE.Color().setRGB(seg.color[0], seg.color[1], seg.color[2], THREE.SRGBColorSpace);
      for (let i = 0; i < nVert; i++) {
        col[i * 3] = tint.r;
        col[i * 3 + 1] = tint.g;
        col[i * 3 + 2] = tint.b;
      }
      pipe.setAttribute('color', new THREE.BufferAttribute(col, 3));
      pipeGeos.push(pipe);
      // Wider ribbon, longer arrow (~half the tile) so heads read from basin height.
      const ribbon = ribbonAlong(seg.pts, r * 0.95, r * 0.32 + 1.6, 28);
      if (ribbon) ribbonGeos.push(ribbon);
    }

    if (!pipeGeos.length) return;

    const pipeMerged = mergeGeometries(pipeGeos, false);
    pipeGeos.forEach((g) => g.dispose());
    if (!pipeMerged) return;
    pipeMerged.computeVertexNormals();

    const fadeUniforms = {
      uTime: { value: 0 },
      uShowAll: { value: 0 },
      uNear: { value: 1400 },
      uFar: { value: 2600 }
    };
    this.pipeMat = new THREE.ShaderMaterial({
      uniforms: fadeUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      vertexShader: `
        attribute vec3 color;
        varying vec3 vWorldN;
        varying vec3 vView;
        varying vec3 vCol;
        varying float vCamDist;
        void main() {
          vCol = color;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldN = normalize(mat3(modelMatrix) * normal);
          vView = cameraPosition - wp.xyz;
          vCamDist = length(vView);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uShowAll;
        uniform float uNear;
        uniform float uFar;
        varying vec3 vWorldN;
        varying vec3 vView;
        varying vec3 vCol;
        varying float vCamDist;
        void main() {
          float vis = mix(smoothstep(uFar, uNear, vCamDist), 1.0, uShowAll);
          if (vis < 0.04) discard;
          vec3 n = normalize(vWorldN);
          vec3 v = normalize(vView);
          float fres = pow(1.0 - abs(dot(n, v)), 3.0);
          float lit = 0.72 + 0.28 * max(0.0, dot(n, vec3(0.15, 0.95, 0.22)));
          vec3 glass = vCol * lit;
          glass += vCol * fres * 0.35;
          glass += vec3(0.18) * pow(max(0.0, dot(n, v)), 40.0);
          gl_FragColor = vec4(glass, (0.78 + fres * 0.14) * vis);
        }
      `
    });
    this.pipeMesh = new THREE.Mesh(pipeMerged, this.pipeMat);
    this.pipeMesh.name = 'TributaryPipes';
    this.pipeMesh.renderOrder = 6;
    this.group.add(this.pipeMesh);

    if (!ribbonGeos.length) return;
    const ribbonMerged = mergeGeometries(ribbonGeos, false);
    ribbonGeos.forEach((g) => g.dispose());
    if (!ribbonMerged) return;
    this.arrowTex = makeArrowTexture();
    this.arrowMat = new THREE.ShaderMaterial({
      uniforms: {
        map: { value: this.arrowTex },
        uShowAll: { value: 0 },
        uNear: { value: 1400 },
        uFar: { value: 2600 },
        uMapOffset: { value: new THREE.Vector2(0, 0) }
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      vertexShader: `
        varying vec2 vUv;
        varying float vCamDist;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vCamDist = length(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        uniform float uShowAll;
        uniform float uNear;
        uniform float uFar;
        uniform vec2 uMapOffset;
        varying vec2 vUv;
        varying float vCamDist;
        void main() {
          float vis = mix(smoothstep(uFar, uNear, vCamDist), 1.0, uShowAll);
          vec4 t = texture2D(map, vUv + uMapOffset);
          if (t.a < 0.2 || vis < 0.04) discard;
          gl_FragColor = vec4(t.rgb, t.a * vis);
        }
      `
    });
    this.arrowMesh = new THREE.Mesh(ribbonMerged, this.arrowMat);
    this.arrowMesh.name = 'TributaryArrows';
    this.arrowMesh.renderOrder = 8;
    this.group.add(this.arrowMesh);
  }

  public setVisible(visible: boolean) {
    this.group.visible = visible;
  }

  public setVerticalExaggeration(ve: number) {
    if (ve === this.options.verticalExaggeration) return;
    this.options.verticalExaggeration = ve;
    this.drape();
    this.rebuildMeshes();
  }

  public setBasinExaggeration(bx: number | null) {
    const next = bx != null && bx > 1 ? bx : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.drape();
    this.rebuildMeshes();
  }

  public animate(elapsed: number, camera?: THREE.Camera) {
    const showAll = camera ? this.isOverview(camera) : 0;
    if (this.pipeMat) {
      this.pipeMat.uniforms.uTime.value = elapsed;
      this.pipeMat.uniforms.uShowAll.value = showAll;
    }
    if (this.arrowMat) {
      this.arrowMat.uniforms.uShowAll.value = showAll;
      this.arrowMat.uniforms.uMapOffset.value.set(0, -(elapsed * 0.22) % 1);
    }
  }

  /** Whole-basin view (top plan / zoomed out): keep every stream on. */
  private isOverview(camera: THREE.Camera): number {
    camera.getWorldDirection(this.lookDir);
    const lookingDown = -this.lookDir.y;
    const alt = camera.position.y;
    const range = camera.position.length();
    return lookingDown > 0.58 || alt > 2400 || range > 4800 ? 1 : 0;
  }

  public dispose() {
    this.pipeMesh?.geometry.dispose();
    this.pipeMat?.dispose();
    this.arrowMesh?.geometry.dispose();
    this.arrowMat?.dispose();
    this.arrowTex?.dispose();
  }
}
