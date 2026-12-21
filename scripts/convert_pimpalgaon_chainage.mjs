import fs from 'node:fs';
import path from 'node:path';
import proj4 from 'proj4';

proj4.defs('EPSG:32643', '+proj=utm +zone=43 +datum=WGS84 +units=m +no_defs');

const origin = {
  x: 378023.25,
  y: 2137644.92,
  lon: 73.838836,
  lat: 19.329041,
  crs: 'EPSG:32643'
};

const src = process.argv[2] ?? 'C:/Users/Sahil.Rajankar/Downloads/Pimpalgaon chainage 10m.kml';
const kml = fs.readFileSync(src, 'utf8');
const pinRe = /<Placemark><name>([0-9.]+)\s*km<\/name>\s*<styleUrl>#pin<\/styleUrl>\s*<Point><coordinates>\s*([0-9.\-]+),([0-9.\-]+)/g;

const points = [];
let m;
while ((m = pinRe.exec(kml))) {
  const km = Number(m[1]);
  const lon = Number(m[2]);
  const lat = Number(m[3]);
  const [easting, northing] = proj4('EPSG:4326', 'EPSG:32643', [lon, lat]);
  points.push({
    chainage_m: Math.round(km * 10000) / 10,
    lon: Math.round(lon * 1e9) / 1e9,
    lat: Math.round(lat * 1e9) / 1e9,
    x: Math.round((easting - origin.x) * 100) / 100,
    z: Math.round((-(northing - origin.y)) * 100) / 100
  });
}

if (points.length < 2) {
  console.error('No chainage pins parsed from', src);
  process.exit(1);
}

const out = {
  source: 'Pimpalgaon chainage 10m.kml',
  datum: 'WGS84',
  origin,
  step_m: 10,
  length_m: points[points.length - 1].chainage_m,
  count: points.length,
  points
};

const dest = path.join('src', 'data', 'pimpalgaon_chainage.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out));
fs.mkdirSync(path.join('data_raw', 'pimpalgaon'), { recursive: true });
fs.copyFileSync(src, path.join('data_raw', 'pimpalgaon', 'Pimpalgaon_chainage_10m.kml'));
console.log(
  `Wrote ${points.length} pins, ${out.length_m} m → ${dest}\n` +
    `first ${JSON.stringify(points[0])}\nlast ${JSON.stringify(points[points.length - 1])}\n` +
    `local bbox x ${Math.min(...points.map((p) => p.x)).toFixed(1)}..${Math.max(...points.map((p) => p.x)).toFixed(1)} ` +
    `z ${Math.min(...points.map((p) => p.z)).toFixed(1)}..${Math.max(...points.map((p) => p.z)).toFixed(1)}`
);
