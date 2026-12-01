"""
Build src/data/pimpalgaon_silt_series.json: a monthly Sentinel-2 silt series for
Pimpalgaon Joga reservoir in the same format as the Chapoli / Varthur series.

Source: Sentinel-2 L2A COGs from the Earth Search STAC (AWS open data), tile 43QCB.
For each month (Dec 2025 - Nov 2026) the clearest scenes are read at 20 m over the
reservoir and combined with a per-pixel median:
  valid  = SCL not cloud / cloud shadow / cirrus / saturated / no data
  water  = SCL water or MNDWI (green vs SWIR1) > 0.05, inside the OSM reservoir outline
  index  = NDTI (red - green) / (red + green), a standard suspended-sediment proxy
Classes split each month's index at 0.25 / 0.5 / 0.75 of that month's P5-P95, so the map
shows where silt concentrates that month. Scores (mean, volume) use the annual P5-P95 over
all months so the timeline compares months. 'Volume' is the score treated as a relative
thickness in metres per pixel - a relative index, not a measured silt volume.
"""
import base64
import json
import math
import os
from datetime import date
from io import BytesIO

import numpy as np
import rasterio
import requests
from matplotlib.path import Path
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.windows import from_bounds
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_JSON = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json')
OUT_FILE = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_silt_series.json')
STAC = 'https://earth-search.aws.element84.com/v1/search'
RES = 20.0
MAX_SCENES = 4
GRID_FACTOR = 4
VOL_MAX = 100.0
VOL_MID = 50.0
PAD_M = 200.0

CLASS_RGB = np.array([[0, 255, 0], [255, 255, 0], [255, 165, 0], [255, 0, 0]], dtype=np.uint8)
YLORBR = ['ffffe5', 'fff7bc', 'fee391', 'fec44f', 'fe9929', 'ec7014', 'cc4c02', '993404', '662506']
MONTHS = [  # (key, name, number, year)
    ('dec', 'December', '12', 2025), ('jan', 'January', '01', 2026), ('feb', 'February', '02', 2026),
    ('mar', 'March', '03', 2026), ('apr', 'April', '04', 2026), ('may', 'May', '05', 2026),
    ('jun', 'June', '06', 2026), ('jul', 'July', '07', 2026), ('aug', 'August', '08', 2026),
    ('sep', 'September', '09', 2026), ('oct', 'October', '10', 2026), ('nov', 'November', '11', 2026),
]
MONSOON = {'jun', 'jul', 'aug', 'sep'}

os.environ.setdefault('GDAL_DISABLE_READDIR_ON_OPEN', 'EMPTY_DIR')
os.environ.setdefault('CPL_VSIL_CURL_ALLOWED_EXTENSIONS', '.tif')
os.environ.setdefault('GDAL_HTTP_MULTIRANGE', 'YES')
os.environ.setdefault('GDAL_HTTP_MERGE_CONSECUTIVE_RANGES', 'YES')
to_wgs = Transformer.from_crs('EPSG:32643', 'EPSG:4326', always_xy=True)


def ramp(t):
    stops = np.array([[int(h[i:i + 2], 16) for i in (0, 2, 4)] for h in YLORBR], dtype=float)
    seg = len(stops) - 1
    f = np.clip(t, 0, 1) * seg
    i = np.minimum(f.astype(int), seg - 1)
    k = (f - i)[..., None]
    return (stops[i] * (1 - k) + stops[i + 1] * k).astype(np.uint8)


def search(bbox, start, end, max_cloud):
    q = {'collections': ['sentinel-2-l2a'], 'bbox': bbox, 'datetime': f'{start}T00:00:00Z/{end}T23:59:59Z',
         'limit': 100, 'query': {'eo:cloud_cover': {'lt': max_cloud}}}
    r = requests.post(STAC, json=q, timeout=60)
    r.raise_for_status()
    feats = [f for f in r.json()['features'] if f['properties'].get('grid:code', '').endswith('43QCB')]
    return sorted(feats, key=lambda f: f['properties']['eo:cloud_cover'])


