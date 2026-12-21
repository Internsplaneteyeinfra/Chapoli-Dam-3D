import * as THREE from 'three';
import { WaterDepthPayload } from '../../types/waterDepth';
import { elevationToSceneY } from '../../utils/coordinates';

export interface PermanentWaterLayerOptions {
  visible: boolean;
  waterLevel: number;
  baselineLevel?: number;
  verticalExaggeration: number;
  opacity: number;
  /** Extra exaggeration applied only to the water body's depth (bottom goes depth x scale below the surface) */
  depthScale: number;
  /** Plateau sites (Pimpalgaon): DEM vertical datum and hybrid hills/bed scene transform */
  verticalDatum?: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
}

// Body colours: light blue at the surface edge fading to deep navy at the bottom
const BODY_TOP = new THREE.Color('#38bdf8');
const BODY_DEEP = new THREE.Color('#0c2d5a');

// Flow toward the dam (west, -X), in UV units per second
export const FLOW_SPEED = 0.012;
export const RIPPLE_REPEAT = 22;

/** Tileable ripple normal map built from a few periodic sine waves. */
export const createRippleNormalMap = (size = 256): THREE.DataTexture => {
  const h = new Float32Array(size * size);
  const waves = [
    { kx: 3, ky: 1, a: 1.0, p: 0.0 },
    { kx: -2, ky: 4, a: 0.7, p: 1.3 },
    { kx: 5, ky: -3, a: 0.45, p: 2.1 },
    { kx: 1, ky: 7, a: 0.3, p: 0.6 },
    { kx: 8, ky: 2, a: 0.2, p: 2.9 }
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const w of waves) {
        v += w.a * Math.sin(2 * Math.PI * (w.kx * x + w.ky * y) / size + w.p);
      }
      h[y * size + x] = v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 2.2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)];
      const r = h[y * size + ((x + 1) % size)];
      const d = h[((y - 1 + size) % size) * size + x];
      const u = h[((y + 1) % size) * size + x];
      const n = new THREE.Vector3((l - r) * strength, (d - u) * strength, 1).normalize();
      const i = (y * size + x) * 4;
      data[i] = (n.x * 0.5 + 0.5) * 255;
      data[i + 1] = (n.y * 0.5 + 0.5) * 255;
      data[i + 2] = (n.z * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(RIPPLE_REPEAT, RIPPLE_REPEAT);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
};

/**
 * Sentinel-1 permanent water rendered as a 3D water body:
 * - a flowing surface at the water level, shaded blue by Sentinel-2 relative
 *   depth (light blue = shallow, navy = deep), with ripples drifting toward the dam;
 * - side walls extruded down by the satellite depth (6.5 - 20 m) times `depthScale`,
 *   meeting the reservoir bed, which is carved to the same depth (TerrainMesh.setBedCarve).
 */
export class PermanentWaterLayer {
  public group: THREE.Group;
  private wd: WaterDepthPayload;
  private options: PermanentWaterLayerOptions;

  private surface: THREE.Mesh;
  private surfaceMaterial: THREE.MeshStandardMaterial;
  private body: THREE.Mesh | null = null;
  private bodyMaterial: THREE.MeshStandardMaterial;
  private texture: THREE.Texture | null = null;
  private rippleMap: THREE.DataTexture;
  /** Off by default — extruded shoreline walls look like a dam ring around the lake. */
  private bodyVisible = false;

