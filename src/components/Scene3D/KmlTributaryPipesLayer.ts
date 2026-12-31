import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { TributaryNetworkPayload } from '../../types/tributaries';
import { elevationToSceneY } from '../../utils/coordinates';
import { WATER, type FlowLine } from '../../utils/streamFlow';
import { GeoTransform } from '../../utils/coordinates';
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
  // Keep the network as a readable channel trace at the dam close-up scale.
  // The old 6–21 m radii merged adjacent tributaries into broad coloured slabs.
  return 0.55 + visualOrder(order) * 0.3;
}

/** Same palette as the KML LineStyle (Strahler order). */
function colorForOrder(order: number): [number, number, number] {
  if (order <= 1) return [1, 1, 0];
  if (order <= 2) return [0, 1, 0];
  if (order <= 5) return [1, 0.5, 0];
  if (order <= 15) return [1, 0, 1];
  return [1, 0, 0];
}

/** Line width on screen: water by the discharge level of its cell, dry streams thin */
function lineWidth(line: FlowLine): number {
  if (line.speed <= 0) return 3;
  return line.radius >= 22 ? 11 : line.radius >= 17 ? 9 : 7;
}

const MAX_ARROWS = 6000;

/** A flat arrow head pointing along +Z, white with a dark blue edge */
function makeArrowHeads(): THREE.InstancedMesh {
  const head = (scale: number, y: number) => {
    const tip = [0, y, 0.62 * scale];
    const left = [-0.55 * scale, y, -0.48 * scale];
    const notch = [0, y, -0.14 * scale];
    const right = [0.55 * scale, y, -0.48 * scale];
    return [...tip, ...left, ...notch, ...tip, ...notch, ...right];
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...head(1.34, 0), ...head(1, 0.02)], 3));
  const edge = new THREE.Color('#0b3d86');
  const fill = new THREE.Color('#ffffff');
  const colours: number[] = [];
  for (const tint of [edge, fill]) for (let i = 0; i < 6; i++) colours.push(tint.r, tint.g, tint.b);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8
  });
  const mesh = new THREE.InstancedMesh(geometry, material, MAX_ARROWS);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.renderOrder = 24;
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  return mesh;
}