def read_band(href, bounds, shape, nearest=False):
    with rasterio.open(href) as src:
        win = from_bounds(*bounds, transform=src.transform)
        return src.read(1, window=win, out_shape=shape, boundless=True, fill_value=0,
                        resampling=Resampling.nearest if nearest else Resampling.bilinear).astype(np.float32)


def main():
    d = json.load(open(DATA_JSON))
    ox, oy = d['origin']['x'], d['origin']['y']
    ring = np.array(d['tank']['coords_local'])
    e_ring, n_ring = ring[:, 0] + ox, oy - ring[:, 1]
    left = math.floor((e_ring.min() - PAD_M) / RES) * RES
    right = math.ceil((e_ring.max() + PAD_M) / RES) * RES
    bottom = math.floor((n_ring.min() - PAD_M) / RES) * RES
    top = math.ceil((n_ring.max() + PAD_M) / RES) * RES
    W, H = int((right - left) / RES), int((top - bottom) / RES)
    bounds = (left, bottom, right, top)
    print(f'Raster {W} x {H} at {RES:.0f} m over {bounds}')

    # reservoir mask (OSM outline, slightly dilated so the shoreline pixels count)
    cxs = left + (np.arange(W) + 0.5) * RES
    cys = top - (np.arange(H) + 0.5) * RES
    EE, NN = np.meshgrid(cxs, cys)
    inside = Path(np.column_stack([e_ring, n_ring])).contains_points(
        np.column_stack([EE.ravel(), NN.ravel()])).reshape(H, W)
    inside = ndimage.binary_dilation(inside, iterations=1)

    lon_w, lat_s = to_wgs.transform(left, bottom)
    lon_e, lat_n = to_wgs.transform(right, top)
    bbox_ll = [lon_w, lat_s, lon_e, lat_n]

    monthly = {}
    for key, name, num, year in MONTHS:
        start = date(year, int(num), 1)
        end = date(year + (num == '12'), 1 if num == '12' else int(num) + 1, 1)
        end = date.fromordinal(end.toordinal() - 1)
        feats = search(bbox_ll, start.isoformat(), end.isoformat(), 90 if key in MONSOON else 40)[:MAX_SCENES]
        if not feats:
            print(f'{name}: no scenes')
            continue
        ndti_stack, water_votes, valid_votes, dates = [], np.zeros((H, W)), np.zeros((H, W)), []
        for f in feats:
            a = f['assets']
            try:
                scl = read_band(a['scl']['href'], bounds, (H, W), nearest=True)
                g = read_band(a['green']['href'], bounds, (H, W))
                r = read_band(a['red']['href'], bounds, (H, W))
                sw = read_band(a['swir16']['href'], bounds, (H, W))
            except Exception as ex:  # noqa: BLE001
                print(f'  skip {f["id"]}: {ex}')
                continue
            valid = (scl > 1) & ~np.isin(scl, [3, 8, 9, 10]) & (g > 0) & (r > 0)
            mndwi = (g - sw) / np.maximum(g + sw, 1)
            wat = valid & inside & ((scl == 6) | (mndwi > 0.05))
            ndti = np.where(wat, (r - g) / np.maximum(r + g, 1), np.nan)
            ndti_stack.append(ndti)
            water_votes += wat
            valid_votes += valid & inside
            dates.append(f['properties']['datetime'][:10])
        if not ndti_stack:
            continue
        water = (water_votes >= np.maximum(1, valid_votes * 0.5)) & (valid_votes > 0)
        water = ndimage.binary_opening(water, iterations=1)
        with np.errstate(all='ignore'):
            ndti = np.nanmedian(np.stack(ndti_stack), axis=0)
        water &= np.isfinite(ndti)
        cover = water.sum() / max(1, inside.sum())
        print(f'{name} {year}: {len(dates)} scenes {dates}, water {water.sum() * RES * RES / 1e4:.0f} ha ({cover:.0%} of outline)')
        if water.sum() * RES * RES / 1e4 < 50:
            print('  too little clear water, skipped')
            continue
        monthly[key] = {'ndti': np.where(water, ndti, np.nan), 'water': water, 'dates': dates}

    if not monthly:
        raise SystemExit('No usable Sentinel-2 months')

    pooled = np.concatenate([m['ndti'][m['water']] for m in monthly.values()])
    p5, p95 = (float(v) for v in np.percentile(pooled, [5, 95]))
    print(f'Annual NDTI P5 {p5:.4f}  P95 {p95:.4f}')

    lx_min, lx_max = left - ox, right - ox
    lz_min, lz_max = -(top - oy), -(bottom - oy)
    bbox_info = {
        'wgs84': {'north': round(lat_n, 8), 'south': round(lat_s, 8), 'east': round(lon_e, 8), 'west': round(lon_w, 8)},
        'utm43n': {'minEasting': left, 'maxEasting': right, 'minNorthing': bottom, 'maxNorthing': top},
        'local': {'minX': round(lx_min, 2), 'maxX': round(lx_max, 2), 'minZ': round(lz_min, 2), 'maxZ': round(lz_max, 2),
                  'width': round(lx_max - lx_min, 2), 'depth': round(lz_max - lz_min, 2)}
    }

    months_data, timeline = {}, []
    pix_area = RES * RES
    for key, name, num, year in MONTHS:
        if key not in monthly:
            continue
        m = monthly[key]
        water = m['water']
        # volume / mean score: annual scale, so months compare on the timeline
        score = np.where(water, np.clip((m['ndti'] - p5) / (p95 - p5), 0, 1), 0.0)
        # classes: this month's own P5-P95, so each map shows where silt concentrates (as the GEE exports do)
        mp5, mp95 = (float(v) for v in np.percentile(m['ndti'][water], [5, 95]))
        mscore = np.clip((m['ndti'] - mp5) / max(mp95 - mp5, 1e-6), 0, 1)
        classes = np.where(water, 1 + np.digitize(mscore, [0.25, 0.5, 0.75]), 0).astype(np.uint8)
        counts = [int((classes == c).sum()) for c in (1, 2, 3, 4)]
        n_valid = int(water.sum())
        pcts = [round(c / n_valid * 100, 1) for c in counts]

        rgba_c = np.zeros((H, W, 4), np.uint8)
        rgba_v = np.zeros((H, W, 4), np.uint8)
        rgba_c[water, :3] = CLASS_RGB[classes[water] - 1]
        rgba_c[water, 3] = 255
        rgba_v[water, :3] = ramp(score[water])
        rgba_v[water, 3] = 255

        def png(a):
            buf = BytesIO()
            Image.fromarray(a, 'RGBA').save(buf, 'PNG', optimize=True)
            return 'data:image/png;base64,' + base64.b64encode(buf.getvalue()).decode('ascii')

        gh, gw = H // GRID_FACTOR, W // GRID_FACTOR
        blk = classes[:gh * GRID_FACTOR, :gw * GRID_FACTOR].reshape(gh, GRID_FACTOR, gw, GRID_FACTOR).swapaxes(1, 2).reshape(gh, gw, -1)
        votes = np.stack([(blk == c).sum(-1) for c in range(5)], -1)
        wet = votes[..., 1:].sum(-1)
        class_grid = np.where(wet * 2 >= blk.shape[-1], votes[..., 1:].argmax(-1) + 1, 0)
        sblk = score[:gh * GRID_FACTOR, :gw * GRID_FACTOR].reshape(gh, GRID_FACTOR, gw, GRID_FACTOR).swapaxes(1, 2).reshape(gh, gw, -1)
        thick = np.where(class_grid > 0, sblk.sum(-1) / np.maximum((sblk > 0).sum(-1), 1), 0.0)

        total_vol = round(float(score.sum() * pix_area), 1)
        mean_score = round(float(score[water].mean()), 4)
        area_ha = round(n_valid * pix_area / 1e4, 2)
        label = f'{name} {year}'
        months_data[key] = {
            'key': key, 'name': name, 'monthNumber': num, 'year': year, 'dateLabel': label,
            'waterAreaHa': area_ha, 'meanSiltScore': mean_score,
            'sedimentIndexP5': round(mp5, 4), 'sedimentIndexP95': round(mp95, 4),
            'totalSiltVolumeM3': total_vol, 'totalSiltVolumeMCM': round(total_vol / 1e6, 4),
            'validPixels': int((class_grid > 0).sum()),
            'sceneDates': m['dates'],
            'classificationBreakdown': {
                'low': {'count': counts[0], 'percent': pcts[0], 'color': '#22c55e', 'label': 'Low Silt'},
                'moderate': {'count': counts[1], 'percent': pcts[1], 'color': '#eab308', 'label': 'Moderate Silt'},
                'high': {'count': counts[2], 'percent': pcts[2], 'color': '#f97316', 'label': 'High Silt'},
                'veryHigh': {'count': counts[3], 'percent': pcts[3], 'color': '#ef4444', 'label': 'Very High Silt'}
            },
            'classificationDataUrl': png(rgba_c),
            'classificationPixelGrid': {'width': W, 'height': H, 'values': ''.join(map(str, classes.ravel()))},
            'volumeDataUrl': png(rgba_v),
            'gridDimensions': {'width': gw, 'height': gh},
            'classGrid': class_grid.astype(int).tolist(),
            'thicknessGrid': np.round(thick, 3).tolist()
        }
        timeline.append({'key': key, 'month': name[:3], 'fullName': label, 'volumeM3': total_vol,
                         'volumeMCM': round(total_vol / 1e6, 4), 'meanScore': mean_score, 'waterAreaHa': area_ha,
                         'isPeak': False, 'isMonsoon': key in MONSOON})
        print(f'  {label:15s} water {area_ha:7.1f} ha  mean {mean_score:.3f}  L/M/H/VH % {pcts}')

    peak = max(timeline, key=lambda t: t['volumeM3'])
    peak['isPeak'] = True
    payload = {
        'source': ('Sentinel-2 L2A (Earth Search, tile 43QCB): monthly median NDTI over SCL/MNDWI water inside the '
                   'OSM reservoir outline; classes relative within each month, volume on an annual scale; '
                   'relative silt index, not a measured silt volume'),
        'targetReservoir': 'Pimpalgaon Joga Dam, Junnar, Pune',
        'year': 2026,
        'bbox': bbox_info,
        'months': months_data,
        'timeline': timeline,
        'activeDefaultMonth': peak['key'],
        'classificationLegend': [
            {'level': 1, 'label': 'Low Silt', 'color': '#22c55e', 'hex': '#00FF00', 'desc': 'Clear to low suspended sediment'},
            {'level': 2, 'label': 'Moderate Silt', 'color': '#eab308', 'hex': '#FFFF00', 'desc': 'Moderate suspended sediment'},
            {'level': 3, 'label': 'High Silt', 'color': '#f97316', 'hex': '#FFA500', 'desc': 'High suspended sediment'},
            {'level': 4, 'label': 'Very High Silt', 'color': '#ef4444', 'hex': '#FF0000', 'desc': 'Very turbid, likely inflow or shallow deposit zone'}
        ],
        'volumeLegend': {'minVal': 0.0, 'midVal': VOL_MID, 'maxVal': VOL_MAX, 'unit': 'm³ / 100m² pixel',
                         'thicknessMaxM': round(VOL_MAX / 100.0, 3), 'palette': ['#' + h.upper() for h in YLORBR]}
    }
    with open(OUT_FILE, 'w') as f:
        json.dump(payload, f, separators=(',', ':'))
    print(f'Wrote {OUT_FILE} ({os.path.getsize(OUT_FILE) / 1e6:.1f} MB), {len(timeline)} months, peak {peak["fullName"]}')


if __name__ == '__main__':
    main()
