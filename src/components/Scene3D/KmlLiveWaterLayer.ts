import * as THREE from 'three';
import type { LiveWaterOverlay } from '../../types/liveWater';
import { elevationToSceneY } from '../../utils/coordinates';
import {
  PermanentWaterLayer,
  createRippleNormalMap,
  FLOW_SPEED,
  RIPPLE_REPEAT
} from './PermanentWaterLayer';

export interface KmlLiveWaterOptions {
  waterLevel: number;
  verticalExaggeration: number;
  verticalDatum: number;
  waterRefLevel?: number | null;
  basinExaggeration?: number | null;
  visible?: boolean;
  opacity?: number;
}

/** Mid lake blue — a step darker than the previous pale surface. */
const WATER_TINT = { r: 14, g: 116, b: 180 }; // #0e74b4

/**
 * Sentinel-2 MNDWI live-water GroundOverlay: wet mask at the live water plane,
 * shaded and rippled like PermanentWaterLayer (Depth).
 */
export class KmlLiveWaterLayer {
  public group: THREE.Group;
  private payload: LiveWaterOverlay;
  private options: Required<KmlLiveWaterOptions>;
  private mesh: THREE.Mesh | null = null;
  private mat: THREE.MeshStandardMaterial | null = null;
  private tex: THREE.Texture | null = null;
  private rippleMap: THREE.DataTexture;
  private usesLiveShore = false;

  constructor(payload: LiveWaterOverlay, options: KmlLiveWaterOptions) {
    this.payload = payload;
    this.options = {
      waterRefLevel: null,
      basinExaggeration: null,
      visible: true,
      opacity: 0.88,
      ...options
    };
    this.group = new THREE.Group();
    this.group.name = 'KmlLiveWater';
    this.rippleMap = createRippleNormalMap();
    const b = payload.bbox.local;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    // Same ripple wavelength as Depth (~800 m → RIPPLE_REPEAT), but cap so the
    // 8 km lake does not read as a noise grid from the dam camera.
    const rippleTiles = Math.min(48, Math.max(RIPPLE_REPEAT, Math.round(RIPPLE_REPEAT * (span / 800))));
    this.rippleMap.repeat.set(rippleTiles, rippleTiles);
    this.build();
    this.group.visible = this.options.visible !== false;
  }

  private sceneY(): number {
    const b = this.payload.bbox.local;
    const cx = (b.minX + b.maxX) * 0.5;
    const cz = (b.minZ + b.maxZ) * 0.5;
    return elevationToSceneY(
      this.options.waterLevel,
      this.options.verticalExaggeration,
      this.options.verticalDatum,
      this.options.waterRefLevel,
      this.options.basinExaggeration,
      cx,
      cz
    );
  }

  /** Black land → alpha 0; wet pixels → pale lake blue matching Depth’s shallow shade. */
  private tintMask(src: THREE.Texture): THREE.CanvasTexture {
    const img = src.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap;
    const w = (img as HTMLImageElement).width;
    const h = (img as HTMLImageElement).height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img as CanvasImageSource, 0, 0);
    const id = ctx.getImageData(0, 0, w, h);
    const d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.22 + d[i + 1] * 0.48 + d[i + 2] * 0.3;
      d[i] = WATER_TINT.r;
      d[i + 1] = WATER_TINT.g;
      d[i + 2] = WATER_TINT.b;
      d[i + 3] = lum < 18 ? 0 : 255;
    }
    ctx.putImageData(id, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  private build() {
    const b = this.payload.bbox.local;
    const y = this.sceneY();
    const pos = new Float32Array([
      b.minX, y, b.minZ,
      b.maxX, y, b.minZ,
      b.minX, y, b.maxZ,
      b.maxX, y, b.maxZ
    ]);
    const uv = new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    geo.computeVertexNormals();

    this.mat = new THREE.MeshStandardMaterial({
      color: 0x0e74b4,
      roughness: 0.34,
      metalness: 0.08,
      normalMap: this.rippleMap,
      normalScale: new THREE.Vector2(0.28, 0.28),
      emissive: 0x075985,
      emissiveIntensity: 0.16,
      transparent: true,
      opacity: this.options.opacity,
      alphaTest: 0.08,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.name = 'KmlLiveWaterSurface';
    this.mesh.renderOrder = 5;
    this.mesh.frustumCulled = false;
    this.mesh.userData = { isWater: true, elevation: this.options.waterLevel };
    this.group.add(this.mesh);

    new THREE.TextureLoader().load(this.payload.imageUrl, (raw) => {
      const tinted = this.tintMask(raw);
      raw.dispose();
      this.tex = tinted;
      if (this.mat) {
        this.mat.map = tinted;
        this.mat.emissiveMap = tinted;
        this.mat.needsUpdate = true;
      }
    });
  }

  private rebuildHeights() {
    if (!this.mesh || this.usesLiveShore) return;
    const y = this.sceneY();
    const p = this.mesh.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setY(i, y);
    p.needsUpdate = true;
  }

  /** Same DEM flood lid as Depth / live storage — shoreline and height match. */
  public alignToLiveWater(layer: PermanentWaterLayer) {
    if (!this.mesh) return;
    const src = layer.getSurfaceGeometry();
    if (!src.getAttribute('position') || src.getAttribute('position').count === 0) return;
    this.mesh.geometry.dispose();
    this.mesh.geometry = src.clone();
    this.usesLiveShore = true;
    if (this.mat) {
      this.mat.map = null;
      this.mat.emissiveMap = null;
      this.mat.alphaTest = 0;
      this.mat.needsUpdate = true;
    }
  }

  public setVisible(visible: boolean) {
    this.options.visible = visible;
    this.group.visible = visible;
  }

  public setOpacity(opacity: number) {
    this.options.opacity = opacity;
    if (this.mat) this.mat.opacity = opacity;
  }

  public setWaterLevel(level: number) {
    this.options.waterLevel = level;
    if (this.mesh) this.mesh.userData.elevation = level;
    this.rebuildHeights();
  }

  public setVerticalExaggeration(ve: number) {
    this.options.verticalExaggeration = ve;
    this.rebuildHeights();
  }

  public setBasinExaggeration(bx: number | null) {
    this.options.basinExaggeration = bx != null && bx > 1 ? bx : null;
    this.rebuildHeights();
  }

  public setSceneTransform(opts: {
    verticalExaggeration?: number;
    waterRefLevel?: number | null;
    basinExaggeration?: number | null;
  }) {
    if (opts.verticalExaggeration != null) this.options.verticalExaggeration = opts.verticalExaggeration;
    if (opts.waterRefLevel !== undefined) this.options.waterRefLevel = opts.waterRefLevel;
    if (opts.basinExaggeration !== undefined) {
      this.options.basinExaggeration =
        opts.basinExaggeration != null && opts.basinExaggeration > 1 ? opts.basinExaggeration : null;
    }
    this.rebuildHeights();
  }

  public animate(elapsed: number) {
    this.rippleMap.offset.set(
      elapsed * FLOW_SPEED * RIPPLE_REPEAT * 0.1,
      Math.sin(elapsed * 0.25) * 0.02
    );
  }

  public dispose() {
    this.mesh?.geometry.dispose();
    this.mat?.dispose();
    this.tex?.dispose();
    this.rippleMap.dispose();
  }
}
