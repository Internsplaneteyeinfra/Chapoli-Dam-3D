import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { WaterDepthPayload, sampleWaterWetness } from '../../types/waterDepth';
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
  /**
   * When set, the wet surface is flooded to the DEM shoreline (cells below water level
   * in the basin / connected to satellite water) so the lake meets the river banks.
   */
  floodTerrain?: ChapoliData | null;
  /** WRD / storage-curve lake area (ha). Shoreline is fitted so 3D water matches filled vs empty. */
  targetAreaHa?: number | null;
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
      roughness: 0.48,
      metalness: 0.04,
      normalMap: this.rippleMap,
      normalScale: new THREE.Vector2(0.16, 0.16),
      emissive: 0xffffff,
      emissiveIntensity: 0.16,
      transparent: true,
      opacity: options.opacity,
      // Wet-cell mesh only — no full-plane alpha punch-through of dry hills
      alphaTest: 0.02,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide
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

  /** Keep water on the reservoir side of the dam axis (same clip as WaterSurface). */
  private onReservoirSide(x: number, z: number, data: ChapoliData): boolean {
    const dam = data.dam_geometry;
    if (!dam) return true;
    const cl = dam.centreline_local;
    const margin = Math.max(5, (dam.crestWidth_m || 8) * 0.5 + 1.5);
    if (cl && cl.length >= 2) {
      let bestD = Infinity;
      let bestSide = 0;
      for (let i = 0; i < cl.length - 1; i++) {
        const [ax, az] = cl[i];
        const [bx, bz] = cl[i + 1];
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz || 1;
        let t = ((x - ax) * dx + (z - az) * dz) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = ax + t * dx;
        const pz = az + t * dz;
        const d = Math.hypot(x - px, z - pz);
        if (d < bestD) {
          bestD = d;
          const segLen = Math.sqrt(len2) || 1;
          bestSide = (dx * (z - az) - dz * (x - ax)) / segLen;
        }
      }
      const [nx, nz] = cl[0];
      const [sx, sz] = cl[cl.length - 1];
      const ax = sx - nx;
      const az = sz - nz;
      const originSide = ax * (0 - nz) - az * (0 - nx);
      return bestSide * Math.sign(originSide || 1) >= -margin;
    }
    const [nx, nz] = dam.northAbutmentLocal;
    const [sx, sz] = dam.southAbutmentLocal;
    const ax = sx - nx;
    const az = sz - nz;
    const len = Math.hypot(ax, az) || 1;
    const side = (ax * (z - nz) - az * (x - nx)) / len;
    const originSide = ax * (0 - nz) - az * (0 - nx);
    return side * Math.sign(originSide) >= -margin;
  }

  /**
   * Smooth water lid: marching-squares along the live-storage contour (not DEM pixels).
   * Iso is nudged so surface area matches WRD lake area (filled vs empty).
   */
  private rebuildDemFloodSurface(topY: number) {
    const data = this.options.floodTerrain;
    if (!data?.cells?.length) {
      this.rebuildWetSurface(topY);
      return;
    }
    const { width: W, height: H } = data.dem;
    const cells = data.cells;
    const wl = this.options.waterLevel;
    const elevOf = (i: number): number | null => {
      const c = cells[i];
      if (!c?.isValid || c.elevation == null) return null;
      return c.elevation;
    };

    // The storage polygon stops short of the two dam abutments. Bridge that small
    // mapping gap on the reservoir side so the live waterline meets the wall ends.
    const terminalApproach = new Uint8Array(W * H);
    const centreline = data.dam_geometry?.centreline_local;
    if (centreline && centreline.length > 1) {
      const cumulative = new Float64Array(centreline.length);
      for (let k = 1; k < centreline.length; k++) {
        cumulative[k] = cumulative[k - 1] + Math.hypot(
          centreline[k][0] - centreline[k - 1][0],
          centreline[k][1] - centreline[k - 1][1]
        );
      }
      const totalLength = cumulative[centreline.length - 1];
      const terminalLength = 450;
      const corridorWidth = 240;
      const [firstX, firstZ] = centreline[0];
      const [lastX, lastZ] = centreline[centreline.length - 1];
      const chordX = lastX - firstX;
      const chordZ = lastZ - firstZ;
      const reservoirSide = Math.sign(chordX * (0 - firstZ) - chordZ * (0 - firstX)) || 1;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (!cell?.isValid) continue;
        for (let k = 0; k < centreline.length - 1; k++) {
          const start = cumulative[k];
          const end = cumulative[k + 1];
          if (start > terminalLength && totalLength - end > terminalLength) continue;
          const [ax, az] = centreline[k];
          const [bx, bz] = centreline[k + 1];
          const dx = bx - ax;
          const dz = bz - az;
          const len2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((cell.localX - ax) * dx + (cell.localZ - az) * dz) / len2));
          const px = ax + t * dx;
          const pz = az + t * dz;
          const signedSide = ((dx * (cell.localZ - az) - dz * (cell.localX - ax)) / Math.sqrt(len2)) * reservoirSide;
          const chainage = start + t * Math.sqrt(len2);
          if (
            signedSide >= -12 && signedSide <= corridorWidth &&
            Math.hypot(cell.localX - px, cell.localZ - pz) <= corridorWidth &&
            (chainage <= terminalLength || totalLength - chainage <= terminalLength)
          ) {
            terminalApproach[i] = 1;
            break;
          }
        }
      }
    }

    const seedAt = (iso: number, flooded: Uint8Array) => {
      flooded.fill(0);
      for (let i = 0; i < cells.length; i++) {
        const e = elevOf(i);
        if (e == null || e > iso) continue;
        const c = cells[i];
        if (c.inTank || terminalApproach[i] || sampleWaterWetness(this.wd, c.localX, c.localZ) > 0.12) flooded[i] = 1;
      }
      for (let iter = 0; iter < 8; iter++) {
        let grew = false;
        for (let r = 0; r < H; r++) {
          for (let c = 0; c < W; c++) {
            const i = r * W + c;
            if (flooded[i]) continue;
            const e = elevOf(i);
            if (e == null || e > iso) continue;
            const n =
              (r > 0 && flooded[i - W]) ||
              (r < H - 1 && flooded[i + W]) ||
              (c > 0 && flooded[i - 1]) ||
              (c < W - 1 && flooded[i + 1]);
            if (n) {
              flooded[i] = 1;
              grew = true;
            }
          }
        }
        if (!grew) break;
      }
    };

    const b = this.wd.bbox.local;
    const uvAt = (x: number, z: number) => {
      const u = Math.min(1, Math.max(0, (x - b.minX) / (b.width || 1)));
      const v = Math.min(1, Math.max(0, 1 - (z - b.minZ) / (b.depth || 1)));
      return [u, v] as const;
    };

    const floodBuf = new Uint8Array(W * H);
    const meshAt = (iso: number, write: boolean) => {
      seedAt(iso, floodBuf);
      const flooded = floodBuf;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      let areaM2 = 0;
      const push = (x: number, z: number) => {
        const [u, v] = uvAt(x, z);
        positions.push(x, topY, z);
        uvs.push(u, v);
        return (positions.length / 3) - 1;
      };
      const triArea = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
        0.5 * ((bx - ax) * (cz - az) - (cx - ax) * (bz - az));

      type Pt = { x: number; z: number; e: number | null; wet: boolean };
      for (let r = 0; r < H - 1; r++) {
        for (let c = 0; c < W - 1; c++) {
          const i00 = r * W + c;
          const i10 = i00 + 1;
          const i01 = i00 + W;
          const i11 = i01 + 1;
          if (!(flooded[i00] || flooded[i10] || flooded[i01] || flooded[i11])) continue;
          const q = [cells[i00], cells[i10], cells[i11], cells[i01]];
          if (!q[0]?.isValid || !q[1]?.isValid || !q[2]?.isValid || !q[3]?.isValid) continue;
          const qx = (q[0].localX + q[1].localX + q[2].localX + q[3].localX) / 4;
          const qz = (q[0].localZ + q[1].localZ + q[2].localZ + q[3].localZ) / 4;
          if (!this.onReservoirSide(qx, qz, data)) continue;

          const ids = [i00, i10, i11, i01];
          const corners: Pt[] = ids.map((id, k) => {
            const e = elevOf(id);
            return {
              x: q[k].localX,
              z: q[k].localZ,
              e,
              wet: !!flooded[id] && e != null && e <= iso
            };
          });
          if (!corners.some((p) => p.wet)) continue;

          const poly: { x: number; z: number }[] = [];
          for (let k = 0; k < 4; k++) {
            const a = corners[k];
            const d = corners[(k + 1) % 4];
            if (a.wet) poly.push({ x: a.x, z: a.z });
            if (a.wet !== d.wet) {
              let t = 0.5;
              if (a.e != null && d.e != null && Math.abs(d.e - a.e) > 1e-4) {
                t = Math.min(1, Math.max(0, (iso - a.e) / (d.e - a.e)));
              }
              poly.push({ x: a.x + (d.x - a.x) * t, z: a.z + (d.z - a.z) * t });
            }
          }
          if (poly.length < 3) continue;
          for (let k = 1; k < poly.length - 1; k++) {
            const a = poly[0];
            const d = poly[k];
            const e = poly[k + 1];
            const signed = triArea(a.x, a.z, d.x, d.z, e.x, e.z);
            areaM2 += Math.abs(signed);
            if (!write) continue;
            const ia = push(a.x, a.z);
            const ib = signed >= 0 ? push(d.x, d.z) : push(e.x, e.z);
            const ic = signed >= 0 ? push(e.x, e.z) : push(d.x, d.z);
            indices.push(ia, ib, ic);
          }
        }
      }
      return { positions, uvs, indices, areaHa: areaM2 / 10_000 };
    };

    const target = this.options.targetAreaHa;
    let iso = wl;
    if (target != null && target > 0) {
      const aWl = meshAt(wl, false).areaHa;
      if (aWl > 0 && Math.abs(aWl - target) / target > 0.06) {
        let lo = wl - 4;
        let hi = wl + 2;
        for (let i = 0; i < 10; i++) {
          iso = (lo + hi) / 2;
          const a = meshAt(iso, false).areaHa;
          if (a > target) hi = iso;
          else lo = iso;
        }
        iso = (lo + hi) / 2;
      }
    }

    const built = meshAt(iso, true);
    this.surface.geometry.dispose();
    if (built.positions.length === 0) {
      this.rebuildWetSurface(topY);
      return;
    }
    const smoothed = this.weldAndSmoothShore(built.positions, built.uvs, built.indices, topY);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(smoothed.positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(smoothed.uvs, 2));
    geo.setIndex(smoothed.indices);
    geo.computeVertexNormals();
    this.surface.geometry = geo;
    this.surface.position.y = 0;
  }

  /** Weld duplicate shoreline verts and Laplacian-smooth the rim so banks read as a lake, not a grid. */
  private weldAndSmoothShore(
    positions: number[],
    uvs: number[],
    indices: number[],
    topY: number
  ) {
    const keyOf = (i: number) =>
      `${Math.round(positions[i * 3] * 25)},${Math.round(positions[i * 3 + 2] * 25)}`;
    const remap: number[] = new Array(positions.length / 3);
    const px: number[] = [];
    const pz: number[] = [];
    const pu: number[] = [];
    const pv: number[] = [];
    const seen = new Map<string, number>();
    for (let i = 0; i < positions.length / 3; i++) {
      const k = keyOf(i);
      let id = seen.get(k);
      if (id === undefined) {
        id = px.length;
        seen.set(k, id);
        px.push(positions[i * 3]);
        pz.push(positions[i * 3 + 2]);
        pu.push(uvs[i * 2]);
        pv.push(uvs[i * 2 + 1]);
      }
      remap[i] = id;
    }
    const idx: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const a = remap[indices[i]];
      const b = remap[indices[i + 1]];
      const c = remap[indices[i + 2]];
      if (a === b || b === c || a === c) continue;
      idx.push(a, b, c);
    }
    const n = px.length;
    const adj: number[][] = Array.from({ length: n }, () => []);
    const addE = (a: number, b: number) => {
      if (!adj[a].includes(b)) adj[a].push(b);
      if (!adj[b].includes(a)) adj[b].push(a);
    };
    for (let i = 0; i < idx.length; i += 3) {
      addE(idx[i], idx[i + 1]);
      addE(idx[i + 1], idx[i + 2]);
      addE(idx[i + 2], idx[i]);
    }
    for (let pass = 0; pass < 3; pass++) {
      const nx = px.slice();
      const nz = pz.slice();
      for (let i = 0; i < n; i++) {
        if (adj[i].length === 0 || adj[i].length >= 6) continue; // rim only
        let sx = 0;
        let sz = 0;
        for (const j of adj[i]) {
          sx += px[j];
          sz += pz[j];
        }
        nx[i] = px[i] * 0.35 + (sx / adj[i].length) * 0.65;
        nz[i] = pz[i] * 0.35 + (sz / adj[i].length) * 0.65;
      }
      for (let i = 0; i < n; i++) {
        px[i] = nx[i];
        pz[i] = nz[i];
      }
    }
    const outP = new Float32Array(n * 3);
    const outUv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      outP[i * 3] = px[i];
      outP[i * 3 + 1] = topY;
      outP[i * 3 + 2] = pz[i];
      outUv[i * 2] = pu[i];
      outUv[i * 2 + 1] = pv[i];
    }
    return { positions: outP, uvs: outUv, indices: idx };
  }

  /** Rebuild the extruded water walls for the current level, depth scale and exaggeration. */
  private rebuild() {
    const topY = this.sceneY(this.options.waterLevel);
    if (this.options.floodTerrain) this.rebuildDemFloodSurface(topY);
    else this.rebuildWetSurface(topY);

    if (this.body) {
      this.group.remove(this.body);
      this.body.geometry.dispose();
      this.body = null;
    }

    // DEM-flooded lid already meets the banks — satellite cell walls read as hanging bars.
    if (this.options.floodTerrain) return;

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
    this.options.waterLevel = level;
    this.rebuild();
  }

  public setTargetAreaHa(areaHa: number | null) {
    const next = areaHa != null && areaHa > 0 ? areaHa : null;
    if (this.options.targetAreaHa === next) return;
    this.options.targetAreaHa = next;
    this.rebuild();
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
    const next = {
      verticalExaggeration: opts.verticalExaggeration ?? this.options.verticalExaggeration,
      waterRefLevel: opts.waterRefLevel !== undefined ? opts.waterRefLevel : this.options.waterRefLevel,
      basinExaggeration: opts.basinExaggeration !== undefined ? opts.basinExaggeration : this.options.basinExaggeration
    };
    // Rebuilding the water is slow, so only when something really changed
    if (
      next.verticalExaggeration === this.options.verticalExaggeration &&
      next.waterRefLevel === this.options.waterRefLevel &&
      next.basinExaggeration === this.options.basinExaggeration
    ) return;
    Object.assign(this.options, next);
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

  /** Live-storage flood lid — Water copies this so both layers share one shoreline. */
  public getSurfaceGeometry(): THREE.BufferGeometry {
    return this.surface.geometry;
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
