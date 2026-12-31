import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { elevationToSceneY, verticalDatumOf } from '../../utils/coordinates';
import { createRippleNormalMap, FLOW_SPEED, RIPPLE_REPEAT } from './PermanentWaterLayer';

// Same depth ramp as the satellite water: light blue (shallow) -> navy (deep)
const DEPTH_RAMP = ['#bae6fd', '#38bdf8', '#0369a1', '#0c2d5a'].map(h => new THREE.Color(h));
const DEPTH_RAMP_MAX_M = 20;
// Ripple UVs span ~1.1 km so the pattern scale matches the satellite water layer
const UV_SPAN = 1100;
const BASIN_VIEW_OPACITY = 0.12;
const TRANSPARENT_OPACITY = 0.32;

export type WaterViewMode = 'normal' | 'transparent' | 'basin' | 'hidden';

const depthColor = (depthM: number): THREE.Color => {
  // Start a little into the ramp so shallow edges read as water, not near-white
  const t = (0.22 + 0.78 * Math.max(0, Math.min(1, depthM / DEPTH_RAMP_MAX_M))) * (DEPTH_RAMP.length - 1);
  const i = Math.min(DEPTH_RAMP.length - 2, Math.floor(t));
  return DEPTH_RAMP[i].clone().lerp(DEPTH_RAMP[i + 1], t - i);
};

export interface WaterSurfaceOptions {
  waterLevel: number;
  verticalExaggeration: number;
  opacity: number;
  visible: boolean;
  /** Water plane (m MSL); with basinExaggeration unused for the flat surface itself */
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
}

export class WaterSurface {
  public group: THREE.Group;
  private data: ChapoliData;
  private options: WaterSurfaceOptions;
  private mesh: THREE.Mesh | null = null;
  private shorelineLine: THREE.LineSegments | null = null;
  private material: THREE.MeshStandardMaterial;
  private rippleMap: THREE.DataTexture;
  private viewMode: WaterViewMode = 'normal';

