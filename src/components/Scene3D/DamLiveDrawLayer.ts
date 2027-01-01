import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { elevationToSceneY, verticalDatumOf } from '../../utils/coordinates';

export interface DamLiveDrawOptions {
  waterLevel: number;
  mddl_m: number;
  frl_m: number;
  liveMcm: number;
  toFillMcm: number;
  /** WRD live storage percent. The wall mark follows this, not a guessed height. */
  livePercent?: number | null;
  /** Depth shown on the wall, m. From the API when it measures depth, otherwise today's WRD depth. */
  depthM?: number | null;
  depthSource?: string;
  /** WRD bulletin stamp, shown on the inner-wall captions. */
  observedAt?: string;
  /** Deepest bed, m MSL. Depth 0 on the inner-wall scale. */
  deepestBed_m: number;
  verticalExaggeration: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
}

/** Metre depth scale on the inner dam face. */
export class DamLiveDrawLayer {
  public group: THREE.Group;
  private data: ChapoliData;
  private options: DamLiveDrawOptions;
  private scaleGroup: THREE.Group | null = null;
  private marks: {
    tick: THREE.Mesh;
    label: THREE.Sprite;
    face: THREE.Vector3;
    wall: THREE.Vector3;
    dir: THREE.Vector3;
    major: boolean;
    station: number;
    depth: number;
    baseLen: number;
    baseThick: number;
    labelAspect: number;
  }[] = [];

  constructor(data: ChapoliData, options: DamLiveDrawOptions) {
    this.data = data;
    this.options = options;
    this.group = new THREE.Group();
    this.group.name = 'DamLiveDraw';
    this.rebuild();
  }

  public setState(opts: Partial<DamLiveDrawOptions>) {
    Object.assign(this.options, opts);
    this.rebuild();
  }

  public dispose() {
    this.clear();
  }

