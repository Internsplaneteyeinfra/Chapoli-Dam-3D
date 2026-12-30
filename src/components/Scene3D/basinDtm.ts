/* The landing view's terrain model (30 m, with the estimated lake bed) and a level water surface
   over it, so the river view shows the same ground and the same reservoir. */
import * as THREE from 'three';
import type { ReservoirOrigin } from '../../types/reservoir';
import { GeoTransform } from '../../utils/coordinates';

export interface Basin {
  west: number; east: number; south: number; north: number;
  /** Where the landing view looks: its origin */
  centre: [lon: number, lat: number];
  /** Ground or lake bed in metres above sea level; null off the model */
  heightAt: (lon: number, lat: number) => number | null;
  /** A flat surface (at y = 0) over every cell of the lake that can hold water at this level or below */
  water: (
    top: number, upstream: (lon: number, lat: number) => boolean, project: (lon: number, lat: number) => [x: number, z: number],
    deepAt: (lon: number, lat: number) => number
  ) => THREE.BufferGeometry;
}

export async function loadBasin(): Promise<Basin> {
  const data = (await import('../../data/pimpalgaon_data.json')).default as unknown as {
    origin: ReservoirOrigin;
    dem: { width: number; height: number; bounds: { left: number; right: number; top: number; bottom: number } };
    dem_grid: number[][];
  };
  const { width, height, bounds } = data.dem;
  const grid = data.dem_grid;
  const geo = new GeoTransform(data.origin);
  const dx = (bounds.right - bounds.left) / (width - 1);
  const dy = (bounds.top - bounds.bottom) / (height - 1);
  const corners = [[bounds.left, bounds.top], [bounds.right, bounds.top], [bounds.left, bounds.bottom], [bounds.right, bounds.bottom]]
    .map(([x, y]) => geo.utmToWgs84(x, y));
  // The UTM rectangle is a little askew in lon/lat: these are the limits it covers completely
  const west = Math.max(corners[0][0], corners[2][0]);
  const east = Math.min(corners[1][0], corners[3][0]);
  const north = Math.min(corners[0][1], corners[1][1]);
  const south = Math.max(corners[2][1], corners[3][1]);

  const heightAt = (lon: number, lat: number) => {
    if (lon < west || lon > east || lat < south || lat > north) return null;
    const [e, n] = geo.wgs84ToUTM(lon, lat);
    const u = THREE.MathUtils.clamp((e - bounds.left) / dx, 0, width - 1.001);
    const v = THREE.MathUtils.clamp((bounds.top - n) / dy, 0, height - 1.001);
    const c = Math.floor(u);
    const r = Math.floor(v);
    const a = grid[r][c] + (grid[r][c + 1] - grid[r][c]) * (u - c);
    const b = grid[r + 1][c] + (grid[r + 1][c + 1] - grid[r + 1][c]) * (u - c);
    return a + (b - a) * (v - r);
  };

  const water: Basin['water'] = (top, upstream, project, deepAt) => {
    const lonLat = new Map<number, [number, number]>();
    const at = (c: number, r: number) => {
      const key = r * width + c;
      let p = lonLat.get(key);
      if (!p) lonLat.set(key, p = geo.utmToWgs84(bounds.left + c * dx, bounds.top - r * dy));
      return p;
    };
    const holds = (c: number, r: number) => {
      const [lon, lat] = at(c, r);
      return upstream(lon, lat) && Math.min(grid[r][c], deepAt(lon, lat)) <= top;
    };
    // Spread out from the deepest point, so hollows cut off from the lake stay dry
    let start = -1;
    let deepest = Infinity;
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        if (grid[r][c] < deepest && holds(c, r)) { deepest = grid[r][c]; start = r * width + c; }
      }
    }
    const wet = new Uint8Array(width * height);
    const queue = start < 0 ? [] : [start];
    if (start >= 0) wet[start] = 1;
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i] % width;
      const r = Math.floor(queue[i] / width);
      for (const [nc, nr] of [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]]) {
        if (nc < 0 || nr < 0 || nc >= width || nr >= height || wet[nr * width + nc] || !holds(nc, nr)) continue;
        wet[nr * width + nc] = 1;
        queue.push(nr * width + nc);
      }
    }
    // Every cell touching a wet point: the ground itself cuts the shoreline where it rises through
    const position: number[] = [];
    const index: number[] = [];
    const vertex = new Map<number, number>();
    const corner = (c: number, r: number) => {
      const key = r * width + c;
      let i = vertex.get(key);
      if (i === undefined) {
        const [x, z] = project(...at(c, r));
        vertex.set(key, i = position.length / 3);
        position.push(x, 0, z);
      }
      return i;
    };
    for (let r = 0; r < height - 1; r++) {
      for (let c = 0; c < width - 1; c++) {
        const k = r * width + c;
        if (!(wet[k] || wet[k + 1] || wet[k + width] || wet[k + width + 1])) continue;
        const [a, b, d, e] = [corner(c, r), corner(c + 1, r), corner(c, r + 1), corner(c + 1, r + 1)];
        index.push(a, d, b, b, d, e);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
  };

  return { west, east, south, north, centre: [data.origin.lon, data.origin.lat], heightAt, water };
}
