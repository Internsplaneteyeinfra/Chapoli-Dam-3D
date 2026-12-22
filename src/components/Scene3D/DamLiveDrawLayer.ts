import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { elevationToSceneY, verticalDatumOf } from '../../utils/coordinates';

export interface DamLiveDrawOptions {
  waterLevel: number;
  mddl_m: number;
  frl_m: number;
  liveMcm: number;
  toFillMcm: number;
  verticalExaggeration: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
}

/**
 * Drawable (live) water against the dam: a short upstream slab from MDDL up to today's
 * level, plus a faint empty band to FRL, so you can see how much can still be taken out.
 */
export class DamLiveDrawLayer {
  public group: THREE.Group;
  private data: ChapoliData;
  private options: DamLiveDrawOptions;
  private liveMesh: THREE.Mesh | null = null;
  private emptyMesh: THREE.Mesh | null = null;
  private label: THREE.Sprite | null = null;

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

  private sceneY(elev: number): number {
    return elevationToSceneY(
      elev,
      this.options.verticalExaggeration,
      verticalDatumOf(this.data.dem),
      this.options.waterRefLevel ?? null,
      this.options.basinExaggeration ?? null
    );
  }

  private clear() {
    if (this.liveMesh) {
      this.group.remove(this.liveMesh);
      this.liveMesh.geometry.dispose();
      (this.liveMesh.material as THREE.Material).dispose();
      this.liveMesh = null;
    }
    if (this.emptyMesh) {
      this.group.remove(this.emptyMesh);
      this.emptyMesh.geometry.dispose();
      (this.emptyMesh.material as THREE.Material).dispose();
      this.emptyMesh = null;
    }
    if (this.label) {
      this.group.remove(this.label);
      this.label.material.map?.dispose();
      this.label.material.dispose();
      this.label = null;
    }
  }

  private rebuild() {
    this.clear();
    const dg = this.data.dam_geometry;
    if (!dg) return;
    const cl = dg.centreline_local;
    if (!cl || cl.length < 2) return;

    const [nx, nz] = cl[0];
    const [sx, sz] = cl[cl.length - 1];
    const mx = (nx + sx) / 2;
    const mz = (nz + sz) / 2;
    const ax = sx - nx;
    const az = sz - nz;
    const len = Math.hypot(ax, az) || 1;
    let ux = -az / len;
    let uz = ax / len;
    if (ux * (0 - mx) + uz * (0 - mz) < 0) {
      ux = -ux;
      uz = -uz;
    }

    const crestHalf = Math.max(6, (dg.crestWidth_m || 8) * 0.5);
    const inset = crestHalf + 10;
    const thick = 16;
    const mddl = this.options.mddl_m;
    const frl = this.options.frl_m;
    const wl = Math.min(frl, Math.max(mddl, this.options.waterLevel));

    const yDead = this.sceneY(mddl);
    const yNow = this.sceneY(wl);
    const yFrl = this.sceneY(frl);

    if (yNow > yDead + 0.15) {
      this.liveMesh = this.slab(cl, ux, uz, inset, thick, yDead, yNow, 0x22d3ee, 0.52);
      this.group.add(this.liveMesh);
    }
    if (yFrl > yNow + 0.15) {
      this.emptyMesh = this.slab(cl, ux, uz, inset, thick, yNow, yFrl, 0xfbbf24, 0.22);
      this.group.add(this.emptyMesh);
    }

    const live = this.options.liveMcm;
    const fill = this.options.toFillMcm;
    const text =
      live > 0
        ? `Can draw ${live.toFixed(2)} Mcum  ·  to min ${mddl.toFixed(2)} m`
        : `Nothing left to draw  ·  at minimum ${mddl.toFixed(2)} m`;
    const sub = fill > 0 ? `Empty to FRL ${fill.toFixed(2)} Mcum` : 'At full supply';
    this.label = this.makeLabel(text, sub);
    const midY = yDead + (yNow - yDead) * 0.55;
    this.label.position.set(mx + ux * (inset + thick * 0.5), midY, mz + uz * (inset + thick * 0.5));
    this.group.add(this.label);
  }

  private slab(
    cl: [number, number][],
    ux: number,
    uz: number,
    inset: number,
    thick: number,
    y0: number,
    y1: number,
    color: number,
    opacity: number
  ): THREE.Mesh {
    const pos: number[] = [];
    const idx: number[] = [];
    const near = (p: [number, number]) => [p[0] + ux * inset, p[1] + uz * inset] as const;
    const far = (p: [number, number]) => [p[0] + ux * (inset + thick), p[1] + uz * (inset + thick)] as const;
    const pushBox = (
      a: readonly [number, number],
      b: readonly [number, number],
      c: readonly [number, number],
      d: readonly [number, number]
    ) => {
      const base = pos.length / 3;
      const corners = [a, b, c, d];
      for (const y of [y0, y1]) {
        for (const [x, z] of corners) pos.push(x, y, z);
      }
      const faces = [
        [0, 1, 5, 0, 5, 4],
        [1, 2, 6, 1, 6, 5],
        [2, 3, 7, 2, 7, 6],
        [3, 0, 4, 3, 4, 7],
        [4, 5, 6, 4, 6, 7],
        [0, 3, 2, 0, 2, 1]
      ];
      for (const f of faces) for (const i of f) idx.push(base + i);
    };
    for (let i = 0; i < cl.length - 1; i++) {
      const n0 = near(cl[i]);
      const n1 = near(cl[i + 1]);
      const f0 = far(cl[i]);
      const f1 = far(cl[i + 1]);
      pushBox(n0, n1, f1, f0);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.28,
      metalness: 0.08,
      transparent: true,
      opacity,
      emissive: color,
      emissiveIntensity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 6;
    mesh.name = 'DamLiveDrawSlab';
    return mesh;
  }

  private makeLabel(title: string, sub: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d')!;
    const f1 = '700 26px system-ui, Segoe UI, sans-serif';
    const f2 = '600 16px system-ui, Segoe UI, sans-serif';
    ctx.font = f1;
    const w1 = ctx.measureText(title).width;
    ctx.font = f2;
    const w2 = ctx.measureText(sub).width;
    canvas.width = Math.ceil(Math.max(w1, w2) + 36);
    canvas.height = 64;
    ctx.fillStyle = 'rgba(8, 22, 40, 0.82)';
    ctx.beginPath();
    ctx.roundRect(1, 1, canvas.width - 2, canvas.height - 2, 8);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#67e8f9';
    ctx.font = f1;
    ctx.fillText(title, canvas.width / 2, 28);
    ctx.fillStyle = '#fde68a';
    ctx.font = f2;
    ctx.fillText(sub, canvas.width / 2, 50);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: tex,
        depthTest: false,
        transparent: true,
        sizeAttenuation: false,
        opacity: 0.96
      })
    );
    const h = 0.034;
    sprite.scale.set(h * (canvas.width / canvas.height), h, 1);
    sprite.renderOrder = 40;
    return sprite;
  }
}
