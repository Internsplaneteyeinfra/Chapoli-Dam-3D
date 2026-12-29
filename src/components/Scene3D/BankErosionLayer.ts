import * as THREE from 'three';
import { ChapoliData } from '../../types/reservoir';
import { GeoTransform, elevationToSceneY, verticalDatumOf } from '../../utils/coordinates';
import { BankErosionCategory, BankErosionPayload, categoryForRgb } from '../../utils/bankErosion';

export interface BankErosionHit {
  category: BankErosionCategory;
  lon: number;
  lat: number;
}

/**
 * JalNetra bank-erosion GroundOverlay draped on whatever is on top: the live water or the ground.
 * It is depth-tested, so hills and trees in front of it stay in front.
 */
/** Grid fine enough (about 25 m) for the overlay to follow banks and hill slopes. */
const COLS = 320;
const ROWS = 340;
const LIFT = 2.5;

export class BankErosionLayer {
  private ground: (x: number, z: number) => number | null;
  private drapedFor = '';
  readonly group = new THREE.Group();
  private data: ChapoliData;
  private geo: GeoTransform;
  private payload: BankErosionPayload | null = null;
  private mesh: THREE.Mesh | null = null;
  private tex: THREE.Texture | null = null;
  private pixels: ImageData | null = null;
  private verticalExaggeration = 4;
  private waterRef: number | null = null;
  private basinEx: number | null = null;
  private waterLevelM: number | null = null;
  private loadToken = 0;

  constructor(data: ChapoliData, ground: (x: number, z: number) => number | null) {
    this.ground = ground;
    this.data = data;
    this.geo = new GeoTransform(data.origin);
    this.group.name = 'BankErosionLayer';
    this.group.visible = false;
  }

  setSceneTransform(opts: {
    verticalExaggeration: number;
    waterRefLevel: number | null;
    basinExaggeration: number | null;
    waterLevelM?: number | null;
  }): void {
    this.verticalExaggeration = opts.verticalExaggeration;
    this.waterRef = opts.waterRefLevel;
    this.basinEx = opts.basinExaggeration;
    if (opts.waterLevelM != null) this.waterLevelM = opts.waterLevelM;
    this.updateHeight();
  }

  setPayload(payload: BankErosionPayload | null): void {
    if (payload === this.payload) return;
    this.payload = payload;
    this.clear();
    if (payload) this.build(payload);
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  pick(raycaster: THREE.Raycaster): BankErosionHit | null {
    if (!this.group.visible || !this.mesh || !this.pixels || !this.payload) return null;
    const hit = raycaster.intersectObject(this.mesh, false)[0];
    if (!hit?.uv) return null;
    const { width, height, data } = this.pixels;
    const px = Math.min(width - 1, Math.max(0, Math.floor(hit.uv.x * width)));
    const py = Math.min(height - 1, Math.max(0, Math.floor((1 - hit.uv.y) * height)));
    const i = (py * width + px) * 4;
    if (data[i + 3] < 40) return null;
    const category = categoryForRgb(this.payload.categories, data[i], data[i + 1], data[i + 2]);
    if (!category) return null;
    const [lon, lat] = this.geo.localToWGS84(hit.point.x, hit.point.z);
    return { category, lon, lat };
  }

  dispose(): void {
    this.clear();
    this.group.clear();
  }

  private planeY(): number {
    const msl = this.waterLevelM ?? this.data.baseline_specs.frl_m;
    return (
      elevationToSceneY(
        msl,
        this.verticalExaggeration,
        verticalDatumOf(this.data.dem),
        this.waterRef,
        this.basinEx
      ) + LIFT
    );
  }

  private updateHeight(): void {
    if (!this.mesh) return;
    const water = this.planeY();
    const key = `${water}|${this.verticalExaggeration}|${this.basinEx}|${this.waterRef}`;
    if (key === this.drapedFor) return;
    this.drapedFor = key;
    const pos = this.mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const ground = this.ground(pos.getX(i), pos.getZ(i));
      pos.setY(i, ground == null ? water : Math.max(water, ground + LIFT));
    }
    pos.needsUpdate = true;
    this.mesh.geometry.computeBoundingSphere();
  }

  private lonLatToLocal(lon: number, lat: number): [number, number] {
    const [e, n] = this.geo.wgs84ToUTM(lon, lat);
    return this.geo.utmToLocal(e, n);
  }

  private clear(): void {
    this.loadToken++;
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      (this.mesh.material as THREE.Material).dispose();
      this.mesh = null;
    }
    this.tex?.dispose();
    this.tex = null;
    this.pixels = null;
  }

  private build(payload: BankErosionPayload): void {
    const { north, south, east, west, imageUrl } = payload.overlay;
    const nw = this.lonLatToLocal(west, north);
    const ne = this.lonLatToLocal(east, north);
    const sw = this.lonLatToLocal(west, south);
    const se = this.lonLatToLocal(east, south);

    // Bilinear grid between the overlay's four corners
    const positions = new Float32Array((COLS + 1) * (ROWS + 1) * 3);
    const uvs = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
    const index: number[] = [];
    for (let r = 0; r <= ROWS; r++) {
      const v = r / ROWS;
      for (let c = 0; c <= COLS; c++) {
        const u = c / COLS;
        const i = r * (COLS + 1) + c;
        positions[i * 3] = (nw[0] * (1 - u) + ne[0] * u) * (1 - v) + (sw[0] * (1 - u) + se[0] * u) * v;
        positions[i * 3 + 2] = (nw[1] * (1 - u) + ne[1] * u) * (1 - v) + (sw[1] * (1 - u) + se[1] * u) * v;
        uvs[i * 2] = u;
        uvs[i * 2 + 1] = 1 - v;
        if (r < ROWS && c < COLS) {
          const below = i + COLS + 1;
          index.push(i, below, i + 1, i + 1, below, below + 1);
        }
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(index);

    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      toneMapped: false
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = 'BankErosionOverlay';
    mesh.renderOrder = 10; // above water and map lines, below the labels
    mesh.frustumCulled = false;
    mesh.userData.isBankErosion = true;
    this.mesh = mesh;
    this.drapedFor = '';
    this.updateHeight();
    this.group.add(mesh);

    const token = this.loadToken;
    const img = new Image();
    img.onload = () => {
      if (token !== this.loadToken) return;
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0);
      this.pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      this.tex = tex;
      mat.map = tex;
      mat.opacity = 1;
      mat.alphaTest = 0.15;
      mat.needsUpdate = true;
    };
    img.src = imageUrl;
  }
}
