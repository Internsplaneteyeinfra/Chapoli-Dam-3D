/**
 * Parse the Pimpalgaon Joga tributary KML, check every lon/lat, convert to the
 * twin's local metres (EPSG:32643, origin at reservoir centroid, +X east +Z south).
 *
 *   node scripts/convert_pimpalgaon_tributaries.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import proj4 from 'proj4';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KML = path.join(ROOT, 'data_raw', 'pimpalgaon', 'pimpalgaon_joga_dam_tributaries.kml');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json'), 'utf8'));
const OUT = path.join(ROOT, 'src', 'data', 'pimpalgaon_tributaries.json');

proj4.defs('EPSG:32643', '+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs');

const origin = DATA.origin;
const DEM_PAD = 80;
const xMin = -4560 - DEM_PAD;
const xMax = 5400 + DEM_PAD;
const zMin = -5010 - DEM_PAD;
const zMax = 4590 + DEM_PAD;
/** Keep every valid catchment point; off-grid vertices are draped at runtime. */

/** Pimpalgaon Joga catchment window used to reject swapped / garbage coordinates. */
const LON_MIN = 73.72;
const LON_MAX = 73.98;
const LAT_MIN = 19.22;
const LAT_MAX = 19.42;

function parseSimple(pmXml, name) {
  const m = pmXml.match(new RegExp(`<SimpleData name="${name}">([^<]*)</SimpleData>`));
  return m ? Number(m[1]) : null;
}

/** KML LineStyle colour is AABBGGRR → 0–1 RGB. */
function kmlAbgrToRgb(hex) {
  const h = String(hex || '').trim();
  if (!/^[0-9a-fA-F]{8}$/.test(h)) return null;
  const r = parseInt(h.slice(6, 8), 16) / 255;
  const g = parseInt(h.slice(4, 6), 16) / 255;
  const b = parseInt(h.slice(2, 4), 16) / 255;
  return [Math.round(r * 1000) / 1000, Math.round(g * 1000) / 1000, Math.round(b * 1000) / 1000];
}

function colorForOrder(order) {
  if (order <= 1) return [1, 1, 0];
  if (order <= 2) return [0, 1, 0];
  if (order <= 5) return [1, 0.502, 0];
  if (order <= 15) return [1, 0, 1];
  return [1, 0, 0];
}

function toLocal(lon, lat) {
  const [e, n] = proj4('EPSG:4326', 'EPSG:32643', [lon, lat]);
  return [e - origin.x, -(n - origin.y)];
}

function parseKml(xml) {
  const placemarks = xml.split(/<Placemark\b/i).slice(1);
  const segs = [];
  let invalidPts = 0;
  let swapped = 0;
  let offGrid = 0;
  let lonMin = Infinity;
  let lonMax = -Infinity;
  let latMin = Infinity;
  let latMax = -Infinity;

  for (const pm of placemarks) {
    const orderRaw = parseSimple(pm, 'Order');
    // Only the Strahler channel_network lines — skip OSM rivers / dam traces.
    if (orderRaw == null || !Number.isFinite(orderRaw)) continue;
    const id = (pm.match(/\bid="([^"]+)"/) || [])[1] || `pm_${segs.length + 1}`;
    const order = Math.max(1, Math.round(orderRaw));
    const kmlCol = (pm.match(/<LineStyle>\s*<color>([0-9a-fA-F]{8})<\/color>/i) || [])[1];
    const color = kmlAbgrToRgb(kmlCol) ?? colorForOrder(order);
    const coordBlocks = [...pm.matchAll(/<coordinates>\s*([^<]+)\s*<\/coordinates>/gi)];
    for (let b = 0; b < coordBlocks.length; b++) {
      const raw = coordBlocks[b][1].trim().split(/\s+/).filter(Boolean);
      const pts = [];
      for (const tok of raw) {
        const parts = tok.split(',').map(Number);
        if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
          invalidPts++;
          continue;
        }
        let lon = parts[0];
        let lat = parts[1];
        // KML is lon,lat. If a point looks swapped, unswap.
        if (
          lon >= LAT_MIN && lon <= LAT_MAX &&
          lat >= LON_MIN && lat <= LON_MAX &&
          !(lon >= LON_MIN && lon <= LON_MAX)
        ) {
          const t = lon;
          lon = lat;
          lat = t;
          swapped++;
        }
        if (lon < LON_MIN || lon > LON_MAX || lat < LAT_MIN || lat > LAT_MAX) {
          invalidPts++;
          continue;
        }
        lonMin = Math.min(lonMin, lon);
        lonMax = Math.max(lonMax, lon);
        latMin = Math.min(latMin, lat);
        latMax = Math.max(latMax, lat);
        const [x, z] = toLocal(lon, lat);
        if (x < xMin || x > xMax || z < zMin || z > zMax) offGrid++;
        pts.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10]);
      }
      // Drop consecutive duplicates after rounding
      const compact = [];
      for (const p of pts) {
        const prev = compact[compact.length - 1];
        if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.4) compact.push(p);
      }
      if (compact.length < 2) continue;
      let lengthM = 0;
      for (let i = 1; i < compact.length; i++) {
        lengthM += Math.hypot(compact[i][0] - compact[i - 1][0], compact[i][1] - compact[i - 1][1]);
      }
      segs.push({
        id: coordBlocks.length > 1 ? `${id}_${b + 1}` : id,
        order,
        lengthM: Math.round(lengthM * 10) / 10,
        color,
        points: compact
      });
    }
  }
  return { segs, invalidPts, swapped, offGrid, lonMin, lonMax, latMin, latMax };
}

const xml = fs.readFileSync(KML, 'utf8');
const { segs, invalidPts, swapped, offGrid, lonMin, lonMax, latMin, latMax } = parseKml(xml);
const totalKm = segs.reduce((s, g) => s + g.lengthM, 0) / 1000;
const maxOrder = segs.reduce((m, g) => Math.max(m, g.order), 1);

const payload = {
  source: 'pimpalgaon_joga_dam_tributaries.kml',
  crs: 'EPSG:32643',
  origin,
  wgs84Bounds: {
    lonMin: Number(lonMin.toFixed(6)),
    lonMax: Number(lonMax.toFixed(6)),
    latMin: Number(latMin.toFixed(6)),
    latMax: Number(latMax.toFixed(6))
  },
  stats: {
    segments: segs.length,
    points: segs.reduce((n, g) => n + g.points.length, 0),
    lengthKm: Number(totalKm.toFixed(2)),
    maxOrder,
    invalidPts,
    swappedPts: swapped,
    offGridPts: offGrid
  },
  segments: segs
};

fs.writeFileSync(OUT, JSON.stringify(payload));
console.log(`Wrote ${OUT} (${fs.statSync(OUT).size} bytes)`);
console.log(payload.stats);
console.log('WGS84', payload.wgs84Bounds);
if (invalidPts) console.warn(`Dropped ${invalidPts} invalid coordinates`);
if (swapped) console.warn(`Unswapped ${swapped} lat,lon points`);