  constructor(wd: WaterDepthPayload, options: PermanentWaterLayerOptions) {
    this.wd = wd;
    this.options = options;
    this.group = new THREE.Group();
    this.group.name = 'PermanentWaterDepthGroup';

    this.rippleMap = createRippleNormalMap();

    // Chapoli-matched water look: soft specular, readable depth blues (not glittery cyan)
    this.surfaceMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.32,
      metalness: 0.08,
      normalMap: this.rippleMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
      emissive: 0xffffff,
      emissiveIntensity: 0.28,
      transparent: true,
      opacity: options.opacity,
      // Wet-cell mesh only — no full-plane alpha punch-through of dry hills
      alphaTest: 0.02,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.FrontSide
    });

    this.bodyMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.38,
      metalness: 0.06,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.28,
      transparent: true,
      opacity: Math.min(0.8, options.opacity),
      depthWrite: false,
      side: THREE.FrontSide
    });

    const b = wd.bbox.local;
    // Keep ripple wavelength similar to Chapoli (~800 m span → RIPPLE_REPEAT tiles)
    const span = Math.max(b.width, b.depth);
    const rippleTiles = Math.max(RIPPLE_REPEAT, Math.round(RIPPLE_REPEAT * (span / 800)));
    this.rippleMap.repeat.set(rippleTiles, rippleTiles);

    // Surface is built from wet cells only (not a full bbox plane that floods hills).
    this.surface = new THREE.Mesh(new THREE.BufferGeometry(), this.surfaceMaterial);
    this.surface.renderOrder = 5;
    this.surface.userData = { isPermanentWater: true };
    this.group.add(this.surface);

    new THREE.TextureLoader().load(wd.depth.dataUrl, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      this.texture = tex;
      this.surfaceMaterial.map = tex;
      this.surfaceMaterial.emissiveMap = tex;
      this.surfaceMaterial.needsUpdate = true;
    });

    this.rebuild();
    this.group.visible = options.visible;
  }

  /** Build a water surface mesh only over wet satellite cells — prevents a flat plane flooding dry hills. */
  private rebuildWetSurface(topY: number) {
    const { width: W, height: H } = this.wd.gridDimensions;
    const grid = this.wd.waterGrid;
    const b = this.wd.bbox.local;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const cx = (c: number) => b.minX + (c / W) * b.width;
    const cz = (r: number) => b.minZ + (r / H) * b.depth;

    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!grid[r][c]) continue;
        const base = positions.length / 3;
        const x0 = cx(c);
        const x1 = cx(c + 1);
        const z0 = cz(r);
        const z1 = cz(r + 1);
        // UV: image top = north = minZ → v decreases as z increases
        const u0 = c / W;
        const u1 = (c + 1) / W;
        const v0 = 1 - r / H;
        const v1 = 1 - (r + 1) / H;
        positions.push(x0, topY, z0, x1, topY, z0, x0, topY, z1, x1, topY, z1);
        uvs.push(u0, v0, u1, v0, u0, v1, u1, v1);
        indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
      }
    }

    this.surface.geometry.dispose();
    if (positions.length === 0) {
      this.surface.geometry = new THREE.BufferGeometry();
      this.surface.position.y = 0;
      return;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    this.surface.geometry = geo;
    this.surface.position.y = 0; // Y baked into vertices
  }

  /** Corner (vertex) depth = mean depth of the wet cells touching that corner. */
  private cornerDepths(): Float32Array {
    const { width: W, height: H } = this.wd.gridDimensions;
    const grid = this.wd.waterGrid;
    const depth = this.wd.depthGrid;
    const out = new Float32Array((W + 1) * (H + 1));
    for (let r = 0; r <= H; r++) {
      for (let c = 0; c <= W; c++) {
        let sum = 0;
        let n = 0;
        for (const [rr, cc] of [[r - 1, c - 1], [r - 1, c], [r, c - 1], [r, c]]) {
          if (rr >= 0 && rr < H && cc >= 0 && cc < W && grid[rr][cc]) {
            sum += depth[rr][cc];
            n++;
          }
        }
        out[r * (W + 1) + c] = n ? sum / n : 0;
      }
    }
    return out;
  }

  private sceneY(elevM: number): number {
    return elevationToSceneY(
      elevM,
      this.options.verticalExaggeration,
      this.options.verticalDatum ?? 0,
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null
    );
  }

  /** Rebuild the extruded water walls for the current level, depth scale and exaggeration. */
  private rebuild() {
    const topY = this.sceneY(this.options.waterLevel);
    this.rebuildWetSurface(topY);

    if (this.body) {
      this.group.remove(this.body);
      this.body.geometry.dispose();
      this.body = null;
    }

    const { width: W, height: H } = this.wd.gridDimensions;
    const grid = this.wd.waterGrid;
    const b = this.wd.bbox.local;
    const maxDepth = this.wd.depth.maxDepthM || 20;
    const corners = this.cornerDepths();

    const positions: number[] = [];
    const colors: number[] = [];
    const cx = (c: number) => b.minX + (c / W) * b.width;
    const cz = (r: number) => b.minZ + (r / H) * b.depth;
    const depthAt = (r: number, c: number) => corners[r * (W + 1) + c];
    const baseline = this.options.baselineLevel ?? this.options.waterLevel;
    const bottomY = (r: number, c: number) => {
      const bedElev = baseline - depthAt(r, c) * this.options.depthScale;
      return Math.min(topY, this.sceneY(bedElev));
    };
    // Same Chapoli ramp bias: avoid pale fringe on walls
    const colorFor = (d: number) => {
      const t = 0.22 + 0.78 * Math.min(1, Math.max(0, d / maxDepth));
      return BODY_TOP.clone().lerp(BODY_DEEP, t);
    };

    const pushVert = (x: number, y: number, z: number, col: THREE.Color) => {
      positions.push(x, y, z);
      colors.push(col.r, col.g, col.b);
    };

    const isWet = (r: number, c: number) => r >= 0 && r < H && c >= 0 && c < W && !!grid[r][c];

    // Wall quad between grid corners (r0,c0)-(r1,c1), from surface down to the bottom
    const pushWall = (r0: number, c0: number, r1: number, c1: number) => {
      const b0 = bottomY(r0, c0), b1 = bottomY(r1, c1);
      // Skip if water level is at or below bed elevation
      if (topY <= b0 && topY <= b1) return;
      const x0 = cx(c0), z0 = cz(r0), x1 = cx(c1), z1 = cz(r1);
      const deep0 = colorFor(depthAt(r0, c0)), deep1 = colorFor(depthAt(r1, c1));
      pushVert(x0, topY, z0, BODY_TOP);
      pushVert(x1, topY, z1, BODY_TOP);
      pushVert(x0, b0, z0, deep0);
      pushVert(x1, topY, z1, BODY_TOP);
      pushVert(x1, b1, z1, deep1);
      pushVert(x0, b0, z0, deep0);
    };

    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (!grid[r][c]) continue;

        // No bottom faces: the reservoir bed is carved to this depth and forms the floor.
        // Walls on edges facing dry cells
        if (!isWet(r - 1, c)) pushWall(r, c, r, c + 1);
        if (!isWet(r + 1, c)) pushWall(r + 1, c, r + 1, c + 1);
        if (!isWet(r, c - 1)) pushWall(r, c, r + 1, c);
        if (!isWet(r, c + 1)) pushWall(r, c + 1, r + 1, c + 1);
      }
    }

    if (positions.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
      geo.computeVertexNormals();

      this.body = new THREE.Mesh(geo, this.bodyMaterial);
      this.body.renderOrder = 4;
      this.body.name = 'PermanentWaterBody';
      this.body.visible = this.bodyVisible;
      this.group.add(this.body);
    }
  }

  public setWaterLevel(level: number) {
    if (this.options.waterLevel === level) return;
    const prevY = this.sceneY(this.options.waterLevel);
    this.options.waterLevel = level;
    const nextY = this.sceneY(level);
    this.surface.position.y += nextY - prevY;
    if (this.bodyVisible) this.rebuild();
  }

  public setDepthScale(scale: number) {
    if (this.options.depthScale === scale) return;
    this.options.depthScale = scale;
    this.rebuild();
  }

  public updateExaggeration(exaggeration: number) {
    if (this.options.verticalExaggeration === exaggeration) return;
    this.options.verticalExaggeration = exaggeration;
    this.rebuild();
  }

  public setSceneTransform(opts: {
    verticalExaggeration?: number;
    waterRefLevel?: number | null;
    basinExaggeration?: number | null;
  }) {
    if (opts.verticalExaggeration != null) this.options.verticalExaggeration = opts.verticalExaggeration;
    if (opts.waterRefLevel !== undefined) this.options.waterRefLevel = opts.waterRefLevel;
    if (opts.basinExaggeration !== undefined) this.options.basinExaggeration = opts.basinExaggeration;
    this.rebuild();
  }

  public setOpacity(opacity: number) {
    this.options.opacity = opacity;
    this.surfaceMaterial.opacity = opacity;
    this.bodyMaterial.opacity = Math.min(0.8, opacity);
  }

  /** Show or hide the extruded side walls (the surface stays); hidden while silt is shown. */
  public setBodyVisible(visible: boolean) {
    this.bodyVisible = visible;
    if (this.body) this.body.visible = visible;
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  /** Drift the ripple normal map toward the dam for a flowing-water surface. */
  public animate(clock: THREE.Clock) {
    if (!this.group.visible) return;
    const t = clock.getElapsedTime();
    this.rippleMap.offset.set(t * FLOW_SPEED * RIPPLE_REPEAT * 0.1, Math.sin(t * 0.25) * 0.02);
  }

  public dispose() {
    this.texture?.dispose();
    this.rippleMap.dispose();
    this.surface.geometry.dispose();
    this.surfaceMaterial.dispose();
    this.body?.geometry.dispose();
    this.bodyMaterial.dispose();
  }
}