  /** Keep metre numbers at their close-up size and hide any that would overlap. */
  public updateScaleLabels(
    camera: THREE.Camera,
    viewW: number,
    viewH: number,
    obstacles: THREE.Sprite[] = [],
    occluders: { x: number; y: number; w: number; h: number }[] = [],
    enabled = true
  ) {
    if (!this.scaleGroup || viewW < 2 || viewH < 2) return;
    const nearScale = this.marks.some((mark) => camera.position.distanceTo(mark.wall) < 1400);
    this.scaleGroup.visible = enabled && nearScale;
    if (!this.scaleGroup.visible) return;
    this.fitScaleMarks(camera, viewW, viewH, occluders);
    const proj = camera.projectionMatrix.elements;
    const world = new THREE.Vector3();
    const boxOf = (sprite: THREE.Sprite) => {
      sprite.getWorldPosition(world);
      world.project(camera);
      if (world.z < -1 || world.z > 1) return null;
      const h = Math.abs(sprite.scale.y * proj[5] * viewH * 0.5);
      const w = Math.abs(sprite.scale.x * proj[0] * viewW * 0.5);
      const cx = (world.x * 0.5 + 0.5) * viewW;
      const cy = (-world.y * 0.5 + 0.5) * viewH;
      return {
        x: cx - sprite.center.x * w,
        y: cy - (1 - sprite.center.y) * h,
        w,
        h
      };
    };

    const placed: { x: number; y: number; w: number; h: number }[] = [...occluders];
    for (const sprite of obstacles) {
      if (!sprite.visible) continue;
      const box = boxOf(sprite);
      if (box) placed.push(box);
    }

    const markBoxes: { x: number; y: number; w: number; h: number }[] = [];
    for (const mark of this.marks) {
      if (mark.label.userData.scalePlaced === false) continue;
      const box = boxOf(mark.label);
      if (box) markBoxes.push(box);
    }
    const hits = (
      box: { x: number; y: number; w: number; h: number },
      others: { x: number; y: number; w: number; h: number }[]
    ) =>
      others.some(
        (other) =>
          box.x - 8 < other.x + other.w &&
          box.x + box.w + 8 > other.x &&
          box.y - 8 < other.y + other.h &&
          box.y + box.h + 8 > other.y
      );
    this.scaleGroup.traverse((obj) => {
      const sprite = obj as THREE.Sprite;
      if (!sprite.isSprite || sprite.userData.priority !== 3) return;
      const box = boxOf(sprite);
      const captionBox = box ?? {
        x: 0,
        y: 0,
        w: Math.abs(sprite.scale.x * proj[0] * viewW * 0.5),
        h: Math.abs(sprite.scale.y * proj[5] * viewH * 0.5)
      };
      const offscreen = !box || box.x < 6 || box.y < 6 || box.x + box.w > viewW - 6 || box.y + box.h > viewH - 6;
      if (!offscreen && box && !hits(box, [...placed, ...markBoxes])) {
        sprite.userData.scalePlaced = true;
        return;
      }
      // Keep the stamp on the dam. Do not lift it into the sky to dodge the title.
      sprite.userData.scalePlaced = false;
      sprite.visible = false;
    });

    const items: { sprite: THREE.Sprite; priority: number; x: number; y: number; w: number; h: number }[] = [];
    this.scaleGroup.traverse((obj) => {
      const sprite = obj as THREE.Sprite;
      if (!sprite.isSprite) return;
      if (
        (sprite.userData.scaleMark || sprite.userData.priority === 3) &&
        sprite.userData.scalePlaced === false
      ) {
        sprite.visible = false;
        return;
      }
      sprite.visible = true;
      const box = boxOf(sprite);
      if (!box || box.x < 4 || box.y < 4 || box.x + box.w > viewW - 4 || box.y + box.h > viewH - 4) {
        sprite.visible = false;
        return;
      }
      items.push({
        sprite,
        priority: Number(sprite.userData.priority ?? 1),
        ...box
      });
    });

    items.sort((a, b) => b.priority - a.priority || b.y - a.y);
    for (const item of items) {
      const pad = item.sprite.userData.scaleMark ? 1 : 10;
      const hit = !item.sprite.userData.scaleMark && placed.some(
        (box) =>
          item.x - pad < box.x + box.w &&
          item.x + item.w + pad > box.x &&
          item.y - pad < box.y + box.h &&
          item.y + item.h + pad > box.y
      );
      item.sprite.visible = !hit;
      if (!hit) placed.push(item);
    }
    for (const mark of this.marks) mark.tick.visible = mark.tick.userData.scaleShown === true;
  }

  /** Same height as the upstream dam face, including the basin stretch below the water. */
  private wallY(elev: number): number {
    return elevationToSceneY(
      elev,
      this.options.verticalExaggeration,
      verticalDatumOf(this.data.dem),
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null,
      1
    );
  }

