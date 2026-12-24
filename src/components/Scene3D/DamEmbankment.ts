import * as THREE from 'three';
import { ChapoliData, DamGeometry } from '../../types/reservoir';
import { DAM_DS_CLEAR_M, damCorridorHalfWidthM, displayGroundElevation, elevationToSceneY, nearestCellIndex, verticalDatumOf } from '../../utils/coordinates';
import { SedimentAnalysisEngine } from '../../utils/sedimentAnalysis';

/** One localized spillway bay (ASSUMED placement from dam_geometry.spillway). */
export interface SpillwayBayGeom {
  id: string;
  label: string;
  index: number;
  width_m: number;
  height_m: number;
  travel_m: number;
  crest_m: number;
  halfWidth: number;
  /** Scene-space chute samples from under the gate to the downstream toe */
  chute: THREE.Vector3[];
  across: THREE.Vector3;
  gate: THREE.Mesh;
  closedY: number;
}

export interface DamEmbankmentOptions {
  verticalExaggeration: number;
  visible: boolean;
  showAnnotations?: boolean;
  /** Water plane (m MSL) for hybrid basin transform; null = landscape only */
  waterRefLevel?: number | null;
  /** Today's WRD / operating level (m MSL) drawn on the original-elevation staff */
  liveLevel_m?: number | null;
  /** WRD bulletin stamp (date/time from the PDF), shown on the crest */
  wrdBulletin?: string | null;
  /** Underwater-only vertical scale (Pimpalgaon excavated basin) */
  basinExaggeration?: number | null;
  /** Leave a crest-road opening for the gated simulator dam so earthfill does not cut the bays. */
  crestGap?: { x: number; z: number; halfLength_m: number } | null;
}

export class DamEmbankment {
  public group: THREE.Group;
  private data: ChapoliData;
  private damGeom!: DamGeometry;
  private options: DamEmbankmentOptions;
  private engine: SedimentAnalysisEngine;

  private crestMesh: THREE.Mesh | null = null;
  private upstreamMesh: THREE.Mesh | null = null;
  private downstreamMesh: THREE.Mesh | null = null;
  private spillwayMesh: THREE.Mesh | null = null;
  private caliperGroup: THREE.Group | null = null;
  private annotationGroup: THREE.Group | null = null;
  private markersVisible = false;
  private markerObjects: THREE.Object3D[] = [];
  private spillwayBays: SpillwayBayGeom[] = [];
  /** Optional scene-display ground (e.g. visually stretched bed); crest/engineering stay on real MSL. */
  private visualGroundFn: ((x: number, z: number) => number | null) | null = null;
  private gaugeMat: THREE.MeshBasicMaterial | null = null;
  private gaugeDamH = 0;
  private gaugeBedElev = 0;
  private gaugePins: THREE.Object3D[] = [];
  private gaugeWaterLabels: THREE.Sprite[] = [];
  private gaugeSy: ((e: number, role?: number) => number) | null = null;

  constructor(data: ChapoliData, options: DamEmbankmentOptions, engine: SedimentAnalysisEngine) {
    this.data = data;
    this.options = options;
    this.engine = engine;
    this.group = new THREE.Group();
    this.group.name = 'DamEmbankmentStructure';

    if (!data.dam_geometry) {
      this.group.visible = false;
      return;
    }

    this.damGeom = data.dam_geometry;

    this.buildDam();
    this.group.visible = this.options.visible;
  }

