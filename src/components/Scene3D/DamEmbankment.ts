import * as THREE from 'three';
import { ChapoliData, DamGeometry } from '../../types/reservoir';
import { elevationToSceneY, verticalDatumOf } from '../../utils/coordinates';
import { SedimentAnalysisEngine } from '../../utils/sedimentAnalysis';

export interface DamEmbankmentOptions {
  verticalExaggeration: number;
  visible: boolean;
  showAnnotations?: boolean;
  /** Water plane (m MSL) for hybrid basin transform; null = landscape only */
  waterRefLevel?: number | null;
  /** Underwater-only vertical scale (Pimpalgaon excavated basin) */
  basinExaggeration?: number | null;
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
  /** Optional scene-display ground (e.g. visually stretched bed); crest/engineering stay on real MSL. */
  private visualGroundFn: ((x: number, z: number) => number | null) | null = null;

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

  /** Same hills/bed transform as terrain (landscape above water, basin below). */
  private sceneY(elev: number): number {
    return elevationToSceneY(
      elev,
      this.options.verticalExaggeration,
      verticalDatumOf(this.data.dem),
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null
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
      kind === 'earth' ? [132, 108, 82] :
      kind === 'grass' ? [86, 118, 68] :
      kind === 'riprap' ? [110, 108, 102] :
      kind === 'asphalt' ? [58, 60, 64] :
      [168, 170, 172]; // mid-grey gravity dam concrete (dark streaks painted on top)
    ctx.fillStyle = `rgb(${base[0]},${base[1]},${base[2]})`;
    ctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, size, size);
    const count = kind === 'riprap' ? size * size * 0.55 : size * size * 0.35;
    for (let i = 0; i < count; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const y = (Math.sin(i * 78.233) * 43758.5453) % 1;
      const px = Math.abs(x) * size;
      const py = Math.abs(y) * size;
      const n = (Math.sin((px + py) * 0.37 + i) * 0.5 + 0.5);
      const a = kind === 'riprap' ? 0.42 : kind === 'concrete' ? 0.12 : 0.22;
      const shade = (n - 0.5) * (kind === 'riprap' ? 70 : kind === 'concrete' ? 22 : 48);
      ctx.fillStyle = `rgba(${Math.max(0, Math.min(255, base[0] + shade))},${Math.max(0, Math.min(255, base[1] + shade))},${Math.max(0, Math.min(255, base[2] + shade))},${a})`;
      const r = kind === 'riprap' ? 2.5 + n * 5 : kind === 'grass' ? 1.4 : 1.6;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      const g = Math.floor(110 + n * 70);
      bctx.fillStyle = `rgb(${g},${g},${g})`;
      bctx.beginPath();
      bctx.arc(px, py, r * (kind === 'riprap' ? 1.2 : 0.9), 0, Math.PI * 2);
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
   * Curved concrete gravity / overflow face (ASSUMED visual form from reference imagery).
   * Dominant dark-grey downstream spillway with construction panels, crest deck,
   * ASSUMED gated bays (~8 from visual count), and stilling basin.
   * Crest elev. 692.27 m MSL and OBSERVED height sections preserved.
   * Published catalogues often list earthfill — this mesh follows the concrete-face reference.
   */
  private buildProfiledDam() {
    const g = this.damGeom;
    const sy = (elev: number) => this.sceneY(elev);
    const crest = g.topOfDam_m;
    const hw = Math.max(5.5, g.crestWidth_m / 2);
    // Simple thick gravity section on OSM axis (ASSUMED slopes) — no invented bows
    const usSlope = Math.max(0.15, Math.min(0.4, g.upstreamSlope || 0.2));
    const dsSlope = Math.max(0.9, Math.min(1.4, g.downstreamSlope || 1.15));

    const engGround = (x: number, z: number) =>
      this.engine.getPresentBedElevation(x, z).elevation;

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

    let first = 0;
    while (first < stations.length - 2 && stations[first].h < 1.2) first++;
    let last = stations.length - 1;
    while (last > first + 1 && stations[last].h < 1.2) last--;
    const path = stations.slice(first, last + 1).filter((_, i, arr) =>
      i === 0 || i === arr.length - 1 || i % 2 === 0
    );
    if (path.length < 4) return;

    const FACE = 16; // dense DS face for panel UV continuity
    type Pt = { x: number; z: number; e: number; role: number };
    // role: 0 crest, 1 US face, 2 DS face, 3 toe apron
    type Ring = { ch: number; pts: Pt[]; ux: number; uz: number; dx: number; dz: number; h: number; found: number };
    const rings: Ring[] = [];

    for (const st of path) {
      const h = st.h;
      const usToeD = hw + usSlope * h;
      const dsToeD = hw + dsSlope * h;
      // Seat toes on engineering ground without valley-wide planes
      const seatToe = (nx: number, nz: number, dDesign: number, slope: number) => {
        let best = { x: st.x + nx * dDesign, z: st.z + nz * dDesign, e: st.found, d: dDesign };
        for (let d = hw + 1; d <= dDesign + 8; d += 0.5) {
          const x = st.x + nx * d;
          const z = st.z + nz * d;
          const plane = crest - (d - hw) / Math.max(slope, 0.05);
          const gE = engGround(x, z);
          if (gE === null) break;
          if (plane <= gE + 0.5) return { x, z, e: Math.min(gE, crest - 0.2), d };
          best = { x, z, e: Math.max(st.found, Math.min(plane, gE)), d };
        }
        return best;
      };
      const toeUp = seatToe(st.ux, st.uz, usToeD, usSlope);
      const toeDn = seatToe(-st.ux, -st.uz, dsToeD, dsSlope);

      const pts: Pt[] = [];
      // Upstream skirt + face (toe → crest)
      pts.push({ x: toeUp.x + st.ux * 2, z: toeUp.z + st.uz * 2, e: toeUp.e, role: 3 });
      for (let r = FACE; r >= 0; r--) {
        const t = r / FACE;
        const d = hw + (toeUp.d - hw) * t;
        const e = crest + (toeUp.e - crest) * t;
        pts.push({ x: st.x + st.ux * d, z: st.z + st.uz * d, e, role: 1 });
      }
      // Crest deck US → DS
      pts.push({ x: st.x + st.ux * hw * 0.2, z: st.z + st.uz * hw * 0.2, e: crest + 0.15, role: 0 });
      pts.push({ x: st.x - st.ux * hw, z: st.z - st.uz * hw, e: crest + 0.15, role: 0 });
      // Downstream gravity face (crest → narrow toe) — steep taper like the reference
      for (let r = 1; r <= FACE; r++) {
        const t = r / FACE;
        const d = hw + (toeDn.d - hw) * t;
        const e = crest + (toeDn.e - crest) * t;
        pts.push({
          x: st.x - st.ux * d,
          z: st.z - st.uz * d,
          e,
          role: 2
        });
      }
      pts.push({
        x: toeDn.x - st.ux * 4,
        z: toeDn.z - st.uz * 4,
        e: toeDn.e,
        role: 3
      });
      rings.push({
        ch: st.ch, pts, ux: st.ux, uz: st.uz,
        dx: -st.ux, dz: -st.uz, h, found: st.found
      });
    }

    const iCrestUS = 1 + FACE;
    const iCrestDS = iCrestUS + 1;
    const iDsStart = iCrestDS;

    const concreteFace = [0.62, 0.63, 0.64];
    const concreteCrest = [0.72, 0.72, 0.73];
    const concreteUS = [0.66, 0.67, 0.68];
    const concreteToe = [0.48, 0.49, 0.50];
    const roleColor = (role: number) => {
      if (role === 0) return concreteCrest;
      if (role === 1) return concreteUS;
      if (role === 3) return concreteToe;
      return concreteFace;
    };

    const buildStrip = (rowFrom: number, rowCount: number) => {
      const V: number[] = [];
      const C: number[] = [];
      const UV: number[] = [];
      const I: number[] = [];
      for (let si = 0; si < rings.length; si++) {
        const ring = rings[si];
        const base = V.length / 3;
        for (let r = 0; r < rowCount; r++) {
          const pt = ring.pts[rowFrom + r];
          const col = roleColor(pt.role);
          const yOff = pt.role === 0 ? 0.2 : 0;
          V.push(pt.x, sy(pt.e) + yOff, pt.z);
          // Vertical streak darkening down the face (reference look)
          const streak = pt.role === 2
            ? 0.72 + 0.28 * Math.sin(ring.ch * 0.11) * Math.sin(ring.ch * 0.03)
            : 1;
          const shade = streak * (1 - (pt.role === 2 ? r / Math.max(1, rowCount - 1) * 0.18 : 0));
          C.push(col[0] * shade, col[1] * shade, col[2] * shade);
          // UVs oriented so texture streaks run down the face
          UV.push(ring.ch * 0.05, r / Math.max(1, rowCount - 1));
        }
        if (si > 0) {
          const a0 = base - rowCount;
          const b0 = base;
          for (let r = 0; r < rowCount - 1; r++) {
            I.push(a0 + r, a0 + r + 1, b0 + r, b0 + r, a0 + r + 1, b0 + r + 1);
          }
        }
      }
      return { V, C, UV, I };
    };

    const usRows = iCrestUS + 1;
    const dsRows = rings[0].pts.length - iDsStart;
    const usStrip = buildStrip(0, usRows);
    const crestStrip = buildStrip(iCrestUS, 2);
    const dsStrip = buildStrip(iDsStart, dsRows);

    const capV: number[] = [];
    const capC: number[] = [];
    const capUV: number[] = [];
    const capI: number[] = [];
    const addCap = (ring: Ring, reverse: boolean) => {
      const n = ring.pts.length;
      let cx = 0; let cz = 0; let ce = 0;
      for (const p of ring.pts) { cx += p.x; cz += p.z; ce += p.e; }
      cx /= n; cz /= n; ce /= n;
      const cIdx = capV.length / 3;
      capV.push(cx, sy(ce - 0.5), cz);
      capC.push(0.4, 0.4, 0.41);
      capUV.push(0, 0);
      const base = capV.length / 3;
      for (let p = 0; p < n; p++) {
        const pt = ring.pts[p];
        const col = roleColor(pt.role);
        capV.push(pt.x, sy(pt.e), pt.z);
        capC.push(col[0], col[1], col[2]);
        capUV.push(p * 0.08, 1);
      }
      for (let p = 0; p < n - 1; p++) {
        if (reverse) capI.push(cIdx, base + p + 1, base + p);
        else capI.push(cIdx, base + p, base + p + 1);
      }
    };
    addCap(rings[0], true);
    addCap(rings[rings.length - 1], false);

    const faceTex = this.makeDamTexture('concrete', 512);
    const crestTex = this.makeDamTexture('concrete', 256);
    // Tall repeat in V so vertical streaks dominate the gravity face
    faceTex.map.repeat.set(22, 8);
    faceTex.bump.repeat.set(22, 8);
    crestTex.map.repeat.set(16, 1.5);
    crestTex.bump.repeat.set(16, 1.5);

    const mk = (
      V: number[], C: number[], UV: number[], I: number[],
      component: string, roughness: number,
      tex: { map: THREE.Texture; bump: THREE.Texture } | null,
      bumpScale: number,
      physical = false
    ) => {
      if (!I.length || V.length < 9) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(C), 3));
      if (UV.length) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(UV), 2));
      geo.setIndex(I);
      geo.computeVertexNormals();
      const mat = physical
        ? new THREE.MeshPhysicalMaterial({
            map: tex?.map,
            bumpMap: tex?.bump,
            bumpScale,
            vertexColors: true,
            color: 0xffffff,
            roughness,
            metalness: 0,
            clearcoat: 0.04,
            clearcoatRoughness: 0.7,
            side: THREE.DoubleSide
          })
        : new THREE.MeshStandardMaterial({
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

    this.upstreamMesh = mk(usStrip.V, usStrip.C, usStrip.UV, usStrip.I, 'upstream_face', 0.86, crestTex, 0.35);
    this.downstreamMesh = mk(dsStrip.V, dsStrip.C, dsStrip.UV, dsStrip.I, 'downstream_spillway_face', 0.78, faceTex, 0.7, true);
    this.crestMesh = mk(crestStrip.V, crestStrip.C, crestStrip.UV, crestStrip.I, 'crest_deck', 0.72, crestTex, 0.2);
    mk(capV, capC, capUV, capI, 'abutment_cap', 0.88, crestTex, 0.3);

    // --- Crest parapet tubes ---
    const parapetUS: THREE.Vector3[] = [];
    const parapetDS: THREE.Vector3[] = [];
    for (const ring of rings) {
      const us = ring.pts[iCrestUS];
      const ds = ring.pts[iCrestDS];
      parapetUS.push(new THREE.Vector3(us.x, sy(us.e) + 1.1, us.z));
      parapetDS.push(new THREE.Vector3(ds.x, sy(ds.e) + 1.1, ds.z));
    }
    const parapetMat = new THREE.MeshStandardMaterial({ color: 0x9a9ca0, roughness: 0.7, metalness: 0.05 });
    for (const pts of [parapetUS, parapetDS]) {
      if (pts.length < 3) continue;
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), Math.max(24, pts.length), 0.35, 5, false),
        parapetMat
      );
      tube.castShadow = true;
      tube.userData = { isDam: true, component: 'crest_parapet' };
      this.group.add(tube);
    }

    // --- ASSUMED gated spillway bays on crest (visual reference ~8–10; using 8) ---
    const spill = g.spillway;
    if (spill && spill.gates > 0) {
      const gateN = Math.max(4, Math.min(10, spill.gates));
      const pierW = spill.pierWidth_m || 2.4;
      const fromCh = spill.chainageFrom_m;
      const toCh = spill.chainageTo_m;
      const span = Math.max(40, toCh - fromCh);
      const clear = Math.max(5, (span - pierW * (gateN + 1)) / gateN);
      const spillCrest = spill.crest_m || crest - 5.5;
      const gateH = Math.min(7.5, Math.max(3.5, crest - spillCrest));

      const concreteMat = new THREE.MeshPhysicalMaterial({
        map: crestTex.map,
        bumpMap: crestTex.bump,
        bumpScale: 0.25,
        color: 0xd0d2d6,
        roughness: 0.68,
        metalness: 0,
        clearcoat: 0.08,
        clearcoatRoughness: 0.55
      });
      const gateMat = new THREE.MeshStandardMaterial({ color: 0x3a4550, roughness: 0.38, metalness: 0.45 });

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
        const ring = ringAt(ch);
        const pierH = gateH + 2.8;
        const depth = hw * 2 + 3;
        const pier = new THREE.Mesh(new THREE.BoxGeometry(pierW * 0.9, pierH, depth), concreteMat);
        pier.position.set(
          (ring.pts[iCrestUS].x + ring.pts[iCrestDS].x) * 0.5,
          sy(spillCrest + pierH / 2),
          (ring.pts[iCrestUS].z + ring.pts[iCrestDS].z) * 0.5
        );
        // Orient pier along crest (ASSUMED alignment)
        pier.rotation.y = Math.atan2(ring.ux, ring.uz) + Math.PI / 2;
        pier.castShadow = true;
        pier.receiveShadow = true;
        pier.userData = { isDam: true, component: 'spillway_pier', provenance: 'ASSUMED' };
        this.group.add(pier);

        if (i < gateN) {
          const gCh = ch + pierW * 0.5 + clear * 0.5;
          const gr = ringAt(gCh);
          const gate = new THREE.Mesh(new THREE.BoxGeometry(clear * 0.85, gateH * 0.78, 0.55), gateMat);
          gate.position.set(
            (gr.pts[iCrestUS].x + gr.pts[iCrestDS].x) * 0.5 + gr.ux * 1.2,
            sy(spillCrest + gateH * 0.45),
            (gr.pts[iCrestUS].z + gr.pts[iCrestDS].z) * 0.5 + gr.uz * 1.2
          );
          gate.rotation.y = Math.atan2(gr.ux, gr.uz) + Math.PI / 2;
          gate.castShadow = true;
          gate.userData = { isDam: true, component: 'spillway_gate', provenance: 'ASSUMED' };
          this.group.add(gate);
        }
      }

      // Operating bridge over gates
      const midCh = (fromCh + toCh) / 2;
      const midR = ringAt(midCh);
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(span + 4, 0.85, 3.5), concreteMat);
      bridge.position.set(
        (midR.pts[iCrestUS].x + midR.pts[iCrestDS].x) * 0.5 + midR.dx * 0.5,
        sy(spillCrest + gateH + 2.2),
        (midR.pts[iCrestUS].z + midR.pts[iCrestDS].z) * 0.5 + midR.dz * 0.5
      );
      bridge.rotation.y = Math.atan2(midR.ux, midR.uz) + Math.PI / 2;
      bridge.castShadow = true;
      bridge.userData = { isDam: true, component: 'spillway_bridge', provenance: 'ASSUMED' };
      this.group.add(bridge);

      // Downstream stilling / discharge pool under the spillway (ASSUMED layout from reference)
      const stillLen = Math.max(28, Math.min(48, spill.stillingLength_m || 36));
      const stillW = Math.min(90, Math.max(48, span * 0.28));
      const toeMid = midR.pts[midR.pts.length - 2];
      const stillY = toeMid.e + 0.25;
      const yaw = Math.atan2(midR.ux, midR.uz) + Math.PI / 2;
      const still = new THREE.Mesh(new THREE.BoxGeometry(stillW, 1.15, stillLen), concreteMat);
      still.position.set(
        toeMid.x + midR.dx * (stillLen * 0.42),
        sy(stillY),
        toeMid.z + midR.dz * (stillLen * 0.42)
      );
      still.rotation.y = yaw;
      still.receiveShadow = true;
      still.userData = { isDam: true, component: 'stilling_basin', provenance: 'ASSUMED' };
      this.group.add(still);
      this.spillwayMesh = still;

      const waterMat = new THREE.MeshPhysicalMaterial({
        color: 0x1d6fa8, roughness: 0.08, metalness: 0.05,
        transparent: true, opacity: 0.72, transmission: 0.15, thickness: 1.2
      });
      const stillWater = new THREE.Mesh(new THREE.BoxGeometry(stillW * 0.9, 0.55, stillLen * 0.82), waterMat);
      stillWater.position.copy(still.position);
      stillWater.position.y = sy(stillY + 0.95);
      stillWater.rotation.copy(still.rotation);
      stillWater.userData = { isDam: true, component: 'stilling_water' };
      this.group.add(stillWater);

      // Soft foam / turbulence near the toe (not solid cubes)
      const foamMat = new THREE.MeshStandardMaterial({
        color: 0xe8f4ff, roughness: 1, metalness: 0, transparent: true, opacity: 0.45, depthWrite: false
      });
      for (let f = 0; f < 5; f++) {
        const foam = new THREE.Mesh(new THREE.SphereGeometry(2.2 + f * 0.4, 10, 8), foamMat);
        foam.scale.set(1.6, 0.35, 1.2);
        foam.position.set(
          toeMid.x + midR.dx * (8 + f * 3.5) + midR.ux * ((f % 3) - 1) * 4,
          sy(stillY + 1.35),
          toeMid.z + midR.dz * (8 + f * 3.5) + midR.uz * ((f % 3) - 1) * 4
        );
        foam.userData = { isDam: true, component: 'outlet_foam', provenance: 'ASSUMED' };
        this.group.add(foam);
      }

      // Left-bank drainage chute (ASSUMED from reference visual)
      const leftR = ringAt(rings[Math.floor(rings.length * 0.12)].ch);
      const chute = new THREE.Mesh(new THREE.BoxGeometry(4.5, 1.2, leftR.h * dsSlope + 20), concreteMat);
      chute.position.set(
        leftR.pts[iCrestDS].x + leftR.dx * ((leftR.h * dsSlope) * 0.45 + 8),
        sy(crest - leftR.h * 0.35),
        leftR.pts[iCrestDS].z + leftR.dz * ((leftR.h * dsSlope) * 0.45 + 8)
      );
      chute.rotation.y = Math.atan2(leftR.ux, leftR.uz) + Math.PI / 2;
      chute.rotation.x = -0.35;
      chute.castShadow = true;
      chute.userData = { isDam: true, component: 'left_drainage_chute', provenance: 'ASSUMED' };
      this.group.add(chute);

      // Three white maintenance buildings on crest (ASSUMED from reference)
      const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf5f6f7, roughness: 0.78, metalness: 0.02 });
      for (const t of [0.08, 0.55, 0.92]) {
        const er = ringAt(fromCh + (toCh - fromCh) * t);
        const bx = (er.pts[iCrestUS].x + er.pts[iCrestDS].x) * 0.5 + er.ux * 1.5;
        const bz = (er.pts[iCrestUS].z + er.pts[iCrestDS].z) * 0.5 + er.uz * 1.5;
        const house = new THREE.Mesh(new THREE.BoxGeometry(8, 3.4, 6), whiteMat);
        house.position.set(bx, sy(crest) + 2.1, bz);
        house.rotation.y = Math.atan2(er.ux, er.uz) + Math.PI / 2;
        house.castShadow = true;
        house.userData = { isDam: true, component: 'crest_utility', provenance: 'ASSUMED' };
        this.group.add(house);
      }
    }

    const mid = rings[Math.floor(rings.length / 2)];
    const nameSprite = this.titleLabel(g.name || 'Pimpalgaon Joga Dam');
    nameSprite.position.set(
      mid.pts[iCrestDS].x + mid.dx * 14,
      sy(crest) + 32,
      mid.pts[iCrestDS].z + mid.dz * 14
    );
    this.group.add(nameSprite);

    this.markerObjects = [];
    const sections = g.heightSections ?? [];
    sections.forEach((sec, si) => {
      let best = rings[0];
      let bestD = Infinity;
      for (const r of rings) {
        const d = Math.abs(r.ch - sec.chainage_m);
        if (d < bestD) { bestD = d; best = r; }
      }
      const refH = g.documentedHeight_m ?? 28.6;
      const ok = Math.abs(sec.height_m - refH) <= 1.5 || sec.height_m < refH - 5;
      const color = ok ? 0xfbbf24 : 0x7dd3fc;
      const localH = Math.max(2.5, sec.height_m);
      const out = hw + dsSlope * localH + 28;
      const px = best.pts[iCrestDS].x + best.dx * out;
      const pz = best.pts[iCrestDS].z + best.dz * out;
      const mat = new THREE.LineBasicMaterial({ color, depthTest: true, transparent: true, opacity: 0.8 });
      const bar = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(px, sy(sec.foundation_m), pz),
        new THREE.Vector3(px, sy(sec.crest_m), pz)
      ]), mat);
      bar.renderOrder = 28;
      this.group.add(bar);
      this.markerObjects.push(bar);
      const txx = -best.dz;
      const tzz = best.dx;
      for (const e of [sec.foundation_m, sec.crest_m]) {
        const tick = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(px - txx * 8, sy(e), pz - tzz * 8),
          new THREE.Vector3(px + txx * 8, sy(e), pz + tzz * 8)
        ]), mat);
        tick.renderOrder = 28;
        this.group.add(tick);
        this.markerObjects.push(tick);
      }
      const shortName = sec.name.replace(/\s*section\s*/i, '').trim() || sec.name;
      const label = this.heightLabel(`${sec.height_m.toFixed(2)} m`, shortName, true);
      label.position.set(px, sy((sec.foundation_m + sec.crest_m) / 2) + 6 + si * 2, pz);
      this.group.add(label);
      this.markerObjects.push(label);
    });
    for (const o of this.markerObjects) o.visible = this.markersVisible;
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
    const h = 0.032;
    sprite.scale.set(h * (canvas.width / canvas.height), h, 1);
    sprite.renderOrder = 32;
    sprite.userData = { isDam: true, component: 'dam_name' };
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
    return this.engine.getPresentBedElevation(x, z).elevation;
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

  public getGeometry(): DamGeometry {
    return this.damGeom;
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
