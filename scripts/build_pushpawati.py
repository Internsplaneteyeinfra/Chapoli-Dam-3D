"""
Build public/pushpawati-river.json for the "Pushpawati River" view.

Input : data_raw/pushpawati/RiverPushpawati.kml (the area box)
        data_raw/pushpawati/extra.json (traced nalahs and extra area names)
Output: terrain heights, house outlines, tree positions, water, roads, dam and place names.

Sources
  terrain  FABDEM V1-2 DTM, 30 m (bare earth), via the JalNetra API
  houses   Overture Maps buildings (Google Open Buildings + OpenStreetMap)
  trees    ESA WorldCover 10 m 2021, class 10 (tree cover); positions inside a
           10 m tree pixel are generated, not individually mapped
  water    ESA WorldCover class 80
  outer    plain ground around the model (about 44 x 40 km): AWS Terrain Tiles + WorldCover water
  roads, river, canal, dam, village names   OpenStreetMap

Needs: requests numpy rasterio pillow overturemaps
"""
import base64
import io
import json
import math
import os
import random
import re
import subprocess
import sys
import tempfile

import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.windows import from_bounds

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KML = os.path.join(ROOT, 'data_raw', 'pushpawati', 'RiverPushpawati.kml')
EXTRA = os.path.join(ROOT, 'data_raw', 'pushpawati', 'extra.json')
OUT = os.path.join(ROOT, 'public', 'pushpawati-river.json')
API = 'https://jalnetra-software-production.up.railway.app'
WORLDCOVER = ('https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/'
              'ESA_WorldCover_10m_2021_v200_N18E072_Map.tif')
TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium'
AGENT = {'User-Agent': 'reservoir-digital-twin/1.0'}
PAD = 1.8  # terrain kept around the box, as a fraction of its size


def box_from_kml():
    text = open(KML, encoding='utf-8').read()
    coords = re.search(r'<coordinates>(.*?)</coordinates>', text, re.S).group(1).split()
    lons = [float(c.split(',')[0]) for c in coords]
    lats = [float(c.split(',')[1]) for c in coords]
    return min(lons), min(lats), max(lons), max(lats)


def terrain(w, s, e, n):
    ring = f'{w},{n},0 {w},{s},0 {e},{s},0 {e},{n},0 {w},{n},0'
    kml = ('<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><Polygon>'
           f'<outerBoundaryIs><LinearRing><coordinates>{ring}</coordinates></LinearRing>'
           '</outerBoundaryIs></Polygon></Placemark></kml>')
    r = requests.post(f'{API}/api/fabdem-dtm-raw', headers=AGENT, timeout=900,
                      files={'kml': ('box.kml', kml.encode(), 'application/vnd.google-earth.kml+xml')})
    r.raise_for_status()
    tif = requests.get(f"{API}/api/fabdem-dtm-raw/tif/{r.json()['tif_id']}", headers=AGENT, timeout=600)
    tif.raise_for_status()
    with rasterio.MemoryFile(tif.content) as mem, mem.open() as ds:
        a = ds.read(1).astype(float)
        b = ds.bounds
    valid = a > 1
    a[~valid] = np.median(a[valid])
    return {'west': b.left, 'south': b.bottom, 'east': b.right, 'north': b.top,
            'width': a.shape[1], 'height': a.shape[0],
            'heights': [round(float(v), 2) for v in a.ravel()]}


def buildings(w, s, e, n):
    out = os.path.join(tempfile.mkdtemp(), 'buildings.geojson')
    subprocess.run([sys.executable, '-m', 'overturemaps.cli', 'download', f'--bbox={w},{s},{e},{n}',
                    '-f', 'geojson', '--type=building', '-o', out], check=True)
    rings = []
    for f in json.load(open(out, encoding='utf-8'))['features']:
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        for poly in polys:
            rings.append([[round(x, 6), round(y, 6)] for x, y in poly[0][:-1]])
    return rings


def land_cover(w, s, e, n):
    with rasterio.open('/vsicurl/' + WORLDCOVER) as ds:
        window = from_bounds(w, s, e, n, ds.transform).round_offsets().round_lengths()
        return ds.read(1, window=window), ds.window_transform(window)


def trees(cover, t, box, outside=15000):
    """Every tree pixel inside the box (75 %), and a lighter sample of the surroundings."""
    w, s, e, n = box
    rnd = random.Random(7)
    inner, outer = [], []
    for row, col in zip(*np.where(cover == 10)):
        lon, lat = t * (col + rnd.random(), row + rnd.random())
        point = [round(lon, 6), round(lat, 6), round(0.75 + rnd.random() * 0.6, 2)]
        if w <= lon <= e and s <= lat <= n:
            if rnd.random() < 0.75:
                inner.append(point)
        else:
            outer.append(point)
    return inner, rnd.sample(outer, min(outside, len(outer)))


