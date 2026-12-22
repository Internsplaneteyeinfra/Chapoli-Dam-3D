/**
 * Extract the Sentinel-2 live-water GroundOverlay from the KML and write
 * a PNG + local bbox JSON for the twin.
 *
 *   node scripts/convert_pimpalgaon_live_water.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import proj4 from 'proj4';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_KML = 'C:/Users/Sahil.Rajankar/Downloads/pimplegaonjogadam permanentwater.kml';
const RAW_KML = path.join(ROOT, 'data_raw', 'pimpalgaon', 'pimpalgaon_joga_dam_permanent_water.kml');
const PNG_OUT = path.join(ROOT, 'public', 'pimpalgaon-live-water.png');
const JSON_OUT = path.join(ROOT, 'src', 'data', 'pimpalgaon_live_water.json');
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json'), 'utf8'));

proj4.defs('EPSG:32643', '+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs');
const origin = DATA.origin;

function toLocal(lon, lat) {
  const [e, n] = proj4('EPSG:4326', 'EPSG:32643', [lon, lat]);
  return [e - origin.x, -(n - origin.y)];
}

fs.mkdirSync(path.dirname(RAW_KML), { recursive: true });
fs.copyFileSync(SRC_KML, RAW_KML);

const xml = fs.readFileSync(RAW_KML, 'utf8');
const north = Number(xml.match(/<(?:ns0:)?north>([^<]+)<\/(?:ns0:)?north>/)[1]);
const south = Number(xml.match(/<(?:ns0:)?south>([^<]+)<\/(?:ns0:)?south>/)[1]);
const east = Number(xml.match(/<(?:ns0:)?east>([^<]+)<\/(?:ns0:)?east>/)[1]);
const west = Number(xml.match(/<(?:ns0:)?west>([^<]+)<\/(?:ns0:)?west>/)[1]);
const href = xml.match(/<(?:ns0:)?href>([\s\S]*?)<\/(?:ns0:)?href>/)[1].trim();
const b64 = href.replace(/^data:image\/png;base64,/i, '');
const png = Buffer.from(b64, 'base64');
fs.writeFileSync(PNG_OUT, png);

const [minX, zNorth] = toLocal(west, north);
const [maxX, zSouth] = toLocal(east, south);
const minZ = Math.min(zNorth, zSouth);
const maxZ = Math.max(zNorth, zSouth);
const [minE] = proj4('EPSG:4326', 'EPSG:32643', [west, south]);
const [, minN] = proj4('EPSG:4326', 'EPSG:32643', [west, south]);
const [maxE] = proj4('EPSG:4326', 'EPSG:32643', [east, north]);
const [, maxN] = proj4('EPSG:4326', 'EPSG:32643', [east, north]);

const payload = {
  source: 'pimpalgaon_joga_dam_permanent_water.kml',
  name: 'Live Water - Blue',
  imageDate: '2026-11-24',
  areaHa: 2401.61,
  imageUrl: '/pimpalgaon-live-water.png',
  bbox: {
    wgs84: { north, south, east, west },
    utm43n: {
      minEasting: Math.round(minE * 100) / 100,
      maxEasting: Math.round(maxE * 100) / 100,
      minNorthing: Math.round(minN * 100) / 100,
      maxNorthing: Math.round(maxN * 100) / 100
    },
    local: {
      minX: Math.round(minX * 100) / 100,
      maxX: Math.round(maxX * 100) / 100,
      minZ: Math.round(minZ * 100) / 100,
      maxZ: Math.round(maxZ * 100) / 100,
      width: Math.round((maxX - minX) * 100) / 100,
      depth: Math.round((maxZ - minZ) * 100) / 100
    }
  }
};

fs.writeFileSync(JSON_OUT, JSON.stringify(payload, null, 2));
console.log('PNG', PNG_OUT, png.length, 'bytes');
console.log(payload.bbox);
