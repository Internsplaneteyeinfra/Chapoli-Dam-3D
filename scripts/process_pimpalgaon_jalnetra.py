"""
Build src/data/pimpalgaon_silt_series.json from the JalNetra silt APIs (same format as the
Chapoli series built by process_silt_data.py).

  python scripts/process_pimpalgaon_jalnetra.py --fetch   # call the API, save responses + KMLs
  python scripts/process_pimpalgaon_jalnetra.py           # rebuild from data_raw/pimpalgaon/jalnetra

API (https://jalnetra-software-production.up.railway.app/docs):
  POST /api/silt-classification  multipart 'kml' = AOI boundary KML  -> monthly class KML ids
  POST /api/silt-volume          multipart 'kml' = AOI boundary KML  -> monthly volume KML ids
  GET  /api/silt/kml/{kml_id}    GroundOverlay KML with an embedded PNG (EPSG:4326 LatLonBox)
  POST /api/drainage             multipart 'kml' = area KML -> MERIT Hydro main/sub stream KMLs
  GET  /api/drainage/kml/{kml_id}

Numbers (water area, mean silt score, P5/P95, class areas and percentages, total volume) are
taken from the API JSON as returned. The overlay PNGs are only used for the spatial pattern:
classes by nearest legend colour, volume by inverting the YlOrBr ramp, then the per-cell
values are scaled so their sum equals the API total. The API states its volume is
"silt score x pixel area x 1.0 m assumed layer thickness" - a relative index, not a survey.
"""
import argparse
import base64
import json
import os
import re
import sys
from io import BytesIO

import numpy as np
import requests
from PIL import Image
from pyproj import Transformer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'data_raw', 'pimpalgaon', 'jalnetra')
AOI_KML = os.path.join(ROOT, 'data_raw', 'pimpalgaon', 'Pimpalgaon_joga_reservoir.kml')
BOX_KML = os.path.join(ROOT, 'data_raw', 'pimpalgaon', 'Pimpalgaon_joga_box.kml')
DATA_JSON = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json')
OUT_FILE = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_silt_series.json')
API = 'https://jalnetra-software-production.up.railway.app'

CELL_M = 80.0          # output grid cell, matches the terrain-scale silt drape
CLASS_PALETTE = np.array([[0, 255, 0], [255, 255, 0], [255, 165, 0], [255, 0, 0]], dtype=float)
YLORBR = ['ffffe5', 'fff7bc', 'fee391', 'fec44f', 'fe9929', 'ec7014', 'cc4c02', '993404', '662506']
MONSOON = {'jun', 'jul', 'aug', 'sep'}
CLASS_KEYS = [('low', '#22c55e'), ('moderate', '#eab308'), ('high', '#f97316'), ('veryHigh', '#ef4444')]


def fetch():
    os.makedirs(RAW, exist_ok=True)
    s = requests.Session()
    for endpoint, kml, out in [('silt-classification', AOI_KML, 'silt_class.json'),
                               ('silt-volume', AOI_KML, 'silt_volume.json'),
                               ('drainage', BOX_KML, 'drainage.json')]:
        print(f'POST /api/{endpoint} ...', flush=True)
        with open(kml, 'rb') as fh:
            r = s.post(f'{API}/api/{endpoint}', files={'kml': (os.path.basename(kml), fh)}, timeout=1500)
        r.raise_for_status()
        with open(os.path.join(RAW, out), 'w', encoding='utf-8') as fh:
            json.dump(r.json(), fh, ensure_ascii=False)
    cls = json.load(open(os.path.join(RAW, 'silt_class.json'), encoding='utf-8'))
    vol = json.load(open(os.path.join(RAW, 'silt_volume.json'), encoding='utf-8'))
    dr = json.load(open(os.path.join(RAW, 'drainage.json'), encoding='utf-8'))
    jobs = [(m['kml_download_url'], f"class_{m['month_code']}_{k}.kml") for k, m in cls['months'].items()]
    jobs += [(m['silt_volume']['kml_download_url'], f"volume_{m['month_code']}_{k}.kml") for k, m in vol['months'].items()]
    jobs += [(dr[k]['kml_download_url'], dr[k]['kml_filename']) for k in ('main_stream', 'sub_stream')]
    for url, fn in jobs:
        r = s.get(url.replace('http://', 'https://'), timeout=300)
        r.raise_for_status()
        with open(os.path.join(RAW, fn), 'wb') as fh:
            fh.write(r.content)
        print(f'  {fn} ({len(r.content) / 1e3:.0f} kB)')


