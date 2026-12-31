import * as THREE from 'three';
import { buildDepthRaster, GridSampler, makeGridSampler, paintDepthRaster } from '../../utils/depthClasses';
import { ChapoliData, DtmSurfaceMode } from '../../types/reservoir';
import { DAM_DS_CLEAR_M, damCorridorHalfWidthM, elevationToSceneY, signedDistanceToDamAxis, verticalDatumOf } from '../../utils/coordinates';

export interface TerrainMeshOptions {
  verticalExaggeration: number;
  wireframe: boolean;
  hillshade: boolean;
  terrainVisible?: boolean;
  bedVisible?: boolean;
  dtmMode?: DtmSurfaceMode;
  /** Visual-only underwater depth stretch (1 = actual). Applied to bed mesh vertices only. */
  underwaterDepthScale?: number;
  /** Water surface (m MSL) the visual stretch is measured down from */
  underwaterRefLevel?: number;
  /**
   * Pimpalgaon excavated basin: underwater elevations use
   * waterY + (elev - waterRef) * basinExaggeration; land stays on landscape scale.
   */
  waterRefLevel?: number | null;
  /** Underwater-only vertical scale (e.g. 5). Land uses verticalExaggeration only. */
  basinExaggeration?: number | null;
  /** Gated section in the earthfill: downstream terrain is kept under it (the model stands on it) */
  damCrestGap?: { x: number; z: number; halfLength_m: number } | null;
}

/**
 * TerrainMesh: Manages the two distinct terrestrial surfaces:
 * 1. Natural Terrain: Surrounding landscape of hills, valleys, and forests outside the reservoir boundary.
 * 2. Reservoir Bed: Geological bed inside the reservoir boundary (surveyed 1m contours & calibrated thalweg).
 * 
 * Features:
 * - NO artificial vertical black walls or skirts along the boundary.
 * - Real elevations with adjustable vertical exaggeration.
 * - Distinct, independent layer controls for Natural Terrain (Layer A) and Reservoir Bed (Layer C).
 */
export class TerrainMesh {
  public group: THREE.Group;
  private data: ChapoliData;
  private options: TerrainMeshOptions;

  // Natural Terrain Mesh (Outside reservoir boundary)
  private terrainGeometry: THREE.BufferGeometry;
  private terrainMaterial: THREE.MeshStandardMaterial;
  private terrainMesh: THREE.Mesh;

  // Reservoir Bed Mesh (Inside reservoir boundary)
  private bedGeometry: THREE.BufferGeometry;
  /** Land beyond the mapped square, so the view has no empty sides. Scenery only, not survey data. */
  private apronMesh: THREE.Mesh | null = null;
  private bedMaterial: THREE.MeshStandardMaterial;
  private bedMesh: THREE.Mesh;

  // Base elevation buffers
  private basePositions: Float32Array;
  private bathyPositions: Float32Array;
  private bathyTerrainColors: Float32Array;
  private bathyBedColors: Float32Array;
  private rawPositions: Float32Array | null = null;
  private rawTerrainColors: Float32Array | null = null;
  private f30Positions: Float32Array | null = null;
  private f30TerrainColors: Float32Array | null = null;
  private currentMode: DtmSurfaceMode;
  private bedCarve: ((x: number, z: number, baseElev: number) => number) | null = null;
  private bedWetness: ((x: number, z: number) => number) | null = null;
  /**
   * Visual-only underwater depth stretch (1 = actual). Scene bed vertices use
   * `ref - scale * (ref - actualBed)` so the basin reads deeper without changing
   * engineering MSL values returned by sampleSurfaceElevation / inspection.
   */
  private underwaterDepthScale = 1;
  /** Water-surface reference (m MSL) the visual stretch is measured down from */
  private underwaterRefLevel: number | null = null;
  /** Water level (m MSL) the bed is coloured against in basin-depth view; null = normal colours */
  private depthColorLevel: number | null = null;
  private depthTexture: THREE.CanvasTexture | null = null;
  private gridSampler: GridSampler | null = null;