def water_mask(cover, t):
    """WorldCover permanent water as a small black/white PNG laid over its own bounds."""
    buf = io.BytesIO()
    Image.fromarray(np.where(cover == 80, 255, 0).astype(np.uint8)).save(buf, 'PNG', optimize=True)
    height, width = cover.shape
    west, north = t * (0, 0)
    east, south = t * (width, height)
    return {'west': west, 'south': south, 'east': east, 'north': north,
            'png': base64.b64encode(buf.getvalue()).decode()}


def outer_ground(dtm, half=(22000, 20000), grid=(261, 237)):
    """Coarse ground around the model, so the view has land up to the horizon."""
    lon0, lat0 = (dtm['west'] + dtm['east']) / 2, (dtm['south'] + dtm['north']) / 2
    dx, dy = half[0] / (111320 * math.cos(math.radians(lat0))), half[1] / 110574
    w, s, e, n = lon0 - dx, lat0 - dy, lon0 + dx, lat0 + dy
    zoom, tiles = 11, {}

    def height(lon, lat):
        size = 256 * 2 ** zoom
        x = (lon + 180) / 360 * size
        y = (0.5 - math.asinh(math.tan(math.radians(lat))) / (2 * math.pi)) * size
        key = (int(x // 256), int(y // 256))
        if key not in tiles:
            r = requests.get(f'{TERRAIN_TILES}/{zoom}/{key[0]}/{key[1]}.png', headers=AGENT, timeout=120)
            r.raise_for_status()
            rgb = np.asarray(Image.open(io.BytesIO(r.content)).convert('RGB'), dtype=float)
            tiles[key] = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
        return tiles[key][int(y % 256), int(x % 256)]

    cols, rows = grid
    heights = [round(float(height(w + (e - w) * c / (cols - 1), n - (n - s) * r / (rows - 1))), 1)
               for r in range(rows) for c in range(cols)]
    # The source has the odd spike: replace a point far off its neighbours with their middle value
    a = np.array(heights).reshape(rows, cols)
    near = np.median([np.roll(a, (i, j), (0, 1)) for i in (-1, 0, 1) for j in (-1, 0, 1)], axis=0)
    heights = np.where(np.abs(a - near) > 250, near, a).ravel().tolist()
    cover, t = land_cover(w, s, e, n)
    return {'west': w, 'south': s, 'east': e, 'north': n, 'width': cols, 'height': rows,
            'heights': heights, 'water': water_mask(cover[::3, ::3], t * t.scale(3))}


def map_features(w, s, e, n):
    """Roads, waterways, the dam line and village names from OpenStreetMap."""
    q = (f'[out:json][timeout:120];(way["highway"]({s},{w},{n},{e});way["waterway"]({s},{w},{n},{e});'
         f'nwr["place"]({s},{w},{n},{e}););out geom;')
    r = requests.post('https://overpass-api.de/api/interpreter', data={'data': q}, headers=AGENT, timeout=240)
    r.raise_for_status()
    out = {'roads': [], 'river': [], 'canals': [], 'streams': [], 'dams': [], 'places': []}
    for el in r.json()['elements']:
        tags = el.get('tags', {})
        if 'place' in tags:
            # A village can be mapped as a point or as its outline; take the middle of an outline
            points = [el] if el['type'] == 'node' else el.get('geometry', [])
            if tags.get('name') and points:
                out['places'].append([tags.get('name:en') or tags['name'],
                                      round(sum(p['lon'] for p in points) / len(points), 6),
                                      round(sum(p['lat'] for p in points) / len(points), 6)])
            continue
        if el['type'] != 'way':
            continue
        line = [[round(p['lon'], 6), round(p['lat'], 6)] for p in el['geometry']]
        if 'highway' in tags:
            out['roads'].append([tags['highway'], line, tags.get('ref') or tags.get('name') or ''])
        else:
            key = {'river': 'river', 'canal': 'canals', 'stream': 'streams', 'dam': 'dams'}.get(tags['waterway'])
            if key:
                out[key].append(line)
    return out


def main():
    w, s, e, n = box_from_kml()
    dx, dy = (e - w) * PAD, (n - s) * PAD
    dtm = terrain(w - dx, s - dy, e + dx, n + dy)
    around = (dtm['west'], dtm['south'], dtm['east'], dtm['north'])
    cover, t = land_cover(*around)
    inner, outer = trees(cover, t, (w, s, e, n))
    data = {
        'box': {'west': w, 'south': s, 'east': e, 'north': n},
        'dtm': dtm,
        'water': water_mask(cover, t),
        'buildings': buildings(*around),
        'trees': inner,
        'farTrees': outer,
        'outer': outer_ground(dtm),
        **map_features(*around),
    }
    extra = json.load(open(EXTRA, encoding='utf-8'))
    data['places'] += extra['places']
    data['nalahs'] = extra['nalahs']
    data['neighbours'] = extra['neighbours']
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(data, f, separators=(',', ':'), ensure_ascii=False)
    print(f"terrain {dtm['width']}x{dtm['height']}, {len(data['buildings'])} buildings, "
          f"{len(inner)}+{len(outer)} trees, {len(data['roads'])} roads, {len(data['dams'])} dams, "
          f"places {[p[0] for p in data['places']]} -> {OUT}")


if __name__ == '__main__':
    main()
