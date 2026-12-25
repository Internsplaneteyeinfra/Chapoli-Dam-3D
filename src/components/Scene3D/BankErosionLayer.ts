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
 * JalNetra bank-erosion GroundOverlay laid flat just above the live water plane.
 * Drawn without depth test so the hotspot colours stay solid over water and banks.
 */
export class BankErosionLayer {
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

  constructor(data: ChapoliData) {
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
      ) + 2.5
    );
  }

  private updateHeight(): void {
    if (this.mesh) this.mesh.position.y = this.planeY();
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

    const geom = new THREE.BufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([nw[0], 0, nw[1], ne[0], 0, ne[1], sw[0], 0, sw[1], se[0], 0, se[1]], 3)
    );
    geom.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0, 0, 1, 0], 2));
    geom.setIndex([0, 2, 1, 1, 2, 3]);
    geom.computeBoundingSphere();

    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = 'BankErosionOverlay';
    mesh.renderOrder = 30;
    mesh.frustumCulled = false;
    mesh.position.y = this.planeY();
    mesh.userData.isBankErosion = true;
    this.mesh = mesh;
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