  constructor(data: ChapoliData, options: TerrainMeshOptions) {
    this.data = data;
    this.options = options;
    this.currentMode = options.dtmMode || 'bathymetric';
    this.underwaterDepthScale = Math.max(1, options.underwaterDepthScale ?? 1);
    this.underwaterRefLevel = options.underwaterRefLevel ?? options.waterRefLevel ?? data.baseline_specs.frl_m;
    this.group = new THREE.Group();
    this.group.name = 'TerrainAndBasinGroup';

    const { vertices } = this.data.mesh_data;
    const numVerts = vertices.length / 3;
    this.bathyPositions = new Float32Array(vertices);

    // 1. Generate specialized color buffers:
    // - Terrain Colors: Lush Western Ghats vegetation, forests, and valley greens
    // - Bed Colors: Authentic geological lakebed alluvial silt, sediment, and bedrock
    this.bathyTerrainColors = new Float32Array(vertices.length);
    this.bathyBedColors = new Float32Array(vertices.length);

    // Per-cell land cover colours (e.g. from OpenStreetMap) replace the elevation ramp when present
    const landcover = this.data.landcover_colors && this.data.landcover_colors.length === vertices.length
      ? this.data.landcover_colors
      : null;

    for (let i = 0; i < numVerts; i++) {
      const cell = this.data.cells[i];
      const elev = cell?.elevation ?? vertices[i * 3 + 1];

      // Terrain color: land cover when supplied, otherwise the Western Ghats ecological ramp
      const tColor: [number, number, number] = landcover
        ? [landcover[i * 3], landcover[i * 3 + 1], landcover[i * 3 + 2]]
        : this.getVegetationColor(elev);
      this.bathyTerrainColors[i * 3] = tColor[0];
      this.bathyTerrainColors[i * 3 + 1] = tColor[1];
      this.bathyTerrainColors[i * 3 + 2] = tColor[2];

      // Bed color: Geological lakebed alluvial sand, silt & bedrock strata
      const bColor = this.getGeologicalBedColor(elev);
      this.bathyBedColors[i * 3] = bColor[0];
      this.bathyBedColors[i * 3 + 1] = bColor[1];
      this.bathyBedColors[i * 3 + 2] = bColor[2];
    }

    // Soften discrete landcover cell borders so hills do not read as a triangulation overlay
    if (landcover) {
      const w = this.data.dem.width;
      const h = this.data.dem.height;
      const smoothed = new Float32Array(this.bathyTerrainColors.length);
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) {
          const i = r * w + c;
          let rSum = 0, gSum = 0, bSum = 0, n = 0;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const rr = r + dr, cc = c + dc;
              if (rr < 0 || cc < 0 || rr >= h || cc >= w) continue;
              const j = (rr * w + cc) * 3;
              rSum += this.bathyTerrainColors[j];
              gSum += this.bathyTerrainColors[j + 1];
              bSum += this.bathyTerrainColors[j + 2];
              n++;
            }
          }
          const o = i * 3;
          // Keep most of the cell colour; blend neighbors enough to hide hard polygon edges
          smoothed[o] = this.bathyTerrainColors[o] * 0.55 + (rSum / n) * 0.45;
          smoothed[o + 1] = this.bathyTerrainColors[o + 1] * 0.55 + (gSum / n) * 0.45;
          smoothed[o + 2] = this.bathyTerrainColors[o + 2] * 0.55 + (bSum / n) * 0.45;
        }
      }
      this.bathyTerrainColors.set(smoothed);
    }

    if (this.data.raw_mesh_data) {
      this.rawPositions = new Float32Array(this.data.raw_mesh_data.vertices);
      this.rawTerrainColors = new Float32Array(this.data.raw_mesh_data.colors);
    }

    if (this.data.f30_mesh_data) {
      this.f30Positions = new Float32Array(this.data.f30_mesh_data.vertices);
      this.f30TerrainColors = new Float32Array(this.data.f30_mesh_data.colors);
    }

    let activeBase = this.bathyPositions;
    if (this.currentMode === 'raw_fabdem' && this.rawPositions) {
      activeBase = this.rawPositions;
    } else if (this.currentMode === 'f30_dtm' && this.f30Positions) {
      activeBase = this.f30Positions;
    }
    this.basePositions = activeBase;

    // ONE elevation→sceneY transform for every vertex (water-ref 5× on Pimpalgaon).
    // Land and bed share the same function so shoreline edges never spike apart.
    const scaledVertices = new Float32Array(activeBase.length);
    for (let i = 0; i < activeBase.length; i += 3) {
      scaledVertices[i] = activeBase[i];
      scaledVertices[i + 1] = this.toSceneY(activeBase[i + 1], undefined, activeBase[i], activeBase[i + 2]);
      scaledVertices[i + 2] = activeBase[i + 2];
    }
    const scaledBedVertices = new Float32Array(activeBase.length);
    for (let i = 0, vi = 0; i < activeBase.length; i += 3, vi++) {
      scaledBedVertices[i] = activeBase[i];
      scaledBedVertices[i + 1] = this.toSceneY(this.visualBedElevation(vi), undefined, activeBase[i], activeBase[i + 2]);
      scaledBedVertices[i + 2] = activeBase[i + 2];
    }

    // 2. Continuous grid: pure land → terrain mesh; any in-tank corner → bed mesh.
    // Shared shoreline edge verts use the same toSceneY(elev) so meshes seal.
    const w = this.data.dem.width;
    const h = this.data.dem.height;
    const terrainIndices: number[] = [];
    const bedIndices: number[] = [];
    const cl = this.embankedCentreline();
    const gap = this.options.damCrestGap ?? null;
    let gapTx = 0;
    let gapTz = 0;
    if (gap && cl && cl.length >= 2) {
      let bi = 0;
      let bd = Infinity;
      for (let k = 0; k < cl.length; k++) {
        const d = Math.hypot(cl[k][0] - gap.x, cl[k][1] - gap.z);
        if (d < bd) { bd = d; bi = k; }
      }
      const a = cl[Math.max(0, bi - 1)];
      const b = cl[Math.min(cl.length - 1, bi + 1)];
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      gapTx = (b[0] - a[0]) / n;
      gapTz = (b[1] - a[1]) / n;
    }
    const damHalf = this.data.dam_geometry ? damCorridorHalfWidthM(this.data.dam_geometry) : 0;
    const onDam = new Uint8Array(activeBase.length / 3);
    if (cl && cl.length >= 2 && damHalf > 0) {
      // Upstream: clear the whole corridor (the face runs down to the stretched basin bed).
      // Downstream: clear only under the upper face; further out the ground stays and the face meets it,
      // and the dam's toe apron fills the jagged edge of the cleared cells.
      const dsInner = Math.min(damHalf, DAM_DS_CLEAR_M);
      const cellM = Math.abs(this.data.dem.dx ?? 30);
      const endA = [cl[1][0] - cl[0][0], cl[1][1] - cl[0][1]];
      const endB = [cl[cl.length - 1][0] - cl[cl.length - 2][0], cl[cl.length - 1][1] - cl[cl.length - 2][1]];
      for (let i = 0; i < onDam.length; i++) {
        const vx = activeBase[i * 3];
        const vz = activeBase[i * 3 + 2];
        const sd = signedDistanceToDamAxis(vx, vz, cl);
        // Under the gated section the model stands on the ground/bed itself: keep the terrain on both sides.
        // One extra cell (cells are dropped whole when any corner is cut) so no gap opens at the joints.
        if (gap && Math.abs((vx - gap.x) * gapTx + (vz - gap.z) * gapTz) < gap.halfLength_m + cellM + 6) continue;
        // Past either end of the embankment there is no dam to fill a cut
        if ((vx - cl[0][0]) * endA[0] + (vz - cl[0][1]) * endA[1] < 0) continue;
        if ((vx - cl[cl.length - 1][0]) * endB[0] + (vz - cl[cl.length - 1][1]) * endB[1] > 0) continue;
        if (sd >= 0 ? sd < damHalf : -sd < dsInner) onDam[i] = 1;
      }
    }
    const damCovered = (i: number) => onDam[i] === 1;

    for (let r = 0; r < h - 1; r++) {
      for (let c = 0; c < w - 1; c++) {
        const i00 = r * w + c;
        const i10 = r * w + (c + 1);
        const i01 = (r + 1) * w + c;
        const i11 = (r + 1) * w + (c + 1);

        const c00 = this.data.cells[i00];
        const c10 = this.data.cells[i10];
        const c01 = this.data.cells[i01];
        const c11 = this.data.cells[i11];

        if (c00 && c10 && c01 && c11 && c00.isValid && c10.isValid && c01.isValid && c11.isValid) {
          if (damCovered(i00) || damCovered(i10) || damCovered(i01) || damCovered(i11)) continue;
          const tankCount =
            (c00.inTank ? 1 : 0) + (c10.inTank ? 1 : 0) + (c01.inTank ? 1 : 0) + (c11.inTank ? 1 : 0);
          if (tankCount === 0) {
            terrainIndices.push(i00, i01, i10);
            terrainIndices.push(i10, i01, i11);
          } else {
            bedIndices.push(i00, i01, i10);
            bedIndices.push(i10, i01, i11);
          }
        }
      }
    }

    // 3. Build Natural Terrain Geometry & Mesh
    this.terrainGeometry = new THREE.BufferGeometry();
    this.terrainGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(scaledVertices), 3));
    this.terrainGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.bathyTerrainColors), 3));
    this.terrainGeometry.setIndex(terrainIndices);
    this.terrainGeometry.computeVertexNormals();

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: this.options.hillshade ? 0.82 : 0.96,
      metalness: 0.02,
      wireframe: false,
      flatShading: false,
      side: THREE.DoubleSide,
      // Avoid black crack silhouettes from back-face seams at the shoreline
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1
    });

    this.terrainMesh = new THREE.Mesh(this.terrainGeometry, this.terrainMaterial);
    this.terrainMesh.name = 'NaturalTerrainMesh';
    this.terrainMesh.castShadow = true;
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.userData = { isTerrain: true, surface: 'terrain' };
    this.terrainMesh.visible = this.options.terrainVisible !== false;
    this.group.add(this.terrainMesh);

    // 4. Build Reservoir Bed Geometry & Mesh (visually stretched underwater DTM)
    this.bedGeometry = new THREE.BufferGeometry();
    this.bedGeometry.setAttribute('position', new THREE.BufferAttribute(scaledBedVertices, 3));
    this.bedGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.bathyBedColors), 3));
    this.bedGeometry.setIndex(bedIndices);
    this.bedGeometry.computeVertexNormals();
    // UVs over the grid extent (north at v = 1) for the depth-chart texture
    {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < activeBase.length; i += 3) {
        minX = Math.min(minX, activeBase[i]); maxX = Math.max(maxX, activeBase[i]);
        minZ = Math.min(minZ, activeBase[i + 2]); maxZ = Math.max(maxZ, activeBase[i + 2]);
      }
      const uv = new Float32Array((activeBase.length / 3) * 2);
      for (let i = 0, k = 0; i < activeBase.length; i += 3, k += 2) {
        uv[k] = (activeBase[i] - minX) / (maxX - minX || 1);
        uv[k + 1] = 1 - (activeBase[i + 2] - minZ) / (maxZ - minZ || 1);
      }
      this.bedGeometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }

    this.bedMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.04,
      wireframe: false,
      flatShading: false,
      side: THREE.FrontSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });

    this.bedMesh = new THREE.Mesh(this.bedGeometry, this.bedMaterial);
    this.bedMesh.name = 'ReservoirBedMesh';
    this.bedMesh.castShadow = true;
    this.bedMesh.receiveShadow = true;
    this.bedMesh.userData = { isTerrain: true, surface: 'bed' };
    this.bedMesh.visible = this.options.bedVisible !== false;
    this.group.add(this.bedMesh);

    this.refreshApron();

    // No decorative shoreline LineLoop — keep tank boundary in GIS data only.
    // (Chapoli historically drew AuthoritativeShoreline; that stroke reads as an artificial outline.)
  }

  /**
   * Dam axis trimmed to where the embankment stands at least 3 m above its foundation profile —
   * the same stations DamEmbankment builds — so no terrain is cut where there is no dam to fill it.
   */
  private embankedCentreline(): [number, number][] | undefined {
    const g = this.data.dam_geometry;
    const cl = g?.centreline_local;
    if (!g || !cl || cl.length < 2) return cl;
    const prof = g.foundationProfile;
    if (!prof?.length) return cl;
    let chain = 0;
    const h: number[] = [];
    for (let i = 0; i < cl.length; i++) {
      if (i > 0) chain += Math.hypot(cl[i][0] - cl[i - 1][0], cl[i][1] - cl[i - 1][1]);
      let best = prof[0][1];
      let bd = Infinity;
      for (const [c, e] of prof) {
        const d = Math.abs(c - chain);
        if (d < bd) { bd = d; best = e; }
      }
      h.push(g.topOfDam_m - best);
    }
    let first = 0;
    while (first < cl.length - 2 && h[first] < 3) first++;
    let last = cl.length - 1;
    while (last > first + 1 && h[last] < 3) last--;
    return cl.slice(first, last + 1);
  }

  /** Hills + bed share one transform (landscape above water, basin stretch below). */
  private toSceneY(elevation: number, exaggeration = this.options.verticalExaggeration, x?: number, z?: number): number {
    return elevationToSceneY(
      elevation,
      exaggeration,
      verticalDatumOf(this.data.dem),
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      x,
      z
    );
  }

  private shoreHeight(exaggeration = this.options.verticalExaggeration): number {
    return this.toSceneY(this.data.baseline_specs.frl_m, exaggeration) + 0.15;
  }

  public setWaterRefLevel(waterRef: number | null) {
    if (this.options.waterRefLevel === waterRef) return;
    this.options.waterRefLevel = waterRef;
    this.underwaterRefLevel = waterRef ?? this.underwaterRefLevel;
    this.updateExaggeration(this.options.verticalExaggeration);
  }

  public setBasinExaggeration(scale: number | null) {
    const next = scale != null && scale > 1 ? scale : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.updateExaggeration(this.options.verticalExaggeration);
  }

  private getVegetationColor(val: number): [number, number, number] {
    if (this.data.dem.minElevation > 400) {
      const span = Math.max(1, this.data.dem.maxElevation - this.data.dem.minElevation);
      const t = Math.max(0, Math.min(1, (val - this.data.dem.minElevation) / span));
      if (t < 0.35) {
        const u = t / 0.35;
        return [0.22 - 0.04 * u, 0.48 - 0.02 * u, 0.20 - 0.02 * u];
      }
      if (t < 0.72) {
        const u = (t - 0.35) / 0.37;
        return [0.18 - 0.04 * u, 0.46 - 0.08 * u, 0.18 - 0.02 * u];
      }
      const u = (t - 0.72) / 0.28;
      return [0.16 + 0.18 * u, 0.38 - 0.02 * u, 0.16 + 0.08 * u];
    }
    if (val <= 35.0) {
      // Downstream lush river valley, riparian grass, palm groves
      const t = Math.max(0.0, Math.min(1.0, (val - 15.0) / 20.0));
      return [0.20 + 0.04 * t, 0.44 + 0.04 * t, 0.18 + 0.04 * t];
    } else if (val <= 60.0) {
      // Moist deciduous forest canopy & hillsides
      const t = (val - 35.0) / 25.0;
      return [0.16 + 0.04 * (1 - t), 0.46 + 0.04 * (1 - t), 0.16 + 0.02 * (1 - t)];
    } else if (val <= 95.0) {
      // Dense evergreen mountain canopy
      const t = (val - 60.0) / 35.0;
      return [0.12 + 0.06 * t, 0.40 - 0.04 * t, 0.14 + 0.03 * t];
    } else {
      // High rocky ridges and summits
      const t = Math.min(1.0, (val - 95.0) / 45.0);
      return [0.22 + 0.12 * t, 0.34 + 0.06 * t, 0.20 + 0.08 * t];
    }
  }

  private getGeologicalBedColor(val: number): [number, number, number] {
    if (this.data.dem.minElevation > 400) {
      const depth = this.data.baseline_specs.frl_m - val;
      if (depth >= 3) {
        // Deep basins (e.g. dammed valleys): silt grey darkening toward the old river bed
        const t = Math.min(1, (depth - 3) / 17);
        return [0.30 - 0.10 * t, 0.29 - 0.08 * t, 0.27 - 0.04 * t];
      }
      if (depth >= 1.2) {
        const t = (depth - 1.2) / 1.8;
        return [0.40 - 0.10 * t, 0.36 - 0.08 * t, 0.30 - 0.02 * t];
      }
      if (depth > 0) {
        const t = depth / 1.2;
        return [0.48 - 0.08 * t, 0.42 - 0.06 * t, 0.32 - 0.02 * t];
      }
      return [0.30, 0.46, 0.22];
    }
    if (val <= 22.0) {
      // Deepest thalweg bedrock & gorge channel slate silt
      const t = Math.max(0.0, Math.min(1.0, (val - 15.5) / 6.5));
      return [0.22 + 0.06 * t, 0.24 + 0.06 * t, 0.26 + 0.04 * t];
    } else if (val <= 32.0) {
      // Natural alluvial gravel & sediment lakebed
      const t = (val - 22.0) / 10.0;
      return [0.36 + 0.08 * t, 0.34 + 0.06 * t, 0.28 + 0.06 * t];
    } else if (val <= 38.25) {
      // Upper littoral sand shelf & sediment terrace
      const t = (val - 32.0) / (38.25 - 32.0);
      return [0.44 + 0.06 * t, 0.40 + 0.06 * t, 0.32 + 0.04 * t];
    } else {
      // Shoreline strandline
      return [0.38, 0.44, 0.28];
    }
  }

  /** Intentionally unused: tank.coords_local stays in data; never draw a decorative shoreline stroke. */
  private addBoundaryOutline() {
    return;
  }

  /**
   * Rings of land running outward from the DEM's edge. The first ring shares the edge's height and
   * colour; further out it settles to the average, with gentle relief, and fades into the haze.
   */
  private refreshApron() {
    const w = this.data.dem.width;
    const h = this.data.dem.height;
    const pos = this.terrainGeometry.attributes.position;
    const col = this.terrainGeometry.attributes.color;

    // Boundary vertices in order round the grid, each with its outward direction
    const edge: { i: number; dx: number; dz: number }[] = [];
    const add = (c: number, r: number) => {
      const i = r * w + c;
      const east = Math.sign(pos.getX(r * w + w - 1) - pos.getX(r * w));
      const south = Math.sign(pos.getZ((h - 1) * w + c) - pos.getZ(c));
      edge.push({ i, dx: c === 0 ? -east : c === w - 1 ? east : 0, dz: r === 0 ? -south : r === h - 1 ? south : 0 });
    };
    for (let c = 0; c < w - 1; c++) add(c, 0);
    for (let r = 0; r < h - 1; r++) add(w - 1, r);
    for (let c = w - 1; c > 0; c--) add(c, h - 1);
    for (let r = h - 1; r > 0; r--) add(0, r);

    const n = edge.length;
    let meanY = 0;
    const mean = [0, 0, 0];
    // Running total of edge heights, for averaging over a stretch of the boundary
    const sumY = new Float64Array(n * 3 + 1);
    for (let e = 0; e < n * 3; e++) sumY[e + 1] = sumY[e] + pos.getY(edge[e % n].i);
    for (const { i } of edge) {
      meanY += pos.getY(i) / n;
      mean[0] += col.getX(i) / n;
      mean[1] += col.getY(i) / n;
      mean[2] += col.getZ(i) / n;
    }

    const span = Math.max(
      Math.abs(pos.getX(w - 1) - pos.getX(0)),
      Math.abs(pos.getZ((h - 1) * w) - pos.getZ(0))
    );
    // Smooth patches that depend only on map position, so nothing streaks outward from the edge
    const hash = (x: number, z: number) => {
      const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const noise = (x: number, z: number) => {
      const xi = Math.floor(x), zi = Math.floor(z);
      const fx = x - xi, fz = z - zi;
      const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
      const top = hash(xi, zi) * (1 - u) + hash(xi + 1, zi) * u;
      const bottom = hash(xi, zi + 1) * (1 - u) + hash(xi + 1, zi + 1) * u;
      return (top * (1 - v) + bottom * v) * 2 - 1;
    };
    const smooth = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c); };

    // Close together near the map, wider towards the horizon
    const rings = [0];
    for (let d = 0.006; d < 4; d = d * 1.09 + 0.004) rings.push(d);
    rings.push(4);
    const verts = new Float32Array(rings.length * n * 3);
    const colors = new Float32Array(rings.length * n * 3);
    rings.forEach((ring, k) => {
      const out = ring * span;
      const window = Math.min(Math.floor(n / 2) - 1, Math.round(ring * n * 0.8));
      const blend = smooth(ring / 0.07);
      const settle = smooth(ring / 0.5);
      const relief = smooth(ring / 0.12) * (1 - smooth((ring - 1.2) / 1.6));
      edge.forEach(({ i, dx, dz }, e) => {
        const x = pos.getX(i) + dx * out;
        const z = pos.getZ(i) + dz * out;
        const nearby = (sumY[n + e + window + 1] - sumY[n + e - window]) / (window * 2 + 1);
        const broad = noise(x / 900, z / 900);
        const fine = noise(x / 260 + 31, z / 260 + 17);
        const o = (k * n + e) * 3;
        verts[o] = x;
        verts[o + 1] = nearby * (1 - settle) + meanY * settle + (broad * 0.75 + fine * 0.25) * relief * span * 0.012;
        verts[o + 2] = z;
        const tone = 1 + (broad * 0.1 + fine * 0.09) * blend;
        colors[o] = (col.getX(i) * (1 - blend) + mean[0] * blend) * tone;
        colors[o + 1] = (col.getY(i) * (1 - blend) + mean[1] * blend) * tone;
        colors[o + 2] = (col.getZ(i) * (1 - blend) + mean[2] * blend) * tone;
      });
    });

    const index: number[] = [];
    for (let k = 0; k < rings.length - 1; k++) {
      for (let e = 0; e < n; e++) {
        const a = k * n + e;
        const b = k * n + ((e + 1) % n);
        index.push(a, b, a + n, b, b + n, a + n);
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(index);
    geom.computeVertexNormals();

    if (this.apronMesh) {
      this.apronMesh.geometry.dispose();
      this.apronMesh.geometry = geom;
      return;
    }
    // Shares the terrain material, so hillshade and see-through modes apply to it too
    this.apronMesh = new THREE.Mesh(geom, this.terrainMaterial);
    this.apronMesh.name = 'SurroundingLandApron';
    this.group.add(this.apronMesh);
  }

  public updateExaggeration(exaggeration: number) {
    this.options.verticalExaggeration = exaggeration;

    const posAttrTerrain = this.terrainGeometry.attributes.position;
    const count = posAttrTerrain.count;
    for (let i = 0; i < count; i++) {
      posAttrTerrain.setY(i, this.toSceneY(this.basePositions[i * 3 + 1], exaggeration, this.basePositions[i * 3], this.basePositions[i * 3 + 2]));
    }
    posAttrTerrain.needsUpdate = true;
    this.terrainGeometry.computeVertexNormals();

    this.applyBedHeights();

    const shoreline = this.group.getObjectByName('AuthoritativeShoreline') as THREE.LineLoop;
    if (shoreline) {
      const shorelinePositions = shoreline.geometry.attributes.position;
      const countS = shorelinePositions.count;
      for (let i = 0; i < countS; i++) {
        shorelinePositions.setY(i, this.shoreHeight(exaggeration));
      }
      shorelinePositions.needsUpdate = true;
    }
  }

  /** Cutaway: fade surrounding land without revealing triangle-edge artefacts. */
  public setTerrainSeeThrough(on: boolean) {
    this.terrainMaterial.transparent = on;
    this.terrainMaterial.opacity = on ? 0.22 : 1;
    this.terrainMaterial.depthWrite = !on;
    this.terrainMaterial.wireframe = false;
    this.terrainMaterial.needsUpdate = true;
  }

  public setTerrainVisible(_visible: boolean) {
    this.options.terrainVisible = true;
    this.terrainMesh.visible = true;
  }

  /** Lowest scene Y of the DEM (after exaggeration). Camera must stay above this. */
  public minSceneY(): number {
    return this.toSceneY(this.data.dem.minElevation);
  }

  public sceneYAt(x: number, z: number): number | null {
    const e = this.sampleVisualSurfaceElevation(x, z);
    if (e == null) return null;
    return this.toSceneY(e, undefined, x, z);
  }

  public setBedVisible(visible: boolean) {
    this.options.bedVisible = visible;
    this.bedMesh.visible = visible;
  }

  /**
   * Lower the reservoir bed (bed mesh only) with `carve(x, z, baseElev) -> elev`, e.g. down
   * to the satellite water bottom. Applies whether or not the water layer is shown.
   * Pass null to restore the surveyed/reconstructed bed.
   */
  public setBedCarve(carve: ((x: number, z: number, baseElev: number) => number) | null) {
    this.bedCarve = carve;
    this.applyBedHeights();
    this.applyBedColors();
  }

  /**
   * Tint the bed as water while the water layer is on: deep blue where `wetness(x, z)` (0..1)
   * says there is permanent water, a light shallow-water shade over the rest of the lakebed.
   * Pass null for the plain geological lakebed colours.
   */
  public setBedWaterTint(wetness: ((x: number, z: number) => number) | null) {
    this.bedWetness = wetness;
    this.applyBedColors();
    // Slightly glossier while tinted so the water shade reads as wet
    this.bedMaterial.roughness = wetness ? 0.55 : 0.88;
    this.bedMaterial.needsUpdate = true;
  }

  /**
   * Actual surface elevation (m MSL) at a local point: bilinear over the DTM grid,
   * using the carved bed inside the reservoir. Unaffected by underwater visual depth scale.
   * Null outside the grid.
   */
  public sampleSurfaceElevation(x: number, z: number): number | null {
    return this.sampleElevation(x, z, false);
  }

  /**
   * Scene-display elevation (m MSL equivalent before global vertical exaggeration): actual bed
   * with underwater visual depth stretch applied inside the reservoir. Used to connect the dam
   * and drape layers to the stretched mesh without changing engineering readouts.
   */
  public sampleVisualSurfaceElevation(x: number, z: number): number | null {
    return this.sampleElevation(x, z, true);
  }

  /** Elevation at the nearest point of the terrain, for lines that run on beyond its edge */
  public sampleNearestElevation(x: number, z: number): number | null {
    const { width: w, height: h } = this.data.dem;
    const x0 = this.basePositions[0];
    const z0 = this.basePositions[2];
    const x1 = x0 + (this.basePositions[3] - x0) * (w - 1.001);
    const z1 = z0 + (this.basePositions[w * 3 + 2] - z0) * (h - 1.001);
    const within = (v: number, a: number, b: number) => Math.min(Math.max(a, b), Math.max(Math.min(a, b), v));
    return this.sampleElevation(within(x, x0, x1), within(z, z0, z1), false);
  }

  private sampleElevation(x: number, z: number, visual: boolean): number | null {
    const w = this.data.dem.width;
    const h = this.data.dem.height;
    const x0 = this.basePositions[0];
    const z0 = this.basePositions[2];
    const dx = this.basePositions[3] - x0;
    const dz = this.basePositions[w * 3 + 2] - z0;
    const cf = (x - x0) / dx;
    const rf = (z - z0) / dz;
    const c0 = Math.floor(cf);
    const r0 = Math.floor(rf);
    if (c0 < 0 || r0 < 0 || c0 >= w - 1 || r0 >= h - 1) return null;
    const elev = (r: number, c: number) => {
      const i = r * w + c;
      if (!this.data.cells[i]?.inTank) return this.basePositions[i * 3 + 1];
      return visual ? this.visualBedElevation(i) : this.bedElevation(i);
    };
    const fx = cf - c0;
    const fz = rf - r0;
    const top = elev(r0, c0) * (1 - fx) + elev(r0, c0 + 1) * fx;
    const bottom = elev(r0 + 1, c0) * (1 - fx) + elev(r0 + 1, c0 + 1) * fx;
    return top * (1 - fz) + bottom * fz;
  }

  /** Actual bed elevation (m MSL), including any satellite carve — never visual stretch. */
  private bedElevation(i: number): number {
    const baseY = this.basePositions[i * 3 + 1];
    return this.bedCarve
      ? this.bedCarve(this.basePositions[i * 3], this.basePositions[i * 3 + 2], baseY)
      : baseY;
  }

  /**
   * Visual bed elevation for Three.js vertices only. Surrounding (non-tank) terrain is untouched;
   * in-tank cells below the water reference are stretched downward by underwaterDepthScale.
   */
  private visualBedElevation(i: number): number {
    const actual = this.bedElevation(i);
    const scale = this.underwaterDepthScale;
    if (scale === 1 || !this.data.cells[i]?.inTank) return actual;
    const ref = this.underwaterRefLevel ?? this.data.baseline_specs.frl_m;
    if (actual >= ref) return actual;
    return ref - scale * (ref - actual);
  }

  /**
   * Visual-only underwater DTM stretch. Does not mutate JSON/engineering elevations.
   * @param scale 1 = actual, 2/3 = enhanced depth view
   * @param refLevel water surface (m MSL) the stretch is measured from
   */
  public setUnderwaterDepthScale(scale: number, refLevel?: number) {
    const next = Math.max(1, scale);
    const ref = refLevel ?? this.underwaterRefLevel ?? this.data.baseline_specs.frl_m;
    if (this.underwaterDepthScale === next && this.underwaterRefLevel === ref) return;
    this.underwaterDepthScale = next;
    this.underwaterRefLevel = ref;
    this.applyBedHeights();
  }

  /** Three.js bed-mesh Y (scene units) at vertex index — for validating visual stretch. */
  public getBedSceneY(vertexIndex: number): number {
    return this.bedGeometry.attributes.position.getY(vertexIndex);
  }

  private applyBedHeights() {
    const posAttrBed = this.bedGeometry.attributes.position;
    for (let i = 0; i < posAttrBed.count; i++) {
      posAttrBed.setXYZ(
        i,
        this.basePositions[i * 3],
        this.toSceneY(this.visualBedElevation(i), undefined, this.basePositions[i * 3], this.basePositions[i * 3 + 2]),
        this.basePositions[i * 3 + 2]
      );
    }
    posAttrBed.needsUpdate = true;
    this.bedGeometry.computeVertexNormals();
    this.bedGeometry.computeBoundingSphere();
    this.refreshApron();
  }

  /**
   * Basin-depth view: drape the bed with a depth chart (stepped depth classes with band edges),
   * computed per pixel from the bed grid against `waterLevel`. Pass null to restore the bed colours.
   */
  public setDepthColoring(waterLevel: number | null) {
    this.depthColorLevel = waterLevel;
    this.depthTexture?.dispose();
    this.depthTexture = null;
    if (waterLevel === null) {
      this.bedMaterial.map = null;
      this.bedMaterial.vertexColors = true;
      this.bedMaterial.needsUpdate = true;
      this.applyBedColors();
      return;
    }
    this.gridSampler ??= makeGridSampler(this.data);
    const g = this.gridSampler;
    const scale = 4; // ~7.5 m texels on a 30 m grid
    const raster = buildDepthRaster(
      g, waterLevel, { minX: g.minX, maxX: g.maxX, minZ: g.minZ, maxZ: g.maxZ },
      (this.data.dem.width - 1) * scale, (this.data.dem.height - 1) * scale
    );
    // Soft-blended classes, no inked band edges — avoids white shoreline strokes and polygon borders
    const tex = new THREE.CanvasTexture(paintDepthRaster(raster, { edges: false, softBlend: true }));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    this.depthTexture = tex;
    this.bedMaterial.map = tex;
    this.bedMaterial.vertexColors = false;
    this.bedMaterial.color.set(0xffffff);
    this.bedMaterial.needsUpdate = true;
  }

  /** Deepest depth the colour ramp spans at the current depth-colouring level. */
  public depthColorRangeM(): number {
    if (this.depthColorLevel === null) return 0;
    let minBed = Infinity;
    for (let i = 0; i < this.data.cells.length; i++) {
      if (this.data.cells[i]?.inTank) minBed = Math.min(minBed, this.bedElevation(i));
    }
    return Math.max(1, this.depthColorLevel - minBed);
  }

  private applyBedColors() {
    const colorAttr = this.bedGeometry.attributes.color as THREE.BufferAttribute;
    if (this.depthColorLevel !== null) return; // the depth-chart texture is shown instead
    const shallow = [0.22, 0.74, 0.97]; // #38bdf8 shallow water blue
    const deep = [0.05, 0.29, 0.43];    // #0c4a6e submerged basin blue
    for (let i = 0; i < colorAttr.count; i++) {
      // Carved basin takes the geological colour of its new (deeper) elevation
      const bed = this.bedCarve ? this.getGeologicalBedColor(this.bedElevation(i)) : [
        this.bathyBedColors[i * 3], this.bathyBedColors[i * 3 + 1], this.bathyBedColors[i * 3 + 2]
      ];
      const wet = this.bedWetness ? this.bedWetness(this.basePositions[i * 3], this.basePositions[i * 3 + 2]) : null;
      const rgb = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        if (wet === null) {
          rgb[k] = bed[k];
        } else {
          const ring = bed[k] + (shallow[k] - bed[k]) * 0.5;
          const submerged = bed[k] + (deep[k] - bed[k]) * 0.6;
          rgb[k] = ring + (submerged - ring) * wet;
        }
      }
      colorAttr.setXYZ(i, rgb[0], rgb[1], rgb[2]);
    }
    colorAttr.needsUpdate = true;
  }

  public setWireframe(enabled: boolean) {
    // Wireframe is a debug overlay — keep materials solid for production views.
    this.options.wireframe = enabled;
    this.terrainMaterial.wireframe = false;
    this.bedMaterial.wireframe = false;
    this.terrainMaterial.needsUpdate = true;
    this.bedMaterial.needsUpdate = true;
  }

  public setHillshade(enabled: boolean) {
    this.options.hillshade = enabled;
    this.terrainMaterial.roughness = enabled ? 0.82 : 0.96;
    this.terrainMaterial.metalness = 0.02;
    this.terrainMaterial.wireframe = false;
    this.terrainMaterial.needsUpdate = true;
  }

  public setDtmMode(mode: DtmSurfaceMode) {
    if (this.currentMode === mode) return;
    this.currentMode = mode;
    this.options.dtmMode = mode;

    let activeBase = this.bathyPositions;
    if (mode === 'raw_fabdem' && this.rawPositions) {
      activeBase = this.rawPositions;
    } else if (mode === 'f30_dtm' && this.f30Positions) {
      activeBase = this.f30Positions;
    }
    this.basePositions = activeBase;

    const posAttrTerrain = this.terrainGeometry.attributes.position;
    const count = posAttrTerrain.count;

    for (let i = 0; i < count; i++) {
      const y = this.toSceneY(activeBase[i * 3 + 1], undefined, activeBase[i * 3], activeBase[i * 3 + 2]);
      posAttrTerrain.setXYZ(i, activeBase[i * 3], y, activeBase[i * 3 + 2]);
    }

    posAttrTerrain.needsUpdate = true;
    this.terrainGeometry.computeVertexNormals();
    this.applyBedHeights();
    this.applyBedColors();
  }

  public setVisible(visible: boolean) {
    this.group.visible = visible;
  }

  public dispose() {
    this.apronMesh?.geometry.dispose();
    this.terrainGeometry.dispose();
    this.terrainMaterial.dispose();
    this.bedGeometry.dispose();
    this.bedMaterial.dispose();
    this.depthTexture?.dispose();
  }
}