def read_overlay(path):
    text = open(path, encoding='utf-8').read()
    box = {k: float(re.search(rf'<(?:\w+:)?{k}>([-\d\.]+)</(?:\w+:)?{k}>', text).group(1))
           for k in ('north', 'south', 'east', 'west')}
    png = base64.b64decode(re.search(r'base64,([A-Za-z0-9+/=]+)', text).group(1))
    return png, box


def png_bytes(im):
    buf = BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


def block_reduce(arr, f, fn):
    h, w = arr.shape[:2]
    gh, gw = h // f, w // f
    b = arr[:gh * f, :gw * f].reshape(gh, f, gw, f, *arr.shape[2:])
    return fn(b.swapaxes(1, 2).reshape(gh, gw, f * f, *arr.shape[2:]))


def ramp(n=256):
    stops = np.array([[int(h[i:i + 2], 16) for i in (0, 2, 4)] for h in YLORBR], dtype=float)
    t = np.linspace(0, 1, n)
    seg = len(stops) - 1
    i = np.minimum((t * seg).astype(int), seg - 1)
    fr = (t * seg - i)[:, None]
    return t, stops[i] * (1 - fr) + stops[i + 1] * fr


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--fetch', action='store_true', help='call the JalNetra API first')
    args = ap.parse_args()
    if args.fetch:
        fetch()

    cls = json.load(open(os.path.join(RAW, 'silt_class.json'), encoding='utf-8'))
    vol = json.load(open(os.path.join(RAW, 'silt_volume.json'), encoding='utf-8'))
    origin = json.load(open(DATA_JSON))['origin']
    to_utm = Transformer.from_crs('EPSG:4326', 'EPSG:32643', always_xy=True)
    ramp_t, ramp_rgb = ramp()

    months, timeline, bbox = {}, [], None
    vmax = None
    for key, mc in cls['months'].items():
        mv = vol['months'].get(key)
        if mv is None:
            continue
        code, short = mc['month_code'], mc['month'][:3].lower()
        png_c, box = read_overlay(os.path.join(RAW, f'class_{code}_{key}.kml'))
        png_v, box_v = read_overlay(os.path.join(RAW, f'volume_{code}_{key}.kml'))
        if box_v != box:
            sys.exit(f'{key}: class and volume overlays cover different boxes')
        # The overlays are upsampled from the API's native resolution; bring them back to it
        im_c = Image.open(BytesIO(png_c)).convert('RGBA')
        im_v = Image.open(BytesIO(png_v)).convert('RGBA')
        x0_, y0_ = to_utm.transform(box['west'], box['south'])
        x1_, _ = to_utm.transform(box['east'], box['north'])
        native = max(1, int(round(cls['resolution_m'] / ((x1_ - x0_) / im_c.width))))
        size = (im_c.width // native, im_c.height // native)
        im_c = im_c.resize(size, Image.NEAREST)
        im_v = im_v.resize(size, Image.NEAREST)
        png_c, png_v = (png_bytes(im) for im in (im_c, im_v))
        rgba_c = np.array(im_c)
        rgba_v = np.array(im_v)
        alpha_ok = int(rgba_c[:, :, 3].max()) // 2  # overlay alpha is ~178 on water, 1-3 on feathered edges

        if bbox is None:
            x0, y0 = to_utm.transform(box['west'], box['south'])
            x1, y1 = to_utm.transform(box['east'], box['north'])
            lx0, lx1 = x0 - origin['x'], x1 - origin['x']
            lz0, lz1 = -(y1 - origin['y']), -(y0 - origin['y'])
            bbox = {
                'wgs84': box,
                'utm43n': {'minEasting': round(x0, 2), 'maxEasting': round(x1, 2),
                           'minNorthing': round(y0, 2), 'maxNorthing': round(y1, 2)},
                'local': {'minX': round(lx0, 2), 'maxX': round(lx1, 2), 'minZ': round(lz0, 2), 'maxZ': round(lz1, 2),
                          'width': round(lx1 - lx0, 2), 'depth': round(lz1 - lz0, 2)}
            }
            px_m = (x1 - x0) / rgba_c.shape[1]
            factor = max(1, int(round(CELL_M / px_m)))
            print(f'Overlay {rgba_c.shape[1]}x{rgba_c.shape[0]} px at {px_m:.1f} m, grid factor {factor}')

        # classes: nearest legend colour on water pixels
        valid = rgba_c[:, :, 3] >= alpha_ok
        dist = ((rgba_c[:, :, None, :3].astype(float) - CLASS_PALETTE[None, None]) ** 2).sum(-1)
        classes = np.where(valid, dist.argmin(-1) + 1, 0)

        def majority(b):
            votes = np.stack([(b == c).sum(-1) for c in range(5)], -1)
            water = votes[..., 1:].sum(-1)
            return np.where(water * 2 >= b.shape[-1], votes[..., 1:].argmax(-1) + 1, 0)
        class_grid = block_reduce(classes, factor, majority)

        # volume: YlOrBr ramp position, scaled so the grid sums to the API total
        sv = mv['silt_volume']
        vmax = float(sv['color_scale']['max'])
        valid_v = rgba_v[:, :, 3] >= alpha_ok
        t = np.zeros(rgba_v.shape[:2])
        px = rgba_v[valid_v][:, :3].astype(float)
        t[valid_v] = ramp_t[((px[:, None, :] - ramp_rgb[None]) ** 2).sum(-1).argmin(1)]
        thick_px = t * vmax / (sv['pixel_scale_m'] ** 2)  # m3 per pixel / pixel area = m of 'layer'

        def masked_mean(b):
            return b.sum(-1) / np.maximum((b > 0).sum(-1), 1)
        thick = np.where(class_grid > 0, block_reduce(thick_px, factor, masked_mean), 0.0)
        gh, gw = class_grid.shape
        cell_area = (bbox['local']['width'] / gw) * (bbox['local']['depth'] / gh)
        total = float(sv['total_volume_m3'])
        raw_sum = float((thick * cell_area).sum())
        if raw_sum > 0:
            thick *= total / raw_sum

        cats = {c['id']: c for c in mc['categories']}
        breakdown = {}
        for i, (k, col) in enumerate(CLASS_KEYS, start=1):
            c = cats.get(i, {'area_ha': 0.0, 'percent': 0.0, 'name': k})
            breakdown[k] = {'count': int((classes == i).sum()), 'percent': c['percent'], 'areaHa': c['area_ha'],
                            'color': col, 'label': c['name'], 'range': c.get('range', '')}

        months[short] = {
            'key': short, 'name': mc['month'], 'monthNumber': code, 'year': mc['year'],
            'dateLabel': f"{mc['month']} {mc['year']}",
            'waterAreaHa': mc['water_area_ha'],
            'meanSiltScore': mc['mean_silt_score'],
            'sedimentIndexP5': mc['p5'], 'sedimentIndexP95': mc['p95'],
            'sentinel2ImageCount': mc['sentinel2_image_count'],
            'totalSiltVolumeM3': total, 'totalSiltVolumeMCM': round(total / 1e6, 4),
            'validPixels': int((class_grid > 0).sum()),
            'classificationBreakdown': breakdown,
            'classificationDataUrl': 'data:image/png;base64,' + base64.b64encode(png_c).decode(),
            'classificationPixelGrid': {'width': int(classes.shape[1]), 'height': int(classes.shape[0]),
                                        'values': ''.join(map(str, classes.astype(int).ravel()))},
            'volumeDataUrl': 'data:image/png;base64,' + base64.b64encode(png_v).decode(),
            'gridDimensions': {'width': gw, 'height': gh},
            'classGrid': class_grid.astype(int).tolist(),
            'thicknessGrid': np.round(thick, 3).tolist(),
            'apiKmlIds': {'classification': mc['kml_id'], 'volume': sv['kml_id']}
        }
        timeline.append({'key': short, 'month': mc['month'][:3], 'fullName': f"{mc['month']} {mc['year']}",
                         'volumeM3': total, 'volumeMCM': round(total / 1e6, 4), 'meanScore': mc['mean_silt_score'],
                         'waterAreaHa': mc['water_area_ha'], 'isPeak': False, 'isMonsoon': short in MONSOON})
        print(f"{mc['month']:9s} images {mc['sentinel2_image_count']}  water {mc['water_area_ha']:7.1f} ha  "
              f"score {mc['mean_silt_score']:.3f}  volume {total / 1e6:6.2f} M m3 (relative)  "
              f"classes % {[breakdown[k]['percent'] for k, _ in CLASS_KEYS]}")

    if not timeline:
        sys.exit('No months in the JalNetra responses')

    # Monsoon cloud months: interpolate June→October JalNetra maps (not invented December).
    monsoon_note = ''
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from fill_pimpalgaon_monsoon_silt import fill_series as fill_monsoon
        stub = {'months': months, 'volumeLegend': {'maxVal': vmax}, 'bbox': bbox,
                'year': cls['year'], 'source': '', 'timeline': []}
        fill_monsoon(stub)
        months = stub['months']
        timeline = stub['timeline']
        monsoon_note = stub.get('source') or ''
    except Exception as exc:
        print(f'Could not fill monsoon months ({exc}); leaving JalNetra months only')

    peak = max(timeline, key=lambda m: m['volumeM3'])
    peak['isPeak'] = True
    latest = next((m['key'] for m in reversed(timeline) if not m.get('simulated')), timeline[-1]['key'])

    out = {
        'source': (f"JalNetra API /api/silt-classification and /api/silt-volume ({cls['period']}), "
                   f"Sentinel-2 monthly median at {cls['resolution_m']} m over the supplied AOI KML; "
                   'volume = silt score x pixel area x 1.0 m assumed layer thickness: a relative index, '
                   'not a surveyed sediment volume') + monsoon_note,
        'provider': 'JalNetra',
        'provenance': 'MODELLED',
        'targetReservoir': 'Pimpalgaon Joga Dam, Junnar, Pune',
        'analysisAreaHa': cls['analysis_area_ha'],
        'year': cls['year'],
        'bbox': bbox,
        'months': months,
        'timeline': timeline,
        'activeDefaultMonth': latest,
        'classificationLegend': [
            {'level': 1, 'label': 'Low Silt', 'color': '#22c55e', 'hex': '#00FF00', 'desc': 'Silt score <= 0.25'},
            {'level': 2, 'label': 'Moderate Silt', 'color': '#eab308', 'hex': '#FFFF00', 'desc': 'Silt score 0.25-0.50'},
            {'level': 3, 'label': 'High Silt', 'color': '#f97316', 'hex': '#FFA500', 'desc': 'Silt score 0.50-0.75'},
            {'level': 4, 'label': 'Very High Silt', 'color': '#ef4444', 'hex': '#FF0000', 'desc': 'Silt score > 0.75'}
        ],
        'volumeLegend': {'minVal': 0.0, 'midVal': round(vmax / 2, 2), 'maxVal': vmax, 'unit': 'm³ / 100m² pixel',
                         'thicknessMaxM': round(vmax / 100.0, 3), 'palette': ['#' + h.upper() for h in YLORBR]}
    }
    with open(OUT_FILE, 'w') as fh:
        json.dump(out, fh, separators=(',', ':'))
    print(f'Wrote {OUT_FILE} ({os.path.getsize(OUT_FILE) / 1e6:.1f} MB), {len(timeline)} months, '
          f'default {latest}, peak {peak["fullName"]}')


if __name__ == '__main__':
    main()