/** A stream run holding water, measured so arrows can be placed along it */
interface ArrowRun {
  id: string;
  speed: number;
  pts: THREE.Vector3[];
  /** Distance from the start to each point */
  at: number[];
  mid: THREE.Vector3;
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
  private draped: { id: string; order: number; color: [number, number, number]; pts: THREE.Vector3[]; lengthM: number; line?: FlowLine }[] = [];
  private pipeRanges: Array<{ start: number; end: number; stream: { id: string; order: number; lengthM: number; color: [number, number, number]; info?: string } }> = [];
  private hoveredId: string | null = null;
  private hoverMeshes: THREE.Mesh[] = [];
  private lookDir = new THREE.Vector3();
  private flows: FlowLine[] | null = null;
  /** Flow lines are not drawn below this level, so parts inside the reservoir stay on top of the water */
  private surface = 0;
  /** The day's streams as flat lines of a fixed screen width, as on the 2D map */
  private flowLines: LineSegments2[] = [];
  private focusLines: LineSegments2[] = [];
  private focusId: string | null = null;
  private arrows: THREE.InstancedMesh | null = null;
  private arrowRuns: ArrowRun[] = [];
  /** Middle of all the day's streams, to judge how far the camera has pulled back */
  private flowCentre = new THREE.Vector3();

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
    if (this.flows) {
      this.drapeFlows(this.flows);
      return;
    }
    for (const seg of this.payload.segments) {
      let run: THREE.Vector3[] = [];
      const flush = () => {
        this.simplify(run);
        if (run.length >= 2) {
          this.draped.push({
            id: seg.id,
            order: seg.order,
            color: seg.color ?? colorForOrder(seg.order),
            pts: run,
            lengthM: seg.lengthM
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

  private drapeFlows(lines: FlowLine[]) {
    const geo = new GeoTransform(this.payload.origin);
    for (const line of lines) {
      let run: THREE.Vector3[] = [];
      let ground: number[] = [];
      const flush = () => {
        if (run.length >= 2) {
          // The moving dashes follow the point order, so make that run downhill
          if (ground[ground.length - 1] > ground[0] + 1) run.reverse();
          this.draped.push({ id: line.id, order: 1, color: [0, 0, 0], pts: run, lengthM: line.lengthM, line });
        }
        run = [];
        ground = [];
      };
      const local = line.points.map(([lat, lon]) => geo.utmToLocal(...geo.wgs84ToUTM(lon, lat)));
      for (let i = 0; i < local.length; i++) {
        const [ax, az] = local[Math.max(0, i - 1)];
        const [bx, bz] = local[i];
        // Extra points every 30 m keep the line on the ground between the mapped ones
        const steps = i ? Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 30)) : 1;
        for (let k = 1; k <= steps; k++) {
          const x = ax + ((bx - ax) * k) / steps;
          const z = az + ((bz - az) * k) / steps;
          // Beyond the edge of the 3D ground a stream is carried on at the height of that edge
          const sampled = this.terrain.sampleSurfaceElevation(x, z) ?? this.terrain.sampleNearestElevation(x, z);
          if (sampled == null || !Number.isFinite(sampled)) {
            flush();
            continue;
          }
          ground.push(sampled);
          run.push(new THREE.Vector3(x, this.sceneY(Math.max(sampled, this.surface), x, z) + 6, z));
        }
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

  /** One object for many runs: each segment is a pair of points */
  private makeLines(
    runs: { pts: THREE.Vector3[]; colour: THREE.ColorRepresentation }[],
    width: number,
    order: number
  ): LineSegments2 {
    const positions: number[] = [];
    const colours: number[] = [];
    const tint = new THREE.Color();
    for (const run of runs) {
      tint.set(run.colour);
      for (let i = 1; i < run.pts.length; i++) {
        const a = run.pts[i - 1];
        const b = run.pts[i];
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
        colours.push(tint.r, tint.g, tint.b, tint.r, tint.g, tint.b);
      }
    }
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    geometry.setColors(colours);
    const material = new LineMaterial({
      vertexColors: true,
      linewidth: width,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4
    });
    material.toneMapped = false;
    const lines = new LineSegments2(geometry, material);
    lines.userData.width = width;
    lines.renderOrder = order;
    lines.frustumCulled = false;
    lines.raycast = () => {};
    this.group.add(lines);
    return lines;
  }

  private dropLines(list: LineSegments2[]) {
    for (const lines of list) {
      this.group.remove(lines);
      lines.geometry.dispose();
      lines.material.dispose();
    }
    list.length = 0;
  }

  private drawFlowLines() {
    if (!this.draped.length) return;
    const byWidth = new Map<number, typeof this.draped>();
    for (const seg of this.draped) {
      const width = lineWidth(seg.line!);
      let list = byWidth.get(width);
      if (!list) byWidth.set(width, (list = []));
      list.push(seg);
    }
    // Thin (dry) first, so water lies on top where they cross
    [...byWidth.keys()]
      .sort((a, b) => a - b)
      .forEach((width, k) => {
        this.flowLines.push(this.makeLines(byWidth.get(width)!.map((seg) => ({ pts: seg.pts, colour: seg.line!.colour })), width, 17 + k * 0.2));
      });

    this.arrowRuns = this.draped
      .filter((seg) => seg.line!.speed > 0)
      .map((seg) => {
        const at = [0];
        for (let i = 1; i < seg.pts.length; i++) at.push(at[i - 1] + seg.pts[i].distanceTo(seg.pts[i - 1]));
        return { id: seg.id, speed: seg.line!.speed, pts: seg.pts, at, mid: seg.pts[seg.pts.length >> 1] };
      });
    const box = new THREE.Box3();
    this.draped.forEach((seg) => seg.pts.forEach((p) => box.expandByPoint(p)));
    box.getCenter(this.flowCentre);
    this.arrows = makeArrowHeads();
    this.group.add(this.arrows);
    this.drawFocus();
  }

  private drawFocus() {
    this.dropLines(this.focusLines);
    const own = this.focusId ? this.draped.filter((seg) => seg.line && seg.id === this.focusId) : [];
    if (!own.length) return;
    const width = Math.max(...own.map((seg) => lineWidth(seg.line!)), 7);
    this.focusLines.push(this.makeLines(own.map((seg) => ({ pts: seg.pts, colour: '#ffffff' })), width + 7, 20));
    this.focusLines.push(this.makeLines(own.map((seg) => ({ pts: seg.pts, colour: seg.line!.colour })), width + 1, 21));
  }

  private dropArrows() {
    this.arrowRuns = [];
    if (!this.arrows) return;
    this.group.remove(this.arrows);
    this.arrows.geometry.dispose();
    (this.arrows.material as THREE.Material).dispose();
    this.arrows.dispose();
    this.arrows = null;
  }

  /** Arrows slide downstream, faster where the discharge is higher, and keep their size on screen at every zoom */
  private moveArrows(elapsed: number, camera: THREE.Camera, wide: number) {
    const mesh = this.arrows;
    if (!mesh) return;
    const view = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    );
    const spot = new THREE.Vector3();
    const way = new THREE.Vector3();
    const ahead = new THREE.Vector3(0, 0, 1);
    const turn = new THREE.Quaternion();
    const size = new THREE.Vector3();
    const place = new THREE.Matrix4();
    let n = 0;
    for (const run of this.arrowRuns) {
      const length = run.at[run.at.length - 1];
      const far = camera.position.distanceTo(run.mid);
      const focused = run.id === this.focusId;
      // A stub too short to carry an arrow at this zoom is left plain
      if (!focused && length < far * (0.012 + 0.07 * wide)) continue;
      const spacing = Math.min(length, Math.max(40, far * (focused ? 0.075 : 0.075 + 0.2 * wide)));
      if (spacing <= 0) continue;
      const phase = (elapsed * (0.3 + run.speed)) % 1;
      let i = 1;
      for (let s = phase * spacing; s < length && n < MAX_ARROWS; s += spacing) {
        while (i < run.at.length - 1 && run.at[i] < s) i++;
        const a = run.pts[i - 1];
        const b = run.pts[i];
        spot.lerpVectors(a, b, (s - run.at[i - 1]) / Math.max(1e-6, run.at[i] - run.at[i - 1]));
        if (!view.containsPoint(spot)) continue;
        way.subVectors(b, a).normalize();
        const reach = Math.min(420, Math.max(5, camera.position.distanceTo(spot) * (focused ? 0.017 - 0.006 * wide : 0.0135 - 0.0075 * wide)));
        place.compose(spot, turn.setFromUnitVectors(ahead, way), size.setScalar(reach));
        mesh.setMatrixAt(n++, place);
      }
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Marks one stream the way the map does and returns the space it takes up,
   * or the space of all streams when no id is given. Null while the day's streams are not drawn yet.
   */
  public focus(id: string | null): THREE.Box3 | null {
    this.focusId = id;
    if (!this.flows) return null;
    this.drawFocus();
    const box = new THREE.Box3();
    for (const seg of this.draped) if (!id || seg.id === id) seg.pts.forEach((p) => box.expandByPoint(p));
    return box.isEmpty() ? null : box;
  }

  private rebuildMeshes() {
    this.clearHoverMeshes();
    this.dropLines(this.flowLines);
    this.dropLines(this.focusLines);
    this.dropArrows();
    this.hoveredId = null;
    this.pipeRanges = [];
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
    let triangleOffset = 0;

    for (const seg of this.draped) {
      if (seg.pts.length < 2) continue;
      const look = this.lookOf(seg);
      // In flow mode the tube is never seen: it is only wide enough to be easy to point at
      const r = this.flows ? 30 : look.radius;
      const path = seg.pts;
      const curve = new THREE.CatmullRomCurve3(path, false, 'catmullrom', 0.15);
      const tubular = Math.max(6, Math.min(48, seg.pts.length * 2));
      const pipe = new THREE.TubeGeometry(curve, tubular, r, this.flows ? 4 : 12, false);
      const triangleCount = (pipe.index?.count ?? 0) / 3;
      this.pipeRanges.push({
        start: triangleOffset,
        end: triangleOffset + triangleCount,
        stream: { id: seg.id, order: seg.order, lengthM: seg.lengthM, color: seg.color, info: seg.line?.info }
      });
      triangleOffset += triangleCount;
      const nVert = pipe.attributes.position.count;
      const col = new Float32Array(nVert * 3);
      const tint = look.color;
      for (let i = 0; i < nVert; i++) {
        col[i * 3] = tint.r;
        col[i * 3 + 1] = tint.g;
        col[i * 3 + 2] = tint.b;
      }
      pipe.setAttribute('color', new THREE.BufferAttribute(col, 3));
      pipeGeos.push(pipe);
      // Wider ribbon, longer arrow (~half the tile) so heads read from basin height.
      // Dry streams get no arrows: nothing is moving in them
      const ribbon = this.flows ? null : ribbonAlong(path, r * 0.95, r * 0.32 + 1.6, 28);
      if (ribbon) {
        ribbon.setAttribute('aSpeed', new THREE.Float32BufferAttribute(new Array(ribbon.attributes.position.count).fill(look.speed), 1));
        ribbonGeos.push(ribbon);
      }
    }

    if (!pipeGeos.length) return;

    const pipeMerged = mergeGeometries(pipeGeos, false);
    pipeGeos.forEach((g) => g.dispose());
    if (!pipeMerged) return;
    pipeMerged.computeVertexNormals();

    const fadeUniforms = {
      uTime: { value: 0 },
      uShowAll: { value: 1 },
      uNear: { value: 1400 },
      uFar: { value: 2600 }
    };
    this.pipeMat = new THREE.ShaderMaterial({
      uniforms: fadeUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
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
        varying vec3 vWorldN;
        varying vec3 vView;
        varying vec3 vCol;
        void main() {
          vec3 n = normalize(vWorldN);
          vec3 v = normalize(vView);
          float fres = pow(1.0 - abs(dot(n, v)), 3.0);
          float lit = 0.78 + 0.22 * max(0.0, dot(n, vec3(0.15, 0.95, 0.22)));
          vec3 glass = vCol * lit;
          glass += vCol * fres * 0.35;
          glass += vec3(0.18) * pow(max(0.0, dot(n, v)), 40.0);
          gl_FragColor = vec4(glass, 0.95 + fres * 0.05);
        }
      `
    });
    this.pipeMesh = new THREE.Mesh(pipeMerged, this.pipeMat);
    this.pipeMesh.name = 'TributaryPipes';
    this.pipeMesh.renderOrder = 18;
    this.group.add(this.pipeMesh);

    if (this.flows) {
      this.pipeMat.visible = false;
      this.drawFlowLines();
      return;
    }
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
        uTime: { value: 0 }
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      vertexShader: `
        attribute float aSpeed;
        uniform float uTime;
        varying vec2 vUv;
        varying float vCamDist;
        varying float vShift;
        void main() {
          vUv = uv;
          vShift = fract(uTime * aSpeed);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vCamDist = length(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        varying vec2 vUv;
        varying float vShift;
        void main() {
          vec4 t = texture2D(map, vec2(vUv.x, vUv.y - vShift));
          if (t.a < 0.2) discard;
          gl_FragColor = vec4(t.rgb, t.a);
        }
      `
    });
    this.arrowMesh = new THREE.Mesh(ribbonMerged, this.arrowMat);
    this.arrowMesh.name = 'TributaryArrows';
    this.arrowMesh.renderOrder = 19;
    this.group.add(this.arrowMesh);
  }

  /** The streams of one day; null goes back to the plain channel network. */
  public setFlows(flows: FlowLine[] | null, surface: number) {
    if (flows === this.flows && surface === this.surface) return;
    this.flows = flows;
    this.surface = surface;
    if (!flows) this.focusId = null;
    this.drape();
    this.rebuildMeshes();
  }

  private lookOf(seg: { order: number; color: [number, number, number]; line?: FlowLine }) {
    if (seg.line) return { radius: seg.line.radius, speed: seg.line.speed, color: new THREE.Color(seg.line.colour) };
    return { radius: pipeRadius(seg.order), speed: 0.22, color: new THREE.Color().setRGB(...seg.color, THREE.SRGBColorSpace) };
  }

  public setVisible(visible: boolean) {
    this.group.visible = visible;
    if (!visible) this.setHovered(null);
  }

  public pick(raycaster: THREE.Raycaster): { id: string; order: number; lengthM: number; color: [number, number, number]; info?: string; point: THREE.Vector3 } | null {
    if (!this.group.visible || !this.pipeMesh?.visible) return null;
    const hit = raycaster.intersectObject(this.pipeMesh, false)[0];
    if (!hit || hit.faceIndex == null) return null;
    const range = this.pipeRanges.find((item) => hit.faceIndex! >= item.start && hit.faceIndex! < item.end);
    if (!range) return null;
    return { ...range.stream, point: hit.point };
  }

  public setHovered(id: string | null) {
    if (id === this.hoveredId) return;
    this.clearHoverMeshes();
    this.hoveredId = id;
    if (!id || !this.group.visible) return;
    const streams = this.draped.filter((seg) => seg.id === id);
    if (this.flows) {
      if (streams.length) this.hoverMeshes.push(this.makeLines(streams.map((seg) => ({ pts: seg.pts, colour: '#e8fbff' })), lineWidth(streams[0].line!) + 2, 23));
      return;
    }
    for (const seg of streams) {
      if (seg.pts.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(seg.pts, false, 'catmullrom', 0.15);
      const mesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.max(6, Math.min(48, seg.pts.length * 2)), this.lookOf(seg).radius + 0.65, 12, false),
        new THREE.MeshBasicMaterial({ color: 0xe8fbff, transparent: true, opacity: 0.95, depthWrite: false })
      );
      mesh.renderOrder = 20;
      mesh.userData.streamHover = true;
      this.hoverMeshes.push(mesh);
      this.group.add(mesh);
    }
  }

  private clearHoverMeshes() {
    for (const mesh of this.hoverMeshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.hoverMeshes = [];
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
    if (camera) {
      // 0 close to the ground, 1 with the whole network in view: lines and arrows slim down so they do not merge
      const wide = Math.min(1, Math.max(0, (camera.position.y - this.flowCentre.y - 1500) / 6000));
      for (const lines of [...this.flowLines, ...this.focusLines, ...this.hoverMeshes]) {
        const width = lines.userData.width as number | undefined;
        if (width != null) (lines as LineSegments2).material.linewidth = width * (1 - 0.62 * wide);
      }
      this.moveArrows(elapsed, camera, wide);
    }
    if (this.pipeMat && this.pipeMat.uniforms.uTime) {
      this.pipeMat.uniforms.uTime.value = elapsed;
    }
    if (this.arrowMat) this.arrowMat.uniforms.uTime.value = elapsed;
  }

  public dispose() {
    this.clearHoverMeshes();
    this.dropLines(this.flowLines);
    this.dropLines(this.focusLines);
    this.dropArrows();
    this.pipeMesh?.geometry.dispose();
    this.pipeMat?.dispose();
    this.arrowMesh?.geometry.dispose();
    this.arrowMat?.dispose();
    this.arrowTex?.dispose();
  }
}