  private clear() {
    if (this.scaleGroup) {
      this.group.remove(this.scaleGroup);
      this.scaleGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) {
          const spriteMat = mat as THREE.SpriteMaterial;
          spriteMat.map?.dispose();
          mat.dispose();
        }
      });
      this.scaleGroup = null;
    }
    this.marks = [];
  }

  /** Ticks and numbers stay on the dam face. Zoom changes only their screen size lock, not their place. */
  private fitScaleMarks(
    camera: THREE.Camera,
    viewW: number,
    viewH: number,
    occluders: { x: number; y: number; w: number; h: number }[]
  ) {
    const proj = camera.projectionMatrix.elements;
    const damGeometry = this.data.dam_geometry;
    if (!damGeometry) return;
    const pxPerScaleY = Math.abs(proj[5] * viewH * 0.5) || 1;
    let labelH = 30;
    const bed = this.options.deepestBed_m;
    const liveDepth =
      this.options.depthM != null && Number.isFinite(this.options.depthM)
        ? this.options.depthM
        : Math.max(0.1, this.options.waterLevel - bed);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();

    const blocked = (x: number, y: number, w: number, h: number) => {
      if (x < 6 || y < 6 || x + w > viewW - 6 || y + h > viewH - 6) return true;
      return occluders.some(
        (box) =>
          x < box.x + box.w + 8 &&
          x + w > box.x - 8 &&
          y < box.y + box.h + 8 &&
          y + h > box.y - 8
      );
    };

    const hideMark = (mark: (typeof this.marks)[number]) => {
      mark.label.visible = false;
      mark.label.userData.scalePlaced = false;
      mark.tick.userData.scaleShown = false;
      mark.tick.visible = false;
    };

    // Keep all three inner-face staffs visible, as in the close-up depth view.
    // Every metre is numbered. Shrink the numbers only when the metre gaps are tighter than the close-up size.
    {
      const pts: { depth: number; x: number; y: number }[] = [];
      for (const mark of this.marks) {
        if (mark.station !== 1) continue;
        const projected = new THREE.Vector3(mark.wall.x, this.wallY(bed + mark.depth), mark.wall.z).project(camera);
        if (projected.z < -1 || projected.z > 1) continue;
        pts.push({
          depth: mark.depth,
          x: (projected.x * 0.5 + 0.5) * viewW,
          y: (-projected.y * 0.5 + 0.5) * viewH
        });
      }
      pts.sort((left, right) => right.depth - left.depth);
      let gap = Infinity;
      for (let i = 1; i < pts.length; i++) {
        if (Math.abs(pts[i - 1].depth - pts[i].depth) < 0.6) continue;
        gap = Math.min(gap, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
      }
      if (Number.isFinite(gap)) labelH = Math.max(14, Math.min(30, gap - 2));
    }

    for (const mark of this.marks) {
      const elev = bed + mark.depth;
      if (elev > damGeometry.topOfDam_m + 0.05) {
        hideMark(mark);
        continue;
      }
      mark.face.set(mark.wall.x, this.wallY(elev), mark.wall.z);
      const ndc = mark.face.clone().project(camera);
      const sx = (ndc.x * 0.5 + 0.5) * viewW;
      const sy = (-ndc.y * 0.5 + 0.5) * viewH;
      if (ndc.z < -1 || ndc.z > 1 || sx < -20 || sx > viewW + 20 || sy < -20 || sy > viewH + 20) {
        hideMark(mark);
        continue;
      }

      mark.tick.userData.scaleShown = true;
      a.copy(mark.face).project(camera);
      b.copy(mark.face).add(mark.dir).project(camera);
      const projected = Math.hypot((b.x - a.x) * 0.5 * viewW, (b.y - a.y) * 0.5 * viewH);
      const dist = Math.max(1, camera.position.distanceTo(mark.face));
      const viewPxPerWorld = pxPerScaleY / dist;
      // End-on ticks project to almost nothing; keep their world length tied to the view scale.
      const pxPerWorld = projected > viewPxPerWorld * 0.35 ? projected : viewPxPerWorld;
      const tickPx = mark.major ? 34 : 20;
      const thickPx = mark.major ? 2 : 1.5;
      let worldLen = tickPx / pxPerWorld;
      const worldThick = thickPx / viewPxPerWorld;
      mark.tick.scale.set(worldLen / mark.baseLen, worldThick / mark.baseThick, 1);
      mark.tick.position.set(
        mark.face.x + mark.dir.x * worldLen * 0.5,
        mark.face.y,
        mark.face.z + mark.dir.z * worldLen * 0.5
      );
      mark.tick.updateMatrixWorld(true);
      const half = mark.baseLen * 0.5;
      const tipA = mark.tick.localToWorld(new THREE.Vector3(-half, 0, 0)).project(camera);
      const tipB = mark.tick.localToWorld(new THREE.Vector3(half, 0, 0)).project(camera);
      const drawnPx = Math.hypot((tipB.x - tipA.x) * 0.5 * viewW, (tipB.y - tipA.y) * 0.5 * viewH);
      if (drawnPx > 1) {
        const fix = tickPx / drawnPx;
        mark.tick.scale.x *= fix;
        worldLen *= fix;
        mark.tick.position.set(
          mark.face.x + mark.dir.x * worldLen * 0.5,
          mark.face.y,
          mark.face.z + mark.dir.z * worldLen * 0.5
        );
        mark.tick.updateMatrixWorld(true);
      }

      mark.label.scale.set((labelH * mark.labelAspect) / pxPerScaleY, labelH / pxPerScaleY, 1);
      const labelW = labelH * mark.labelAspect;
      const faceNdc = mark.face.clone().project(camera);
      const endA = mark.tick.localToWorld(new THREE.Vector3(half, 0, 0)).project(camera);
      const endB = mark.tick.localToWorld(new THREE.Vector3(-half, 0, 0)).project(camera);
      const mid = mark.face.clone().addScaledVector(mark.dir, worldLen * 0.5);
      const midNdc = mid.clone().project(camera);
      const facePx = (faceNdc.x * 0.5 + 0.5) * viewW;
      const tipAPx = (endA.x * 0.5 + 0.5) * viewW;
      const tipBPx = (endB.x * 0.5 + 0.5) * viewW;
      // The outer tip is whichever end sits farther from the wall point on screen.
      const outerPx = Math.abs(tipAPx - facePx) >= Math.abs(tipBPx - facePx) ? tipAPx : tipBPx;
      const outward = outerPx >= facePx ? 1 : -1;
      const midCy = (-midNdc.y * 0.5 + 0.5) * viewH;
      const gap = 8;
      const tickLeft = Math.min(tipAPx, tipBPx) - 4;
      const tickRight = Math.max(tipAPx, tipBPx) + 4;
      const candidates = [
        outerPx + outward * (gap + labelW * 0.5),
        facePx - outward * (gap + labelW * 0.5)
      ];
      let placed = false;
      for (const cx of candidates) {
        const ndcX = (cx / viewW) * 2 - 1;
        mark.label.position.set(ndcX, midNdc.y, midNdc.z).unproject(camera);
        placed = true;
        break;
      }
      mark.label.userData.scalePlaced = placed;
      mark.label.visible = placed;
    }

    const capH = 22;
    this.scaleGroup?.traverse((obj) => {
      const sprite = obj as THREE.Sprite;
      if (!sprite.isSprite || sprite.userData.priority !== 3) return;
      const aspect =
        Number(sprite.userData.captionAspect) || sprite.scale.x / Math.max(Math.abs(sprite.scale.y), 1e-6);
      sprite.userData.captionAspect = aspect;
      sprite.scale.set((capH * aspect) / pxPerScaleY, capH / pxPerScaleY, 1);
      const home = sprite.userData.damHome as THREE.Vector3 | undefined;
      if (home) {
        const screen = home.clone().project(camera);
        // Keep the live depth/date readout visibly above the staff in screen space.
        screen.y += (30 / viewH) * 2;
        sprite.position.copy(screen.unproject(camera));
      }
    });
  }

  private rebuild() {
    this.clear();
    const dg = this.data.dam_geometry;
    if (!dg) return;
    const cl = dg.centreline_local;
    if (!cl || cl.length < 2) return;

    this.scaleGroup = this.buildDepthScales(cl);
    this.group.add(this.scaleGroup);
  }

  /** Metre staff on the inner dam face: 0 at the deepest bed, rising to today's live depth. */
  private buildDepthScales(cl: [number, number][]): THREE.Group {
    const group = new THREE.Group();
    const damGeometry = this.data.dam_geometry;
    if (!damGeometry) return group;
    group.name = 'DamDepthScale';
    const bed = this.options.deepestBed_m;
    const liveDepth =
      this.options.depthM != null && Number.isFinite(this.options.depthM)
        ? this.options.depthM
        : Math.max(0, this.options.waterLevel - bed);
    // Keep a complete metre staff from the deepest bed to the dam crest.
    // The exact live-depth mark is added separately below.
    const topMark = Math.max(0, Math.ceil(damGeometry.topOfDam_m - bed));
    const stations = [0.24, 0.5, 0.7].map((t) => this.stationAt(cl, t));
    const stamp = this.captionStamp();
    const waterText = `${this.options.depthSource === 'NadiTwin' ? 'NadiTwin' : 'Estimated'} water depth ${liveDepth.toFixed(2)} m`;

    stations.forEach((st, index) => {
      const tx = -st.uz;
      const tz = st.ux;
      // Keep every number on the wall: the left-hand gauge reads inward, the others keep the tick left of the number.
      const labelSide = 1;
      const low = 0;

      for (let d = low; d <= topMark; d++) {
        const elev = bed + d;
        const face = this.facePoint(st, elev);
        const y = this.wallY(elev);
        const major = d % 5 === 0 || d === topMark || d === 0;
        const tickLen = major ? 11 : 7.5;
        const tick = new THREE.Mesh(
          new THREE.BoxGeometry(tickLen, major ? 0.55 : 0.38, 0.35),
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 1 })
        );
        tick.position.set(
          face.x + tx * labelSide * tickLen * 0.5,
          y,
          face.z + tz * labelSide * tickLen * 0.5
        );
        tick.rotation.y = Math.atan2(-tz, tx);
        tick.renderOrder = 18;
        group.add(tick);

        const label = this.scaleLabel(`${d} m`, false, 0.015);
        label.userData.priority = major ? 5 : 4;
        label.userData.scaleMark = true;
        const side = (tickLen + 8) * labelSide;
        label.position.set(face.x + tx * side, y, face.z + tz * side);
        group.add(label);
        this.marks.push({
          tick,
          label,
          face: new THREE.Vector3(face.x, y, face.z),
          wall: new THREE.Vector3(face.x, y, face.z),
          dir: new THREE.Vector3(tx * labelSide, 0, tz * labelSide),
          major,
          station: index,
          depth: d,
          baseLen: tickLen,
          baseThick: major ? 0.55 : 0.38,
          labelAspect: label.scale.x / label.scale.y
        });
      }

      if (liveDepth - topMark > 0.05) {
        const elev = bed + liveDepth;
        const face = this.facePoint(st, elev);
        const y = this.wallY(elev);
        const tickLen = 11;
        const tick = new THREE.Mesh(
          new THREE.BoxGeometry(tickLen, 0.55, 0.35),
          new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 1 })
        );
        tick.position.set(
          face.x + tx * labelSide * tickLen * 0.5,
          y,
          face.z + tz * labelSide * tickLen * 0.5
        );
        tick.rotation.y = Math.atan2(-tz, tx);
        tick.renderOrder = 18;
        group.add(tick);
        const label = this.scaleLabel(`${liveDepth.toFixed(2)} m`, false, 0.015);
        label.userData.priority = 6;
        label.userData.scaleMark = true;
        const side = (tickLen + 8) * labelSide;
        label.position.set(face.x + tx * side, y, face.z + tz * side);
        group.add(label);
        this.marks.push({
          tick,
          label,
          face: new THREE.Vector3(face.x, y, face.z),
          wall: new THREE.Vector3(face.x, y, face.z),
          dir: new THREE.Vector3(tx * labelSide, 0, tz * labelSide),
          major: true,
          station: index,
          depth: liveDepth,
          baseLen: tickLen,
          baseThick: 0.55,
          labelAspect: label.scale.x / label.scale.y
        });
      }

      const captionElev = damGeometry.topOfDam_m - 0.5;
      const captionFace = this.facePoint(st, captionElev);
      const stampText = [stamp.date, stamp.time].filter(Boolean).join(' ');
      const captionText = [stampText, waterText].filter(Boolean).join(' · ');
      const caption = this.scaleLabel(captionText, true, 0.022);
      caption.userData.priority = 3;
      caption.userData.captionAspect = caption.scale.x / caption.scale.y;
      const inward = 0;
      caption.position.set(
        captionFace.x - st.uz * inward,
        this.wallY(captionElev),
        captionFace.z + st.ux * inward
      );
      caption.userData.damHome = caption.position.clone();
      group.add(caption);
    });

    return group;
  }

  private captionStamp(): { date: string; time: string } {
    const raw = this.options.observedAt || '';
    const date = raw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    const time = raw.match(/(\d{1,2}:\d{2}\s*[AP]M)/i);
    return {
      date: date ? `${date[1].padStart(2, '0')}-${date[2].padStart(2, '0')}-${date[3]}` : '',
      time: time ? time[1].replace(/\s+/g, ' ').toUpperCase() : ''
    };
  }

  private stationAt(
    cl: [number, number][],
    t: number
  ): { x: number; z: number; ux: number; uz: number; found: number } {
    let total = 0;
    const seg: number[] = [];
    for (let i = 0; i < cl.length - 1; i++) {
      const len = Math.hypot(cl[i + 1][0] - cl[i][0], cl[i + 1][1] - cl[i][1]);
      seg.push(len);
      total += len;
    }
    const target = Math.min(1, Math.max(0, t)) * total;
    let remain = target;
    let i = 0;
    for (; i < seg.length; i++) {
      if (remain <= seg[i] || i === seg.length - 1) break;
      remain -= seg[i];
    }
    const u = seg[i] > 0 ? Math.min(1, remain / seg[i]) : 0;
    const x = cl[i][0] + (cl[i + 1][0] - cl[i][0]) * u;
    const z = cl[i][1] + (cl[i + 1][1] - cl[i][1]) * u;
    const tx = cl[i + 1][0] - cl[i][0];
    const tz = cl[i + 1][1] - cl[i][1];
    const tlen = Math.hypot(tx, tz) || 1;
    let ux = -tz / tlen;
    let uz = tx / tlen;
    if (ux * (0 - x) + uz * (0 - z) < 0) {
      ux = -ux;
      uz = -uz;
    }
    return { x, z, ux, uz, found: this.foundationAt(target) };
  }

  private foundationAt(chainage: number): number {
    const damGeometry = this.data.dam_geometry;
    if (!damGeometry) return this.options.deepestBed_m;
    const profile = damGeometry.foundationProfile;
    const fallback = damGeometry.foundationLevel_m ?? this.options.deepestBed_m;
    if (!profile?.length) return fallback;
    let best = profile[0][1];
    let bestD = Infinity;
    for (const [ch, elev] of profile) {
      const d = Math.abs(ch - chainage);
      if (d < bestD) {
        bestD = d;
        best = elev;
      }
    }
    return best;
  }

  /** Upstream face offset from the crest centreline, matching the profiled embankment. */
  private facePoint(
    st: { x: number; z: number; ux: number; uz: number; found: number },
    elev: number
  ): { x: number; z: number } {
    const damGeometry = this.data.dam_geometry;
    if (!damGeometry) return { x: st.x, z: st.z };
    const crest = damGeometry.topOfDam_m;
    const hw = Math.max(3.5, (damGeometry.crestWidth_m || 8) / 2);
    const slope = Math.max(2, Math.min(3, damGeometry.upstreamSlope || 2.5));
    const h = Math.max(0.5, crest - st.found);
    const usRun = Math.max(hw + slope * h, hw + 8);
    const t = Math.min(1, Math.max(0, (crest - elev) / Math.max(0.5, crest - st.found)));
    const d = hw + (usRun - hw) * t + 0.7;
    return { x: st.x + st.ux * d, z: st.z + st.uz * d };
  }

  private scaleLabel(text: string, live: boolean, worldH: number): THREE.Sprite {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const font = live ? '600 42px system-ui, Segoe UI, sans-serif' : '600 50px system-ui, Segoe UI, sans-serif';
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(text).width + (live ? 16 : 12));
    canvas.height = live ? 56 : 64;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = live ? 5 : 5;
    ctx.strokeStyle = 'rgba(28, 18, 12, 0.7)';
    ctx.strokeText(text, canvas.width / 2, canvas.height / 2 + 1);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false })
    );
    sprite.scale.set(worldH * (canvas.width / canvas.height), worldH, 1);
    sprite.renderOrder = 20;
    return sprite;
  }
}