  constructor(data: ChapoliData, options: WaterSurfaceOptions) {
    this.data = data;
    this.options = options;
    this.group = new THREE.Group();
    this.group.name = 'WaterSurfaceGroup';

    // Depth-shaded water with drifting ripples, matching the satellite water layer
    this.rippleMap = createRippleNormalMap();
    this.material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: this.rippleMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughness: 0.22,
      metalness: 0.18,
      transparent: true,
      opacity: this.options.opacity ?? 0.90,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
      polygonOffsetUnits: -1.5,
      side: THREE.FrontSide
    });

    this.rebuildWaterMesh();
    this.group.visible = this.options.visible;
  }

  /**
   * Build continuous, solid 3D reservoir water body conforming to the basin
   * and clipped naturally by surrounding hills and dam structure.
   */
  public rebuildWaterMesh() {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (this.shorelineLine) {
      this.group.remove(this.shorelineLine);
      this.shorelineLine.geometry.dispose();
      this.shorelineLine = null;
    }

    const { width, height } = this.data.dem;
    const datum = verticalDatumOf(this.data.dem);
    const waterY = elevationToSceneY(
      this.options.waterLevel,
      this.options.verticalExaggeration,
      datum,
      this.options.waterRefLevel,
      this.options.basinExaggeration
    );

    const deepestBed = this.data.baseline_specs?.deepestBedLevel_m ?? 15.5;
    if (this.options.waterLevel < deepestBed) {
      return;
    }

    const vertices: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const vertMap = new Map<string, number>();
    let vCount = 0;

    const getVertIndex = (r: number, c: number): number => {
      const key = `${r},${c}`;
      if (vertMap.has(key)) return vertMap.get(key)!;
      const cell = this.data.cells[r * width + c];
      vertices.push(cell.localX, waterY, cell.localZ);
      const col = depthColor(this.options.waterLevel - (cell.elevation ?? this.options.waterLevel));
      colors.push(col.r, col.g, col.b);
      uvs.push(cell.localX / UV_SPAN + 0.5, cell.localZ / UV_SPAN + 0.5);
      vertMap.set(key, vCount);
      return vCount++;
    };

    const wl = this.options.waterLevel;

    // Submerge quads within the reservoir basin where terrain is below water level.
    // If at least 2 vertices of a triangle are inside or bordering the tank and below waterLevel,
    // we include the triangle. The rising solid terrain slopes naturally clip the water surface!
    for (let r = 0; r < height - 1; r++) {
      for (let c = 0; c < width - 1; c++) {
        const c00 = this.data.cells[r * width + c];
        const c10 = this.data.cells[r * width + (c + 1)];
        const c01 = this.data.cells[(r + 1) * width + c];
        const c11 = this.data.cells[(r + 1) * width + (c + 1)];

        if (
          c00.isValid && c10.isValid && c01.isValid && c11.isValid &&
          c00.elevation !== null && c10.elevation !== null && c01.elevation !== null && c11.elevation !== null
        ) {
          // Check tank basin proximity: at least one corner inside the reservoir boundary
          const tankProximity = c00.inTank || c10.inTank || c01.inTank || c11.inTank;
          if (!tankProximity) continue;

          const quadX = (c00.localX + c10.localX + c01.localX + c11.localX) / 4;
          const quadZ = (c00.localZ + c10.localZ + c01.localZ + c11.localZ) / 4;
          // Keep water on the reservoir side of the dam centreline (no embankment penetration).
          const dam = this.data.dam_geometry;
          if (dam) {
            const cl = dam.centreline_local;
            const margin = Math.max(5, (dam.crestWidth_m || 8) * 0.5 + 1.5);
            if (cl && cl.length >= 2) {
              // Signed distance to closest centreline segment; positive toward reservoir origin.
              let bestD = Infinity;
              let bestSide = 0;
              for (let i = 0; i < cl.length - 1; i++) {
                const [ax, az] = cl[i];
                const [bx, bz] = cl[i + 1];
                const dx = bx - ax;
                const dz = bz - az;
                const len2 = dx * dx + dz * dz || 1;
                let t = ((quadX - ax) * dx + (quadZ - az) * dz) / len2;
                t = Math.max(0, Math.min(1, t));
                const px = ax + t * dx;
                const pz = az + t * dz;
                const d = Math.hypot(quadX - px, quadZ - pz);
                if (d < bestD) {
                  bestD = d;
                  const segLen = Math.sqrt(len2) || 1;
                  bestSide = (dx * (quadZ - az) - dz * (quadX - ax)) / segLen;
                }
              }
              const [nx, nz] = cl[0];
              const [sx, sz] = cl[cl.length - 1];
              const ax = sx - nx;
              const az = sz - nz;
              const originSide = ax * (0 - nz) - az * (0 - nx);
              if (bestSide * Math.sign(originSide || 1) < -margin) continue;
            } else {
              const [nx, nz] = dam.northAbutmentLocal;
              const [sx, sz] = dam.southAbutmentLocal;
              const ax = sx - nx;
              const az = sz - nz;
              const len = Math.hypot(ax, az) || 1;
              const side = (ax * (quadZ - nz) - az * (quadX - nx)) / len;
              const originSide = ax * (0 - nz) - az * (0 - nx);
              if (side * Math.sign(originSide) < -margin) continue;
            }
          }

          // Triangle 1: (c00, c01, c10)
          const subCount1 = (c00.elevation <= wl ? 1 : 0) + (c01.elevation <= wl ? 1 : 0) + (c10.elevation <= wl ? 1 : 0);
          if (subCount1 >= 1) {
            const i00 = getVertIndex(r, c);
            const i01 = getVertIndex(r + 1, c);
            const i10 = getVertIndex(r, c + 1);
            indices.push(i00, i01, i10);
          }

          // Triangle 2: (c10, c01, c11)
          const subCount2 = (c10.elevation <= wl ? 1 : 0) + (c01.elevation <= wl ? 1 : 0) + (c11.elevation <= wl ? 1 : 0);
          if (subCount2 >= 1) {
            const i10 = getVertIndex(r, c + 1);
            const i01 = getVertIndex(r + 1, c);
            const i11 = getVertIndex(r + 1, c + 1);
            indices.push(i10, i01, i11);
          }
        }
      }
    }

    if (vertices.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.renderOrder = 2; // Renders cleanly above reservoir bed
    this.mesh.userData = { isWater: true, elevation: this.options.waterLevel };
    this.group.add(this.mesh);

    // No shoreline LineSegments — grid edge-detection produced zigzag cyan
    // artefacts across the water that are not survey/dam geometry.
  }

  public setWaterLevel(level: number) {
    this.options.waterLevel = level;
    this.rebuildWaterMesh();
  }

  public updateExaggeration(exaggeration: number) {
    if (this.options.verticalExaggeration === exaggeration) return;
    this.options.verticalExaggeration = exaggeration;
    this.rebuildWaterMesh();
  }

  public setWaterRefLevel(waterRef: number | null) {
    if (this.options.waterRefLevel === waterRef) return;
    this.options.waterRefLevel = waterRef;
    this.rebuildWaterMesh();
  }

  public setBasinExaggeration(scale: number | null) {
    const next = scale != null && scale > 1 ? scale : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.rebuildWaterMesh();
  }

  public setOpacity(opacity: number) {
    this.options.opacity = opacity;
    if (this.viewMode === 'normal') this.material.opacity = opacity;
  }

  /**
   * How the water is drawn: 'normal' (the chosen opacity), 'transparent' (see-through over the
   * bed), 'basin' (a faint film over the depth-coloured bed) or 'hidden'. The see-through modes
   * stop writing depth so the submerged bed is never hidden behind the surface.
   */
  public setViewMode(mode: WaterViewMode) {
    this.viewMode = mode;
    const see = mode === 'transparent' || mode === 'basin';
    this.material.opacity = mode === 'transparent' ? TRANSPARENT_OPACITY : mode === 'basin' ? BASIN_VIEW_OPACITY : this.options.opacity;
    this.material.depthWrite = !see;
    this.material.needsUpdate = true;
    this.group.visible = this.options.visible && mode !== 'hidden';
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible && this.viewMode !== 'hidden';
  }

  public animate(clock: THREE.Clock) {
    if (!this.mesh) return;
    const time = clock.getElapsedTime();
    // Ripples drift toward the dam, same motion as the satellite water layer
    this.rippleMap.offset.set(time * FLOW_SPEED * RIPPLE_REPEAT * 0.1, Math.sin(time * 0.25) * 0.02);
  }

  public dispose() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
    }
    if (this.shorelineLine) {
      this.shorelineLine.geometry.dispose();
    }
    this.material.dispose();
    this.rippleMap.dispose();
  }
}