  public buildDam() {
    if (!this.data.dam_geometry) return;
    this.spillwayBays = [];
    // Clear previous objects
    while (this.group.children.length > 0) {
      const obj = this.group.children[0];
      this.group.remove(obj);
      if (obj instanceof THREE.Sprite) {
        obj.material.map?.dispose();
        obj.material.dispose();
      } else if (obj instanceof THREE.Line) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      } else if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach(m => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    }

    // Sites with a derived foundation profile get a level-crest embankment built on it
    if (this.damGeom.foundationProfile?.length) {
      this.buildProfiledDam();
      return;
    }

    const {
      topOfDam_m,
      crestWidth_m,
      upstreamSlope,
      downstreamSlope,
      northAbutmentLocal,
      southAbutmentLocal,
      spillwayCrest_m
    } = this.damGeom;

    const sy = (elev: number) => this.sceneY(elev);

    // Vector along dam axis from North Abutment to South Abutment
    const pN = new THREE.Vector2(northAbutmentLocal[0], northAbutmentLocal[1]);
    const pS = new THREE.Vector2(southAbutmentLocal[0], southAbutmentLocal[1]);
    const axisVec = new THREE.Vector2().subVectors(pS, pN);
    const totalAxisLength = axisVec.length();
    const axisDir = axisVec.clone().normalize();

    // Normal vector pointing UPSTREAM (East, into reservoir basin)
    // In our coordinate system: +X is East, +Z is South.
    // axisDir points roughly South (+Z). A 90 deg CCW rotation gives (+X, 0) pointing East.
    // Upstream normal: (-axisDir.y, axisDir.x)
    let upNormal = new THREE.Vector2(-axisDir.y, axisDir.x);
    // Point into the reservoir: the local origin is the reservoir centroid
    // (east of the Chapoli dam, west of the Pimpalgaon Joge dam)
    const midAxis = new THREE.Vector2().lerpVectors(pN, pS, 0.5);
    if (upNormal.dot(midAxis.clone().negate()) < 0) {
      upNormal.negate();
    }
    const downNormal = upNormal.clone().negate(); // Points West (-X) downstream

    // Discretize dam axis into slices (e.g. 60 segments along the 760m length)
    const numSegments = 60;
    const halfWidth = crestWidth_m / 2;

    // Spillway station: from 70% to 75% along axis (~40m wide chute)
    const spillwayStartT = 0.68;
    const spillwayEndT = 0.74;

    // Geometries for Crest, Upstream slope, Downstream slope
    const crestVerts: number[] = [];
    const crestIndices: number[] = [];
    const crestColors: number[] = [];

    const upVerts: number[] = [];
    const upIndices: number[] = [];
    const upColors: number[] = [];

    const downVerts: number[] = [];
    const downIndices: number[] = [];
    const downColors: number[] = [];

    const spillVerts: number[] = [];
    const spillIndices: number[] = [];

    for (let i = 0; i <= numSegments; i++) {
      const t = i / numSegments;
      const center2D = new THREE.Vector2().lerpVectors(pN, pS, t);

      // Check if in spillway section
      const isSpillway = t >= spillwayStartT && t <= spillwayEndT;
      const crestElev = isSpillway ? spillwayCrest_m : topOfDam_m;

      // Sample underlying ground elevation at dam centerline and toes
      const groundAtCenter = this.groundAt(center2D.x, center2D.y) ?? 30.0;
      
      // Crest upstream & downstream edges
      const crestUpX = center2D.x + upNormal.x * halfWidth;
      const crestUpZ = center2D.y + upNormal.y * halfWidth;
      const crestDownX = center2D.x + downNormal.x * halfWidth;
      const crestDownZ = center2D.y + downNormal.y * halfWidth;

      // Upstream toe: slope 1:2.5 down to ground
      const upGroundElev = Math.min(crestElev - 1.0, this.groundAt(crestUpX + upNormal.x * 20, crestUpZ + upNormal.y * 20) ?? 25.0);
      const upHeight = Math.max(1.0, crestElev - upGroundElev);
      const upToeDist = halfWidth + upHeight * upstreamSlope;
      const toeUpX = center2D.x + upNormal.x * upToeDist;
      const toeUpZ = center2D.y + upNormal.y * upToeDist;

      // Downstream toe: slope 1:2.0 down to ground
      const downGroundElev = Math.min(crestElev - 1.0, this.groundAt(crestDownX + downNormal.x * 20, crestDownZ + downNormal.y * 20) ?? 22.0);
      const downHeight = Math.max(1.0, crestElev - downGroundElev);
      const downToeDist = halfWidth + downHeight * downstreamSlope;
      const toeDownX = center2D.x + downNormal.x * downToeDist;
      const toeDownZ = center2D.y + downNormal.y * downToeDist;

      // 1. Crest Roadway vertices (left: down edge, right: up edge)
      crestVerts.push(crestDownX, sy(crestElev), crestDownZ);
      crestVerts.push(crestUpX, sy(crestElev), crestUpZ);

      // Road coloring: dark asphalt with edge curb marking
      if (isSpillway) {
        crestColors.push(0.75, 0.78, 0.82); // Concrete spillway crest
        crestColors.push(0.75, 0.78, 0.82);
      } else {
        crestColors.push(0.22, 0.24, 0.28); // Asphalt roadway
        crestColors.push(0.22, 0.24, 0.28);
      }

      // 2. Upstream Face: from crestUp to toeUp
      upVerts.push(crestUpX, sy(crestElev), crestUpZ);
      upVerts.push(toeUpX, sy(upGroundElev), toeUpZ);
      // Upstream coloring: Rip-rap stone armor (rocky slate/granite)
      upColors.push(0.32, 0.35, 0.38);
      upColors.push(0.25, 0.28, 0.30);

      // 3. Downstream Face: from crestDown to toeDown
      downVerts.push(crestDownX, sy(crestElev), crestDownZ);
      downVerts.push(toeDownX, sy(downGroundElev), toeDownZ);
      // Downstream coloring: Engineered turf embankment (compacted earth & grass)
      downColors.push(0.28, 0.38, 0.24);
      downColors.push(0.24, 0.32, 0.20);

      // Triangulation between consecutive slices
      if (i > 0) {
        const v0 = (i - 1) * 2;
        const v1 = v0 + 1;
        const v2 = i * 2;
        const v3 = v2 + 1;

        // Crest quad
        crestIndices.push(v0, v1, v2);
        crestIndices.push(v2, v1, v3);

        // Upstream quad
        upIndices.push(v0, v1, v2);
        upIndices.push(v2, v1, v3);

        // Downstream quad
        downIndices.push(v0, v2, v1);
        downIndices.push(v2, v3, v1);
      }
    }

    // Build Crest Mesh
    const crestGeo = new THREE.BufferGeometry();
    crestGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(crestVerts), 3));
    crestGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(crestColors), 3));
    crestGeo.setIndex(crestIndices);
    crestGeo.computeVertexNormals();
    const crestMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.8,
      metalness: 0.1,
      side: THREE.FrontSide
    });
    this.crestMesh = new THREE.Mesh(crestGeo, crestMat);
    this.crestMesh.castShadow = true;
    this.crestMesh.receiveShadow = true;
    this.crestMesh.userData = { isDam: true, component: 'crest' };
    this.group.add(this.crestMesh);

    // Build Upstream Embankment Mesh
    const upGeo = new THREE.BufferGeometry();
    upGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(upVerts), 3));
    upGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(upColors), 3));
    upGeo.setIndex(upIndices);
    upGeo.computeVertexNormals();
    const upMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.05,
      side: THREE.FrontSide
    });
    this.upstreamMesh = new THREE.Mesh(upGeo, upMat);
    this.upstreamMesh.castShadow = true;
    this.upstreamMesh.receiveShadow = true;
    this.upstreamMesh.userData = { isDam: true, component: 'upstream_face' };
    this.group.add(this.upstreamMesh);

    // Build Downstream Embankment Mesh
    const downGeo = new THREE.BufferGeometry();
    downGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(downVerts), 3));
    downGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(downColors), 3));
    downGeo.setIndex(downIndices);
    downGeo.computeVertexNormals();
    const downMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      side: THREE.FrontSide
    });
    this.downstreamMesh = new THREE.Mesh(downGeo, downMat);
    this.downstreamMesh.castShadow = true;
    this.downstreamMesh.receiveShadow = true;
    this.downstreamMesh.userData = { isDam: true, component: 'downstream_face' };
    this.group.add(this.downstreamMesh);

    // Dam axis / curb Line overlays removed — solid crest mesh carries the geometry.
  }

  /**
   * Same hills/bed transform as terrain (landscape above water, basin below).
   * basinWeight: 1 = reservoir side (stretched like the bed), 0 = downstream valley (landscape scale).
   */
  private sceneY(elev: number, basinWeight?: number): number {
    return elevationToSceneY(
      elev,
      this.options.verticalExaggeration,
      verticalDatumOf(this.data.dem),
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      basinWeight
    );
  }

  /** Procedural PBR albedo (+ optional bump) for earth / grass / riprap / concrete. */
  private makeDamTexture(
    kind: 'earth' | 'grass' | 'riprap' | 'concrete' | 'asphalt',
    size = 256
  ): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d')!;
    const base =
      kind === 'earth' ? [148, 112, 78] :
      kind === 'grass' ? [112, 118, 72] :
      kind === 'riprap' ? [150, 146, 138] :
      kind === 'asphalt' ? [78, 74, 68] :
      [168, 170, 172];
    ctx.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`;
    ctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, size, size);
    const count = kind === 'riprap' ? size * size * 0.72 : size * size * 0.35;
    for (let i = 0; i < count; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const y = (Math.sin(i * 78.233) * 43758.5453) % 1;
      const px = Math.abs(x) * size;
      const py = Math.abs(y) * size;
      const n = (Math.sin((px + py) * 0.37 + i) * 0.5 + 0.5);
      const a = kind === 'riprap' ? 0.55 : kind === 'concrete' ? 0.12 : 0.28;
      // Riprap: charcoal / dark grey / brown rock chips (Google Earth DS face)
      const rockTint = kind === 'riprap'
        ? (i % 5 === 0 ? [28, -6, -10] : i % 5 === 1 ? [-18, -14, -8] : i % 5 === 2 ? [18, 8, -4] : i % 5 === 3 ? [-8, -10, -14] : [6, 0, -6])
        : [0, 0, 0];
      const shade = (n - 0.5) * (kind === 'riprap' ? 90 : kind === 'concrete' ? 22 : 48);
      const rr = Math.max(0, Math.min(255, base[0] + shade + rockTint[0]));
      const gg = Math.max(0, Math.min(255, base[1] + shade + rockTint[1]));
      const bb = Math.max(0, Math.min(255, base[2] + shade + rockTint[2]));
      ctx.fillStyle = `rgba(${rr},${gg},${bb},${a})`;
      const r = kind === 'riprap' ? 1.8 + n * 6.5 : kind === 'grass' ? 1.4 : 1.8;
      if (kind === 'riprap') {
        ctx.beginPath();
        ctx.moveTo(px, py - r);
        ctx.lineTo(px + r * 0.85, py - r * 0.2);
        ctx.lineTo(px + r * 0.55, py + r * 0.75);
        ctx.lineTo(px - r * 0.7, py + r * 0.55);
        ctx.lineTo(px - r * 0.9, py - r * 0.15);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      const bumpG = Math.floor(90 + n * 100);
      bctx.fillStyle = `rgb(${bumpG},${bumpG},${bumpG})`;
      bctx.beginPath();
      bctx.arc(px, py, r * (kind === 'riprap' ? 1.35 : 0.9), 0, Math.PI * 2);
      bctx.fill();
    }
    if (kind === 'concrete') {
      // Strong vertical water/algae streaks (matches reference gravity-dam face)
      for (let i = 0; i < 70; i++) {
        const px = ((i * 37.7 + Math.sin(i * 2.1) * 11) % size + size) % size;
        const dark = 18 + (i % 9) * 6;
        const alpha = 0.22 + (i % 5) * 0.06;
        ctx.strokeStyle = `rgba(${dark},${dark + 2},${dark + 4},${alpha})`;
        ctx.lineWidth = 2 + (i % 4);
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.quadraticCurveTo(px + (i % 5) - 2, size * 0.5, px + (i % 9) - 4, size);
        ctx.stroke();
        bctx.strokeStyle = `rgb(${60 + (i % 40)},${60 + (i % 40)},${60 + (i % 40)})`;
        bctx.lineWidth = 2 + (i % 3);
        bctx.beginPath();
        bctx.moveTo(px, 0);
        bctx.lineTo(px + 1, size);
        bctx.stroke();
      }
      // Light horizontal construction joints
      const panel = Math.max(28, Math.floor(size / 7));
      ctx.strokeStyle = 'rgba(120,122,124,0.28)';
      ctx.lineWidth = 1;
      for (let s = panel; s < size; s += panel) {
        ctx.beginPath(); ctx.moveTo(0, s); ctx.lineTo(size, s); ctx.stroke();
      }
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.anisotropy = 8;
    map.needsUpdate = true;
    const bump = new THREE.CanvasTexture(bumpCanvas);
    bump.wrapS = bump.wrapT = THREE.RepeatWrapping;
    bump.anisotropy = 4;
    bump.needsUpdate = true;
    return { map, bump };
  }

  /**
   * Earthfill embankment with stone-pitching / riprap DS face (ASSUMED from Google Earth).
   * Broad perpendicular DS run is forced so the face never collapses to a thin wall.
   * Concrete gates only in a localized spillway bay — not the full embankment.
   * Crest 692.27 m MSL + foundationProfile heights preserved.
   */
  private buildProfiledDam() {
    const g = this.damGeom;
    // Upstream face (role 1) sits on the stretched basin bed; the downstream face and toe (roles 2, 3)
    // stand on the valley at landscape scale, like the terrain there.
    const sy = (elev: number, role?: number) => this.sceneY(elev, role === 1 || role === 4 ? 1 : role === 2 || role === 3 ? 0 : undefined);
    const crest = g.topOfDam_m;
    const hw = Math.max(3.5, g.crestWidth_m / 2);
    // Earthfill H:V (ASSUMED): broad shoulders matching Google Earth embankment
    const usSlope = Math.max(2.0, Math.min(3.0, g.upstreamSlope || 2.5));
    const dsSlope = Math.max(1.8, Math.min(2.5, g.downstreamSlope || 2.0));

    const engGround = (x: number, z: number) => this.groundAt(x, z);

    const foundAt = (ch: number) => {
      const profile = g.foundationProfile;
      if (!profile?.length) return crest - (g.structuralHeight_m || 28.6);
      let best = profile[0][1];
      let bestD = Infinity;
      for (const [c, e] of profile) {
        const d = Math.abs(c - ch);
        if (d < bestD) { bestD = d; best = e; }
      }
      return best;
    };

    // OSM dam axis only (way 1302226048) — never reservoir shoreline
    const rawCL: [number, number][] =
      (g.centreline_local && g.centreline_local.length >= 2)
        ? g.centreline_local
        : [g.northAbutmentLocal, g.southAbutmentLocal];

    type Station = {
      x: number; z: number; ch: number;
      ux: number; uz: number;
      found: number; h: number;
    };

    const stations: Station[] = [];
    let chain = 0;
    for (let i = 0; i < rawCL.length; i++) {
      const [x, z] = rawCL[i];
      if (i > 0) chain += Math.hypot(x - rawCL[i - 1][0], z - rawCL[i - 1][1]);
      let tx: number;
      let tz: number;
      if (i === 0) {
        tx = rawCL[1][0] - x; tz = rawCL[1][1] - z;
      } else if (i === rawCL.length - 1) {
        tx = x - rawCL[i - 1][0]; tz = z - rawCL[i - 1][1];
      } else {
        tx = rawCL[i + 1][0] - rawCL[i - 1][0];
        tz = rawCL[i + 1][1] - rawCL[i - 1][1];
      }
      const tlen = Math.hypot(tx, tz) || 1;
      tx /= tlen; tz /= tlen;
      let ux = -tz;
      let uz = tx;
      if (ux * (-x) + uz * (-z) < 0) { ux = -ux; uz = -uz; }
      const found = foundAt(chain);
      const h = Math.max(0.5, crest - found);
      stations.push({ x, z, ch: chain, ux, uz, found, h });
    }

    const MIN_H = 3.0;
    let first = 0;
    while (first < stations.length - 2 && stations[first].h < MIN_H) first++;
    let last = stations.length - 1;
    while (last > first + 1 && stations[last].h < MIN_H) last--;
    // Keep dense stations so the spillway face stays continuous along the axis
    const path = stations.slice(first, last + 1);
    if (path.length < 4) return;

    const insertStationAt = (ch: number) => {
      if (ch <= path[0].ch || ch >= path[path.length - 1].ch) return;
      for (let i = 0; i < path.length - 1; i++) {
        const a = path[i];
        const b = path[i + 1];
        if (ch < a.ch || ch > b.ch) continue;
        if (Math.abs(a.ch - ch) < 0.4 || Math.abs(b.ch - ch) < 0.4) return;
        const t = (ch - a.ch) / Math.max(1e-3, b.ch - a.ch);
        const ux = a.ux + (b.ux - a.ux) * t;
        const uz = a.uz + (b.uz - a.uz) * t;
        const un = Math.hypot(ux, uz) || 1;
        path.splice(i + 1, 0, {
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
          ch,
          ux: ux / un,
          uz: uz / un,
          found: a.found + (b.found - a.found) * t,
          h: a.h + (b.h - a.h) * t
        });
        return;
      }
    };
    if (this.options.crestGap) {
      let gCh = path[0].ch;
      let bd = Infinity;
      const gx = this.options.crestGap.x;
      const gz = this.options.crestGap.z;
      for (const st of path) {
        const d = Math.hypot(st.x - gx, st.z - gz);
        if (d < bd) {
          bd = d;
          gCh = st.ch;
        }
      }
      insertStationAt(gCh - this.options.crestGap.halfLength_m);
      insertStationAt(gCh + this.options.crestGap.halfLength_m);
    }

    const corridorHalf = damCorridorHalfWidthM(g);
    const FACE = 20; // dense crest→toe samples on the spillway face
    const APRON = 6; // ground-hugging samples beyond the downstream toe
    type Pt = { x: number; z: number; e: number; role: number; d: number };
    // role: 0 crest, 1 US face, 2 DS spillway, 3 toe apron
    type Ring = {
      ch: number; pts: Pt[]; usApron: Pt[]; ux: number; uz: number;
      dx: number; dz: number; h: number; found: number; dsRun: number;
    };
    const rings: Ring[] = [];

    for (const st of path) {
      const h = st.h;
      // FORCED perpendicular runs — never shrink when DEM is high near the crest
      const usRun = Math.max(hw + usSlope * h, hw + 8);
      // Forced broad embankment face (~2H:1V) — never collapse onto crest ridge DEM
      const dsRun = Math.max(hw + dsSlope * h, hw + Math.max(48, h * 1.9));

      const sampleToe = (nx: number, nz: number, dFixed: number, onGround: boolean) => {
        const x = st.x + nx * dFixed;
        const z = st.z + nz * dFixed;
        const gE = engGround(x, z);
        // Downstream toe lands on the valley floor (slightly embedded) so the face meets the ground
        const e = gE != null ? (onGround ? gE - 0.3 : Math.min(st.found, gE)) : st.found;
        return { x, z, e: Math.min(e, crest - 1.5), d: dFixed };
      };
      const toeUp = sampleToe(st.ux, st.uz, usRun, false);
      const toeDn = sampleToe(-st.ux, -st.uz, dsRun, true);

      const pts: Pt[] = [];
      // Upstream face: toe → near crest (role 1)
      for (let r = FACE; r >= 1; r--) {
        const t = r / FACE;
        const d = hw + (toeUp.d - hw) * t;
        const e = crest + (toeUp.e - crest) * t;
        pts.push({ x: st.x + st.ux * d, z: st.z + st.uz * d, e, role: 1, d });
      }
      // Crest deck US → DS (role 0)
      pts.push({ x: st.x + st.ux * hw, z: st.z + st.uz * hw, e: crest + 0.2, role: 0, d: hw });
      pts.push({ x: st.x - st.ux * hw, z: st.z - st.uz * hw, e: crest + 0.2, role: 0, d: -hw });
      // Downstream spillway: crest → toe (role 2) — FULL forced perpendicular width
      for (let r = 1; r <= FACE; r++) {
        const t = r / FACE;
        const d = hw + (toeDn.d - hw) * t;
        const e = crest + (toeDn.e - crest) * t;
        pts.push({
          x: st.x - st.ux * d,
          z: st.z - st.uz * d,
          e,
          role: 2,
          d
        });
      }
      // Ground apron beyond the toe (role 3): follows the valley floor out past the cleared terrain cells
      const apronEnd = Math.max(toeDn.d + 8, DAM_DS_CLEAR_M + 48);
      for (let k = 1; k <= APRON; k++) {
        const d = toeDn.d + ((apronEnd - toeDn.d) * k) / APRON;
        const x = st.x - st.ux * d;
        const z = st.z - st.uz * d;
        const gE = engGround(x, z);
        pts.push({ x, z, e: Math.min(crest - 1.5, (gE ?? toeDn.e) + 0.05), role: 3, d });
      }
      // Bed apron beyond the upstream toe (role 4): covers the cleared corridor where the dam is low and narrow
      const usApron: Pt[] = [{ ...pts[0] }];
      const usEnd = Math.max(toeUp.d + 8, corridorHalf + 48);
      for (let k = 1; k <= APRON; k++) {
        const d = toeUp.d + ((usEnd - toeUp.d) * k) / APRON;
        const x = st.x + st.ux * d;
        const z = st.z + st.uz * d;
        const gE = engGround(x, z);
        usApron.push({ x, z, e: Math.min(crest - 1.5, (gE ?? toeUp.e) + 0.05), role: 4, d });
      }
      rings.push({
        ch: st.ch, pts, usApron, ux: st.ux, uz: st.uz,
        dx: -st.ux, dz: -st.uz, h, found: st.found, dsRun
      });
    }

    const gap = this.options.crestGap;
    let gapCh: number | null = null;
    if (gap) {
      let best = Infinity;
      for (const st of stations) {
        const d = Math.hypot(st.x - gap.x, st.z - gap.z);
        if (d < best) {
          best = d;
          gapCh = st.ch;
        }
      }
    }
    const segments: Ring[][] = [];
    if (gapCh == null || !gap) {
      segments.push(rings);
    } else {
      let cur: Ring[] = [];
      for (const ring of rings) {
        if (Math.abs(ring.ch - gapCh) < gap.halfLength_m) {
          if (cur.length >= 4) segments.push(cur);
          cur = [];
        } else {
          cur.push(ring);
        }
      }
      if (cur.length >= 4) segments.push(cur);
    }
    if (!segments.length) return;

    // pts: [0..FACE-1]=US, [FACE-1 last US], [FACE]=crestUS, [FACE+1]=crestDS, then FACE DS samples, apron
    const iCrestUS = FACE - 1 + 1; // = FACE after FACE US samples (indices 0..FACE-1)
    const iCrestDS = iCrestUS + 1;
    const iDsStart = iCrestDS;

    // Earth crest road / dry soil US / grey stone-pitched DS / earth toe
    const earthCrest = [0.52, 0.46, 0.38];
    const earthUS = [0.48, 0.40, 0.30];
    const riprapDS = [0.86, 0.83, 0.77];
    const earthToe = [0.40, 0.34, 0.26];
    const roleColor = (role: number) => {
      if (role === 0) return earthCrest;
      if (role === 1) return earthUS;
      if (role === 3) return earthToe;
      return riprapDS;
    };

    const buildStrip = (seg: Ring[], rowFrom: number, rowCount: number, flip = false) => {
      const V: number[] = [];
      const C: number[] = [];
      const UV: number[] = [];
      const I: number[] = [];
      for (let si = 0; si < seg.length; si++) {
        const ring = seg[si];
        const base = V.length / 3;
        for (let r = 0; r < rowCount; r++) {
          const pt = ring.pts[rowFrom + r];
          const col = roleColor(pt.role);
          const yOff = pt.role === 0 ? 0.15 : 0;
          V.push(pt.x, sy(pt.e, pt.role) + yOff, pt.z);
          // Irregular stone mottling on riprap (not concrete streaks)
          const mottled = pt.role === 2
            ? 0.86 + 0.14 * Math.sin(ring.ch * 0.07 + r * 0.55) * Math.sin(ring.ch * 0.021)
            : 1;
          const shade = mottled * (1 - (pt.role === 2 ? (r / Math.max(1, rowCount - 1)) * 0.1 : 0));
          C.push(col[0] * shade, col[1] * shade, col[2] * shade);
          UV.push(ring.ch * 0.03, r / Math.max(1, rowCount - 1));
        }
        if (si > 0) {
          const a0 = base - rowCount;
          const b0 = base;
          for (let r = 0; r < rowCount - 1; r++) {
            if (flip) {
              I.push(a0 + r, b0 + r, a0 + r + 1, a0 + r + 1, b0 + r, b0 + r + 1);
            } else {
              I.push(a0 + r, a0 + r + 1, b0 + r, b0 + r, a0 + r + 1, b0 + r + 1);
            }
          }
        }
      }
      return { V, C, UV, I };
    };

    const mergeStrips = (parts: { V: number[]; C: number[]; UV: number[]; I: number[] }[]) => {
      const V: number[] = [];
      const C: number[] = [];
      const UV: number[] = [];
      const I: number[] = [];
      for (const p of parts) {
        const base = V.length / 3;
        V.push(...p.V);
        C.push(...p.C);
        UV.push(...p.UV);
        for (const idx of p.I) I.push(idx + base);
      }
      return { V, C, UV, I };
    };

    const usStrip = mergeStrips(segments.map((seg) => buildStrip(seg, 0, iCrestUS + 1, true)));
    const crestStrip = mergeStrips(segments.map((seg) => buildStrip(seg, iCrestUS, 2, false)));
    const dsRows = FACE + 1;
    const dsStrip = mergeStrips(segments.map((seg) => buildStrip(seg, iDsStart, dsRows, false)));
    // Toe → apron, coloured like the surrounding terrain so it reads as ground, not dam
    const iToe = iDsStart + FACE;
    const apronStrip = mergeStrips(segments.map((seg) => buildStrip(seg, iToe, APRON + 1, false)));
    const usApronStrip = mergeStrips(segments.map((seg) => {
      const V: number[] = [];
      const C: number[] = [];
      const UV: number[] = [];
      const I: number[] = [];
      const n = APRON + 1;
      for (let si = 0; si < seg.length; si++) {
        const base = V.length / 3;
        for (const pt of seg[si].usApron) {
          V.push(pt.x, sy(pt.e, 4), pt.z);
          C.push(earthUS[0], earthUS[1], earthUS[2]);
          UV.push(0, 0);
        }
        if (si > 0) {
          const a0 = base - n;
          for (let r = 0; r < n - 1; r++) I.push(a0 + r, base + r, a0 + r + 1, a0 + r + 1, base + r, base + r + 1);
        }
      }
      return { V, C, UV, I };
    }));
    {
      // one ground mesh for both aprons
      const off = apronStrip.V.length / 3;
      apronStrip.V.push(...usApronStrip.V);
      apronStrip.C.push(...usApronStrip.C);
      apronStrip.UV.push(...usApronStrip.UV);
      for (const idx of usApronStrip.I) apronStrip.I.push(idx + off);
    }
    const lc = this.data.landcover_colors;
    for (let v = 0; v < apronStrip.V.length / 3; v++) {
      const ci = nearestCellIndex(apronStrip.V[v * 3], apronStrip.V[v * 3 + 2]);
      if (lc && ci >= 0 && lc.length >= ci * 3 + 3) {
        apronStrip.C[v * 3] = lc[ci * 3];
        apronStrip.C[v * 3 + 1] = lc[ci * 3 + 1];
        apronStrip.C[v * 3 + 2] = lc[ci * 3 + 2];
      }
    }

    // Abutment end walls as lofted quads (no dark underside fan)
    const capV: number[] = [];
    const capC: number[] = [];
    const capUV: number[] = [];
    const capI: number[] = [];
    const addEndWall = (ring: Ring, reverse: boolean) => {
      const n = iDsStart + FACE + 1; // crest section only, not the ground apron
      const base = capV.length / 3;
      for (let p = 0; p < n; p++) {
        const pt = ring.pts[p];
        const col = roleColor(pt.role);
        capV.push(pt.x, sy(pt.e, pt.role), pt.z);
        capC.push(col[0] * 0.92, col[1] * 0.92, col[2] * 0.92);
        capUV.push(p * 0.05, 0);
      }
      // Offset inward slightly for thickness wall
      const inward = reverse ? 1 : -1;
      const ax = -ring.uz * inward * 2.5; // along-axis offset at abutment
      const az = ring.ux * inward * 2.5;
      for (let p = 0; p < n; p++) {
        const pt = ring.pts[p];
        const col = roleColor(pt.role);
        capV.push(pt.x + ax, sy(pt.e, pt.role), pt.z + az);
        capC.push(col[0] * 0.85, col[1] * 0.85, col[2] * 0.85);
        capUV.push(p * 0.05, 1);
      }
      for (let p = 0; p < n - 1; p++) {
        const a = base + p;
        const b = base + p + 1;
        const c = base + n + p;
        const d = base + n + p + 1;
        if (reverse) {
          capI.push(a, c, b, b, c, d);
        } else {
          capI.push(a, b, c, b, d, c);
        }
      }
    };
    for (const seg of segments) {
      addEndWall(seg[0], true);
      addEndWall(seg[seg.length - 1], false);
    }

    const riprapTex = this.makeDamTexture('riprap', 512);
    const earthTex = this.makeDamTexture('earth', 256);
    const roadTex = this.makeDamTexture('asphalt', 256);
    const concreteTex = this.makeDamTexture('concrete', 256);
    riprapTex.map.repeat.set(32, 12);
    riprapTex.bump.repeat.set(32, 12);
    earthTex.map.repeat.set(20, 7);
    earthTex.bump.repeat.set(20, 7);
    roadTex.map.repeat.set(22, 1.2);
    roadTex.bump.repeat.set(22, 1.2);

    const mk = (
      V: number[], C: number[], UV: number[], I: number[],
      component: string, roughness: number,
      tex: { map: THREE.Texture; bump: THREE.Texture } | null,
      bumpScale: number
    ) => {
      if (!I.length || V.length < 9) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(C), 3));
      if (UV.length) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(UV), 2));
      geo.setIndex(I);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        map: tex?.map,
        bumpMap: tex?.bump,
        bumpScale,
        vertexColors: true,
        roughness,
        metalness: 0,
        side: THREE.DoubleSide
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.renderOrder = 5;
      mesh.userData = { isDam: true, component };
      this.group.add(mesh);
      return mesh;
    };

    this.upstreamMesh = mk(usStrip.V, usStrip.C, usStrip.UV, usStrip.I, 'upstream_earth_face', 0.94, earthTex, 0.5);
    this.downstreamMesh = mk(dsStrip.V, dsStrip.C, dsStrip.UV, dsStrip.I, 'downstream_riprap_face', 0.97, riprapTex, 1.35);
    this.crestMesh = mk(crestStrip.V, crestStrip.C, crestStrip.UV, crestStrip.I, 'crest_maintenance_road', 0.9, roadTex, 0.28);
    mk(capV, capC, capUV, capI, 'abutment_endwall', 0.93, earthTex, 0.4);
    if (apronStrip.I.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(apronStrip.V), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(apronStrip.C), 3));
      geo.setIndex(apronStrip.I);
      geo.computeVertexNormals();
      // Pushed back in depth: where the real terrain exists it wins; the apron shows only in the cleared gap
      const apron = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.96, metalness: 0.02, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4
      }));
      apron.receiveShadow = true;
      apron.userData = { isDam: true, component: 'downstream_toe_ground' };
      this.group.add(apron);
    }

    if (gap && gapCh != null) {
      const joinV: number[] = [];
      const joinC: number[] = [];
      const joinUV: number[] = [];
      const joinI: number[] = [];
      const crestY = sy(crest + 0.35);
      for (const seg of segments) {
        for (const ring of [seg[0], seg[seg.length - 1]]) {
          const us = ring.pts[iCrestUS];
          const ds = ring.pts[iCrestDS];
          const mx = (us.x + ds.x) * 0.5;
          const mz = (us.z + ds.z) * 0.5;
          const vx = gap.x - mx;
          const vz = gap.z - mz;
          const dist = Math.hypot(vx, vz);
          if (dist < 3 || dist > gap.halfLength_m + 30) continue;
          const nx = vx / dist;
          const nz = vz / dist;
          const reach = Math.min(12, Math.max(6, dist * 0.22));
          const base = joinV.length / 3;
          const y0 = sy(us.e) + 0.22;
          joinV.push(us.x, y0, us.z, ds.x, y0, ds.z, us.x + nx * reach, crestY, us.z + nz * reach, ds.x + nx * reach, crestY, ds.z + nz * reach);
          for (let k = 0; k < 4; k++) joinC.push(earthCrest[0], earthCrest[1], earthCrest[2]);
          joinUV.push(0, 0, 1, 0, 0, 1, 1, 1);
          joinI.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        }
      }
      mk(joinV, joinC, joinUV, joinI, 'crest_road_join', 0.9, roadTex, 0.28);
    }

    // Low earth kerbs along crest road (not concrete parapets)
    const kerbMat = new THREE.MeshStandardMaterial({ color: 0x6a5a48, roughness: 0.92, metalness: 0 });
    for (const seg of segments) {
      const kerbUS: THREE.Vector3[] = [];
      const kerbDS: THREE.Vector3[] = [];
      for (const ring of seg) {
        const us = ring.pts[iCrestUS];
        const ds = ring.pts[iCrestDS];
        kerbUS.push(new THREE.Vector3(us.x, sy(us.e) + 0.35, us.z));
        kerbDS.push(new THREE.Vector3(ds.x, sy(ds.e) + 0.35, ds.z));
      }
      for (const pts of [kerbUS, kerbDS]) {
        if (pts.length < 3) continue;
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.max(32, pts.length), 0.2, 5, false),
          kerbMat
        );
        tube.castShadow = true;
        tube.userData = { isDam: true, component: 'crest_kerb', provenance: 'ASSUMED' };
        this.group.add(tube);
      }
    }

    // --- LOCALIZED concrete spillway bay only (ASSUMED) — not the full embankment ---
    this.spillwayBays = [];
    const spill = g.spillway;
    if (spill && spill.gates > 0) {
      const gateN = Math.max(1, Math.min(10, spill.gates));
      const pierW = spill.pierWidth_m || 2.4;
      const fromCh = spill.chainageFrom_m;
      const toCh = spill.chainageTo_m;
      const span = Math.max(40, Math.min(180, toCh - fromCh));
      const clear = Math.max(5, (span - pierW * (gateN + 1)) / gateN);
      const spillCrest = spill.crest_m || crest - 5.5;
      const gateH = Math.min(7.0, Math.max(3.5, crest - spillCrest));

      const concreteMat = new THREE.MeshStandardMaterial({
        map: concreteTex.map,
        bumpMap: concreteTex.bump,
        bumpScale: 0.3,
        color: 0xc8cacd,
        roughness: 0.78,
        metalness: 0
      });
      const gateMat = new THREE.MeshStandardMaterial({ color: 0x3a4550, roughness: 0.4, metalness: 0.4 });

      const ringAt = (ch: number) => {
        let best = rings[0];
        let bd = Infinity;
        for (const r of rings) {
          const d = Math.abs(r.ch - ch);
          if (d < bd) { bd = d; best = r; }
        }
        return best;
      };

      for (let i = 0; i <= gateN; i++) {
        const ch = fromCh + pierW * 0.5 + i * (clear + pierW);
        if (ch < fromCh - 1 || ch > toCh + 1) continue;
        const ring = ringAt(ch);
        const pierH = gateH + 2.5;
        const depth = hw * 2 + 2;
        const pier = new THREE.Mesh(new THREE.BoxGeometry(pierW * 0.85, pierH, depth), concreteMat);
        pier.position.set(
          (ring.pts[iCrestUS].x + ring.pts[iCrestDS].x) * 0.5,
          sy(spillCrest + pierH / 2),
          (ring.pts[iCrestUS].z + ring.pts[iCrestDS].z) * 0.5
        );
        pier.rotation.y = Math.atan2(ring.ux, ring.uz) + Math.PI / 2;
        pier.castShadow = true;
        pier.receiveShadow = true;
        pier.userData = { isDam: true, component: 'spillway_pier', provenance: 'ASSUMED' };
        this.group.add(pier);

        if (i < gateN) {
          const gCh = ch + pierW * 0.5 + clear * 0.5;
          const gr = ringAt(gCh);
          const gate = new THREE.Mesh(new THREE.BoxGeometry(clear * 0.82, gateH * 0.75, 0.5), gateMat);
          gate.position.set(
            (gr.pts[iCrestUS].x + gr.pts[iCrestDS].x) * 0.5 + gr.ux * 0.8,
            sy(spillCrest + gateH * 0.42),
            (gr.pts[iCrestUS].z + gr.pts[iCrestDS].z) * 0.5 + gr.uz * 0.8
          );
          gate.rotation.y = Math.atan2(gr.ux, gr.uz) + Math.PI / 2;
          gate.castShadow = true;
          gate.userData = { isDam: true, component: 'spillway_gate', provenance: 'ASSUMED', gateIndex: i };
          this.group.add(gate);

          const chute: THREE.Vector3[] = [];
          for (const pt of gr.pts) {
            if (pt.role !== 2 && pt.role !== 3) continue;
            chute.push(new THREE.Vector3(pt.x, sy(pt.e, 2) + 0.35, pt.z));
          }
          if (chute.length < 4) {
            const ds = gr.pts[iCrestDS];
            const toe = gr.pts[gr.pts.length - 1];
            for (let s = 0; s <= 12; s++) {
              const t = s / 12;
              chute.push(new THREE.Vector3(
                ds.x + (toe.x - ds.x) * t,
                sy(ds.e + (toe.e - ds.e) * t, 2) + 0.35,
                ds.z + (toe.z - ds.z) * t
              ));
            }
          }
          const across = new THREE.Vector3(gr.uz, 0, -gr.ux).normalize();
          this.spillwayBays.push({
            id: `spillway_gate_${i + 1}`,
            label: `G${i + 1}`,
            index: i,
            width_m: clear,
            height_m: gateH,
            travel_m: gateH * 0.75,
            crest_m: spillCrest,
            halfWidth: clear * 0.38,
            chute,
            across,
            gate,
            closedY: gate.position.y
          });
        }
      }

      const midCh = (fromCh + toCh) / 2;
      const midR = ringAt(midCh);
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(span + 2, 0.7, 3.2), concreteMat);
      bridge.position.set(
        (midR.pts[iCrestUS].x + midR.pts[iCrestDS].x) * 0.5,
        sy(spillCrest + gateH + 1.8),
        (midR.pts[iCrestUS].z + midR.pts[iCrestDS].z) * 0.5
      );
      bridge.rotation.y = Math.atan2(midR.ux, midR.uz) + Math.PI / 2;
      bridge.castShadow = true;
      bridge.userData = { isDam: true, component: 'spillway_bridge', provenance: 'ASSUMED' };
      this.group.add(bridge);
      this.spillwayMesh = bridge;

      // One small crest utility near the spillway bay only
      const util = new THREE.Mesh(
        new THREE.BoxGeometry(7, 3.0, 5),
        new THREE.MeshStandardMaterial({ color: 0xf2f3f4, roughness: 0.82, metalness: 0 })
      );
      util.position.set(
        (midR.pts[iCrestUS].x + midR.pts[iCrestDS].x) * 0.5 + midR.ux * 2,
        sy(crest) + 1.9,
        (midR.pts[iCrestUS].z + midR.pts[iCrestDS].z) * 0.5 + midR.uz * 2
      );
      util.rotation.y = Math.atan2(midR.ux, midR.uz) + Math.PI / 2;
      util.castShadow = true;
      util.userData = { isDam: true, component: 'crest_utility', provenance: 'ASSUMED' };
      this.group.add(util);
    }

    const mid = rings[Math.floor(rings.length / 2)];
    const damTitle = g.name || 'Pimpalgaon Joga Dam';
    const nameSprite = this.titleLabel(damTitle);
    nameSprite.position.set(
      mid.pts[iCrestDS].x + mid.dx * 18,
      sy(crest) + 48,
      mid.pts[iCrestDS].z + mid.dz * 18
    );
    this.group.add(nameSprite);

    this.markerObjects = [];
    this.addInnerWallGauge(rings, iCrestUS, crest, sy);
  }

  private titleLabel(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = '700 36px system-ui, Segoe UI, sans-serif';
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(text).width + 36);
    canvas.height = 52;
    ctx.font = font;
    ctx.fillStyle = 'rgba(8, 18, 36, 0.72)';
    ctx.beginPath();
    ctx.roundRect(1, 1, canvas.width - 2, canvas.height - 2, 8);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, depthTest: false, transparent: true, sizeAttenuation: false, opacity: 0.95
    }));
    const h = 0.042;
    sprite.scale.set(h * (canvas.width / canvas.height), h, 1);
    sprite.renderOrder = 32;
    sprite.userData = { isDam: true, component: 'dam_name' };
    return sprite;
  }

  private waterCoverTexture(filledM: number): THREE.CanvasTexture {
    const stamp = (this.options.wrdBulletin || '').split(' IST')[0].trim();
    const text = stamp ? `${stamp} · Water ${filledM.toFixed(2)} m` : `Water ${filledM.toFixed(2)} m`;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = 'bold 42px Tahoma, Arial, sans-serif';
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(text).width + 48);
    canvas.height = 64;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(40,28,18,0.85)';
    ctx.strokeText(text, canvas.width / 2, canvas.height / 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    return this.crispTex(canvas);
  }

  private waterCoverLabel(filledM: number): THREE.Sprite {
    const tex = this.waterCoverTexture(filledM);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, depthTest: false, transparent: true, sizeAttenuation: false, opacity: 1
    }));
    const h = 0.038;
    sprite.scale.set(h * ((tex.image as HTMLCanvasElement).width / (tex.image as HTMLCanvasElement).height), h, 1);
    sprite.renderOrder = 40;
    sprite.frustumCulled = false;
    sprite.userData = { isDam: true, component: 'water_cover' };
    return sprite;
  }

  private heightLabel(value: string, name: string, ok: boolean): THREE.Sprite {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font1 = '700 28px system-ui, Segoe UI, sans-serif';
    const font2 = '600 18px system-ui, Segoe UI, sans-serif';
    ctx.font = font1;
    const w1 = ctx.measureText(value).width;
    ctx.font = font2;
    const w2 = ctx.measureText(name).width;
    canvas.width = Math.ceil(Math.max(w1, w2) + 24);
    canvas.height = 58;
    ctx.fillStyle = 'rgba(8, 20, 40, 0.78)';
    ctx.beginPath();
    ctx.roundRect(1, 1, canvas.width - 2, canvas.height - 2, 7);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = font1;
    ctx.fillText(value, canvas.width / 2, 28);
    ctx.fillStyle = ok ? '#bae6fd' : '#fde68a';
    ctx.font = font2;
    ctx.fillText(name, canvas.width / 2, 48);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, depthTest: false, transparent: true, sizeAttenuation: false, opacity: 0.92
    }));
    const h = 0.028;
    sprite.scale.set(h * (canvas.width / canvas.height), h, 1);
    sprite.renderOrder = 31;
    return sprite;
  }

  private crispTex(canvas: HTMLCanvasElement): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  /** Transparent staff: v=0 bed, v=1 crest — live water mark sits on the water plane. */
  private depthGaugeTexture(damH: number, filledM: number): THREE.CanvasTexture {
    const ppm = Math.max(24, Math.min(72, Math.floor(4096 / Math.max(8, damH))));
    const w = 360;
    const h = Math.max(256, Math.round(damH * ppm));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, w, h);
    const yOf = (m: number) => ((damH - m) / damH) * h;
    const n = Math.floor(damH);
    const cx = w / 2;
    const wet = Math.min(damH, Math.max(0, filledM));
    const wetY = yOf(wet);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(8, wetY);
    ctx.lineTo(w - 8, wetY);
    ctx.stroke();
    for (let m = 1; m <= n; m++) {
      const y = yOf(m);
      const major = m % 5 === 0;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = major ? 4 : 2;
      ctx.beginPath();
      ctx.moveTo(22, y);
      ctx.lineTo(major ? 70 : 48, y);
      ctx.moveTo(w - 22, y);
      ctx.lineTo(major ? w - 70 : w - 48, y);
      ctx.stroke();
      ctx.font = `bold ${major ? 48 : 38}px Tahoma, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(40,28,18,0.75)';
      ctx.strokeText(`${m} m`, cx, y);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${m} m`, cx, y);
    }
    const tex = this.crispTex(canvas);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.premultiplyAlpha = true;
    return tex;
  }

  private liveFilledM(bedElev: number, damH: number): number {
    const live = this.options.liveLevel_m ?? this.data.live_telemetry?.reportedLevel_m ?? null;
    const waterElev =
      live != null && Number.isFinite(live) ? live : this.data.baseline_specs.frl_m;
    return Math.max(0, Math.min(damH, waterElev - bedElev));
  }

  /**
   * Depth scale on the full inner (upstream) brown wall, bed → crest.
   * Metres match HUD depth (crest − deepest bed); live WRD sits on the waterline.
   */
  private addInnerWallGauge(
    rings: { ch: number; found: number; ux: number; uz: number; pts: { x: number; z: number; e: number }[] }[],
    iCrestUS: number,
    crestElev: number,
    sy: (e: number, role?: number) => number
  ) {
    if (rings.length < 2) return;
    const bedElev =
      this.data.baseline_specs.deepestBedLevel_m ??
      this.damGeom.deepestBedLevel_m ??
      rings.reduce((m, r) => Math.min(m, r.found), rings[0].found);
    const damH = Math.max(1, crestElev - bedElev);
    const filled = this.liveFilledM(bedElev, damH);
    this.gaugeDamH = damH;
    this.gaugeBedElev = bedElev;

    const chMin = rings[0].ch;
    const chMax = rings[rings.length - 1].ch;
    const chSpan = Math.max(1, chMax - chMin);
    const tex = this.depthGaugeTexture(damH, filled);
    if (this.gaugeMat) {
      this.gaugeMat.map?.dispose();
      this.gaugeMat.dispose();
    }
    this.gaugeMat = new THREE.MeshBasicMaterial({
      map: tex,
      side: THREE.FrontSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      alphaTest: 0.08
    });
    this.gaugeSy = sy;
    this.gaugePins = [];
    this.gaugeWaterLabels = [];
    const staffW = 130;
    const halfW = staffW / 2;
    const intoWater = 16;
    const waterElev = this.gaugeBedElev + filled;
    const centers = [chMin + chSpan * 0.18, chMin + chSpan * 0.5, chMin + chSpan * 0.82];
    const pinGeo = new THREE.SphereGeometry(2.8, 14, 14);
    const pinMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, depthTest: false });
    for (const chC of centers) {
      let ring = rings[0];
      let best = Infinity;
      for (const r of rings) {
        const d = Math.abs(r.ch - chC);
        if (d < best) {
          best = d;
          ring = r;
        }
      }
      let wx = ring.pts[0].x;
      let wz = ring.pts[0].z;
      for (let r = 0; r < iCrestUS; r++) {
        const a = ring.pts[r];
        const b = ring.pts[r + 1];
        const lo = Math.min(a.e, b.e);
        const hi = Math.max(a.e, b.e);
        if (waterElev < lo || waterElev > hi) continue;
        const t = Math.abs(b.e - a.e) < 1e-4 ? 0 : (waterElev - a.e) / (b.e - a.e);
        wx = a.x + (b.x - a.x) * t;
        wz = a.z + (b.z - a.z) * t;
        break;
      }
      const px = wx + ring.ux * intoWater;
      const pz = wz + ring.uz * intoWater;
      const ax = -ring.uz;
      const az = ring.ux;
      const alen = Math.hypot(ax, az) || 1;
      const tx = ax / alen;
      const tz = az / alen;
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      const steps = Math.max(8, Math.ceil(damH));
      for (let i = 0; i <= steps; i++) {
        const m = (i / steps) * damH;
        const y = sy(bedElev + m, 1);
        const v = m / damH;
        pos.push(px - tx * halfW, y, pz - tz * halfW, px + tx * halfW, y, pz + tz * halfW);
        uv.push(1, v, 0, v);
        if (i > 0) {
          const a = (i - 1) * 2;
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, this.gaugeMat);
      mesh.renderOrder = 28;
      mesh.frustumCulled = false;
      mesh.userData = { isDam: true, component: 'elev_staff' };
      this.group.add(mesh);
      const pin = new THREE.Mesh(pinGeo, pinMat);
      pin.position.set(px, sy(waterElev, 1), pz);
      pin.renderOrder = 30;
      pin.frustumCulled = false;
      pin.userData = { isDam: true, component: 'elev_staff_pin' };
      this.group.add(pin);
      this.gaugePins.push(pin);
      const crestPt = ring.pts[iCrestUS];
      const label = this.waterCoverLabel(filled);
      label.position.set(
        crestPt.x + ring.ux * 4,
        sy(crestElev, 0) + 14,
        crestPt.z + ring.uz * 4
      );
      this.group.add(label);
      this.gaugeWaterLabels.push(label);
    }
  }

  public setLiveWaterLevel(level_m: number, bulletin?: string | null) {
    this.options.liveLevel_m = level_m;
    if (bulletin !== undefined) this.options.wrdBulletin = bulletin;
    if (!this.gaugeMat || this.gaugeDamH <= 0) return;
    const filled = this.liveFilledM(this.gaugeBedElev, this.gaugeDamH);
    this.gaugeMat.map?.dispose();
    this.gaugeMat.map = this.depthGaugeTexture(this.gaugeDamH, filled);
    this.gaugeMat.needsUpdate = true;
    const waterElev = this.gaugeBedElev + filled;
    const y = this.gaugeSy ? this.gaugeSy(waterElev, 1) : null;
    if (y != null) for (const pin of this.gaugePins) pin.position.y = y;
    const coverTex = this.waterCoverTexture(filled);
    for (const spr of this.gaugeWaterLabels) {
      const mat = spr.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.map = coverTex;
      mat.needsUpdate = true;
    }
  }

  /**
   * Engineering measurement caliper connecting Crest (41.00m) to Deepest Bed (15.50m)
   */
  private addStructuralCaliper() {
    if (this.caliperGroup) {
      this.group.remove(this.caliperGroup);
    }
    const caliper = new THREE.Group();
    caliper.name = 'StructuralHeightCaliper';

    // Position at mid-span of dam where gorge is deepest
    const pN = new THREE.Vector2(this.damGeom.northAbutmentLocal[0], this.damGeom.northAbutmentLocal[1]);
    const pS = new THREE.Vector2(this.damGeom.southAbutmentLocal[0], this.damGeom.southAbutmentLocal[1]);
    const midDam = new THREE.Vector2().lerpVectors(pN, pS, 0.45);

    const topElev = this.damGeom.topOfDam_m; // 41.00 m
    const bedElev = this.damGeom.deepestBedLevel_m; // 15.50 m
    const topY = this.sceneY(topElev);
    const bedY = this.sceneY(bedElev);

    // Caliper vertical bar
    const calGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(midDam.x, bedY, midDam.y),
      new THREE.Vector3(midDam.x, topY, midDam.y)
    ]);
    const calMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 3 });
    caliper.add(new THREE.Line(calGeo, calMat));

    // End caps
    const capSize = 8;
    const capTopGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(midDam.x - capSize, topY, midDam.y),
      new THREE.Vector3(midDam.x + capSize, topY, midDam.y)
    ]);
    const capBedGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(midDam.x - capSize, bedY, midDam.y),
      new THREE.Vector3(midDam.x + capSize, bedY, midDam.y)
    ]);
    caliper.add(new THREE.Line(capTopGeo, calMat));
    caliper.add(new THREE.Line(capBedGeo, calMat));

    // Top Crest Marker Sphere
    const sphereGeo = new THREE.SphereGeometry(2.5, 16, 16);
    const sphereMatTop = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const topSphere = new THREE.Mesh(sphereGeo, sphereMatTop);
    topSphere.position.set(midDam.x, topY, midDam.y);
    caliper.add(topSphere);

    // Bed Foundation Marker Sphere
    const sphereMatBed = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const bedSphere = new THREE.Mesh(sphereGeo, sphereMatBed);
    bedSphere.position.set(midDam.x, bedY, midDam.y);
    caliper.add(bedSphere);

    this.caliperGroup = caliper;
    this.group.add(caliper);
  }

  public updateExaggeration(exaggeration: number) {
    this.options.verticalExaggeration = exaggeration;
    this.buildDam();
  }

  public setWaterRefLevel(waterRef: number | null) {
    if (this.options.waterRefLevel === waterRef) return;
    this.options.waterRefLevel = waterRef;
    this.buildDam();
  }

  public setBasinExaggeration(scale: number | null) {
    const next = scale != null && scale > 1 ? scale : null;
    if (this.options.basinExaggeration === next) return;
    this.options.basinExaggeration = next;
    this.buildDam();
  }

  /**
   * Connect embankment faces to a visually stretched reservoir bed without changing crest MSL.
   * Pass null to use the engineering DEM again.
   */
  public setVisualGround(fn: ((x: number, z: number) => number | null) | null) {
    this.visualGroundFn = fn;
    this.buildDam();
  }

  private groundAt(x: number, z: number): number | null {
    const visual = this.visualGroundFn?.(x, z);
    if (visual !== null && visual !== undefined) return visual;
    const e = this.engine.getPresentBedElevation(x, z).elevation;
    // same lowered ground the terrain is drawn with below the dam, so the toe meets it
    return e == null ? e : displayGroundElevation(e, x, z);
  }

  /** Height markers at the check sections (shown in the dam view, hidden elsewhere to keep the scene clear). */
  public setHeightMarkersVisible(visible: boolean) {
    this.markersVisible = visible;
    for (const o of this.markerObjects) o.visible = visible;
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  /** Hide the box-gate furniture when the simulator GLB occupies the spillway. Bay math stays for release FX. */
  public setAssumedSpillwayFurnitureVisible(visible: boolean) {
    this.group.traverse((obj) => {
      const c = obj.userData?.component;
      if (c === 'spillway_pier' || c === 'spillway_gate' || c === 'spillway_bridge' || c === 'crest_utility') {
        obj.visible = visible;
      }
    });
  }

  public getGeometry(): DamGeometry {
    return this.damGeom;
  }

  public getSpillwayBays(): SpillwayBayGeom[] {
    return this.spillwayBays;
  }

  /** Lift the visual gate leaf. `openingPct` 0 = seated, 100 = full travel. */
  public setGateOpeningPct(id: string, openingPct: number) {
    const bay = this.spillwayBays.find((b) => b.id === id);
    if (!bay) return;
    const t = Math.min(100, Math.max(0, openingPct)) / 100;
    const liftM = t * bay.travel_m;
    bay.gate.position.y = bay.closedY + (this.sceneY(bay.crest_m + liftM) - this.sceneY(bay.crest_m));
  }

  public dispose() {
    while (this.group.children.length > 0) {
      const obj = this.group.children[0];
      this.group.remove(obj);
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach(m => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    }
  }
}
