import * as THREE from 'three';
import { ChapoliData, DtmSurfaceMode } from '../../types/reservoir';

export interface TerrainMeshOptions {
  verticalExaggeration: number;
  wireframe: boolean;
  hillshade: boolean;
  terrainVisible?: boolean;
  bedVisible?: boolean;
  dtmMode?: DtmSurfaceMode;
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

  constructor(data: ChapoliData, options: TerrainMeshOptions) {
    this.data = data;
    this.options = options;
    this.currentMode = options.dtmMode || 'bathymetric';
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

    // Apply initial vertical exaggeration to Y coordinates
    const scaledVertices = new Float32Array(activeBase.length);
    for (let i = 0; i < activeBase.length; i += 3) {
      scaledVertices[i] = activeBase[i]; // X
      scaledVertices[i + 1] = this.toSceneY(activeBase[i + 1]); // Y
      scaledVertices[i + 2] = activeBase[i + 2]; // Z
    }

    // 2. Separate triangles into Natural Terrain (outside) and Reservoir Bed (inside)
    const w = this.data.dem.width;
    const h = this.data.dem.height;
    const terrainIndices: number[] = [];
    const bedIndices: number[] = [];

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
          // A quad is inside the reservoir bed if all 4 corners are inside the tank
          const isBedQuad = c00.inTank && c10.inTank && c01.inTank && c11.inTank;

          if (isBedQuad) {
            // Belongs to the Reservoir Bed surface
            bedIndices.push(i00, i01, i10);
            bedIndices.push(i10, i01, i11);
          } else {
            // Belongs to the Natural Surrounding Terrain & hillsides
            terrainIndices.push(i00, i01, i10);
            terrainIndices.push(i10, i01, i11);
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
      roughness: this.options.hillshade ? 0.74 : 0.95,
      metalness: 0.06,
      wireframe: this.options.wireframe,
      flatShading: false,
      side: THREE.DoubleSide
    });

    this.terrainMesh = new THREE.Mesh(this.terrainGeometry, this.terrainMaterial);
    this.terrainMesh.name = 'NaturalTerrainMesh';
    this.terrainMesh.castShadow = true;
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.userData = { isTerrain: true, surface: 'terrain' };
    this.terrainMesh.visible = this.options.terrainVisible !== false;
    this.group.add(this.terrainMesh);

    // 4. Build Reservoir Bed Geometry & Mesh
    this.bedGeometry = new THREE.BufferGeometry();
    this.bedGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(scaledVertices), 3));
    this.bedGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.bathyBedColors), 3));
    this.bedGeometry.setIndex(bedIndices);
    this.bedGeometry.computeVertexNormals();

    this.bedMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.10,
      wireframe: this.options.wireframe,
      flatShading: false,
      side: THREE.DoubleSide
    });

    this.bedMesh = new THREE.Mesh(this.bedGeometry, this.bedMaterial);
    this.bedMesh.name = 'ReservoirBedMesh';
    this.bedMesh.castShadow = true;
    this.bedMesh.receiveShadow = true;
    this.bedMesh.userData = { isTerrain: true, surface: 'bed' };
    this.bedMesh.visible = this.options.bedVisible !== false;
    this.group.add(this.bedMesh);

    // 5. Authoritative Reservoir Shoreline (853 vertices from Chapoli M.I. Tank .kml)
    this.addBoundaryOutline();
  }

  /** Elevation in metres MSL to a scene height. Datum 0 keeps Chapoli identical. */
  private toSceneY(elevation: number, exaggeration = this.options.verticalExaggeration): number {
    return (elevation - (this.data.dem.verticalDatum_m ?? 0)) * exaggeration;
  }

  private shoreHeight(exaggeration = this.options.verticalExaggeration): number {
    return this.toSceneY(this.data.baseline_specs.frl_m, exaggeration) + 0.15;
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

  private addBoundaryOutline() {
    const coords = this.data.tank.coords_local;
    const pts: THREE.Vector3[] = [];
    for (const [x, z] of coords) {
      pts.push(new THREE.Vector3(x, this.shoreHeight(), z));
    }
    const boundaryGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const boundaryMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8, // Cyan shoreline glow
      linewidth: 2,
      transparent: true,
      opacity: 0.9
    });
    const line = new THREE.LineLoop(boundaryGeo, boundaryMat);
    line.name = 'AuthoritativeShoreline';
    this.group.add(line);
  }

  public updateExaggeration(exaggeration: number) {
    this.options.verticalExaggeration = exaggeration;

    // Update Natural Terrain vertex positions
    const posAttrTerrain = this.terrainGeometry.attributes.position;
    const count = posAttrTerrain.count;
    for (let i = 0; i < count; i++) {
      const baseY = this.basePositions[i * 3 + 1];
      posAttrTerrain.setY(i, this.toSceneY(baseY, exaggeration));
    }
    posAttrTerrain.needsUpdate = true;
    this.terrainGeometry.computeVertexNormals();

    // Update Reservoir Bed vertex positions (including any basin carve)
    this.applyBedHeights();

    // Update shoreline line height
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

  public setTerrainVisible(visible: boolean) {
    this.options.terrainVisible = visible;
    this.terrainMesh.visible = visible;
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
   * Rendered surface elevation (m MSL) at a local point: bilinear over the DTM grid,
   * using the carved bed inside the reservoir. Null outside the grid.
   */
  public sampleSurfaceElevation(x: number, z: number): number | null {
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
      return this.data.cells[i]?.inTank ? this.bedElevation(i) : this.basePositions[i * 3 + 1];
    };
    const fx = cf - c0;
    const fz = rf - r0;
    const top = elev(r0, c0) * (1 - fx) + elev(r0, c0 + 1) * fx;
    const bottom = elev(r0 + 1, c0) * (1 - fx) + elev(r0 + 1, c0 + 1) * fx;
    return top * (1 - fz) + bottom * fz;
  }

  private bedElevation(i: number): number {
    const baseY = this.basePositions[i * 3 + 1];
    return this.bedCarve
      ? this.bedCarve(this.basePositions[i * 3], this.basePositions[i * 3 + 2], baseY)
      : baseY;
  }

  private applyBedHeights() {
    const posAttrBed = this.bedGeometry.attributes.position;
    for (let i = 0; i < posAttrBed.count; i++) {
      posAttrBed.setXYZ(
        i,
        this.basePositions[i * 3],
        this.toSceneY(this.bedElevation(i)),
        this.basePositions[i * 3 + 2]
      );
    }
    posAttrBed.needsUpdate = true;
    this.bedGeometry.computeVertexNormals();
    this.bedGeometry.computeBoundingSphere();
  }

  private applyBedColors() {
    const colorAttr = this.bedGeometry.attributes.color as THREE.BufferAttribute;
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
    this.options.wireframe = enabled;
    this.terrainMaterial.wireframe = enabled;
    this.bedMaterial.wireframe = enabled;
  }

  public setHillshade(enabled: boolean) {
    this.options.hillshade = enabled;
    this.terrainMaterial.roughness = enabled ? 0.74 : 0.95;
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
      const y = this.toSceneY(activeBase[i * 3 + 1]);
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
    this.terrainGeometry.dispose();
    this.terrainMaterial.dispose();
    this.bedGeometry.dispose();
    this.bedMaterial.dispose();
  }
}
