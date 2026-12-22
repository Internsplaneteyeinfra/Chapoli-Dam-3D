import type { SiltBBox } from './silt';

export interface LiveWaterOverlay {
  source: string;
  name: string;
  imageDate: string;
  areaHa: number;
  imageUrl: string;
  bbox: SiltBBox;
}
