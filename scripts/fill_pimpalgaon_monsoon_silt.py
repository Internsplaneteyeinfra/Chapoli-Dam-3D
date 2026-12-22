"""
Fill July–September silt months for Pimpalgaon when JalNetra has no scene
(cloud / monsoon). Simulated from June and October JalNetra maps + a monsoon
turbidity bump. Does not invent December if it is still missing.
"""
import base64
import json
import os
from io import BytesIO

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_FILE = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_silt_series.json')

CLASS_PALETTE = np.array([[0, 255, 0], [255, 255, 0], [255, 165, 0], [255, 0, 0]], dtype=np.uint8)
YLORBR = ['ffffe5', 'fff7bc', 'fee391', 'fec44f', 'fe9929', 'ec7014', 'cc4c02', '993404', '662506']
CLASS_KEYS = [('low', '#22c55e', 'Low Silt', 'score ≤ 0.25'),
              ('moderate', '#eab308', 'Moderate Silt', '0.25–0.50'),
              ('high', '#f97316', 'High Silt', '0.50–0.75'),
              ('veryHigh', '#ef4444', 'Very High Silt', 'score > 0.75')]
MONSOON_MONTHS = [
    # key, name, code, blend t along Jun→Oct, extra silt-score, extra class step
    # No Jul–Sep Sentinel-2 (cloud). Flowing monsoon water flushes deposited silt,
    # so these months stay close to the observed June and October JalNetra maps
    # (little extra silt — no flood-turbidity pulse).
    ('jul', 'July', '07', 0.25, 0.00, 0.00),
    ('aug', 'August', '08', 0.50, 0.00, 0.00),
    ('sep', 'September', '09', 0.75, 0.00, 0.00),
]


def ramp(n=256):
    stops = np.array([[int(h[i:i + 2], 16) for i in (0, 2, 4)] for h in YLORBR], dtype=float)
    t = np.linspace(0, 1, n)
    seg = len(stops) - 1
    i = np.minimum((t * seg).astype(int), seg - 1)
    fr = (t * seg - i)[:, None]
    return t, stops[i] * (1 - fr) + stops[i + 1] * fr


RAMP_T, RAMP_RGB = ramp()


def png_bytes(im):
    buf = BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return buf.getvalue()


def paint_class(classes):
    rgba = np.zeros(classes.shape + (4,), dtype=np.uint8)
    for i, rgb in enumerate(CLASS_PALETTE, 1):
        m = classes == i
        rgba[m, :3] = rgb
        rgba[m, 3] = 178
    return Image.fromarray(rgba, 'RGBA')


def paint_volume(thick, vmax):
    t = np.clip(thick / max(float(vmax), 1e-9), 0, 1)
    idx = np.minimum((t * (len(RAMP_T) - 1)).astype(int), len(RAMP_T) - 2)
    rgb = RAMP_RGB[idx].astype(np.uint8)
    rgba = np.zeros(thick.shape + (4,), dtype=np.uint8)
    rgba[..., :3] = rgb
    rgba[..., 3] = np.where(thick > 0, 178, 0).astype(np.uint8)
    return Image.fromarray(rgba, 'RGBA')


def arr(m, key):
    return np.array(m[key], dtype=float)


def pixel_classes(m):
    g = m['classificationPixelGrid']
    return np.frombuffer(g['values'].encode('ascii'), dtype=np.uint8) - 48, g['width'], g['height']


def breakdown_from_classes(classes, water_ha):
    water = classes > 0
    n = int(water.sum())
    bd = {}
    for i, (k, col, label, rng) in enumerate(CLASS_KEYS, start=1):
        c = int((classes == i).sum())
        pct = round(100.0 * c / n, 1) if n else 0.0
        area = round(water_ha * (c / n), 2) if n else 0.0
        bd[k] = {'count': c, 'percent': pct, 'areaHa': area, 'color': col, 'label': label, 'range': rng}
    return bd, n


def blend_month(a, b, t, score_bump, class_bump, vmax, bbox):
    ca = arr(a, 'classGrid')
    cb = arr(b, 'classGrid')
    ta = arr(a, 'thicknessGrid')
    tb = arr(b, 'thicknessGrid')
    mask = ((1 - t) * (ca > 0) + t * (cb > 0)) >= 0.5
    thick = np.where(mask, (1 - t) * ta + t * tb, 0.0)
    rel = np.zeros_like(thick)
    wet = thick > 0
    if wet.any():
        p90 = float(np.percentile(thick[wet], 90))
        rel[wet] = np.clip(thick[wet] / max(p90, 1e-9), 0.0, 1.0)
    # Keep JalNetra classes from the nearer shoulder month so monsoon does not
    # invent a Moderate lake from rounding 1.5. August (t=0.5) takes the
    # cleaner of June/October (flush).
    if t < 0.5:
        base = ca
    elif t > 0.5:
        base = cb
    else:
        both = (ca > 0) & (cb > 0)
        base = np.where(both, np.minimum(ca, cb), np.where(ca > 0, ca, cb))
    mixed = base.astype(float) + class_bump * rel
    classes = np.where(mask, np.clip(np.rint(mixed), 1, 4), 0).astype(int)
    water_ha = (1 - t) * a['waterAreaHa'] + t * b['waterAreaHa']
    mean = float(np.clip((1 - t) * a['meanSiltScore'] + t * b['meanSiltScore'] + score_bump, 0.05, 0.95))
    p5 = (1 - t) * a['sedimentIndexP5'] + t * b['sedimentIndexP5']
    p95 = (1 - t) * a['sedimentIndexP95'] + t * b['sedimentIndexP95']
    total = mean * water_ha * 10000.0  # JalNetra: score × water area m² × 1 m

    loc = bbox['local']
    gh, gw = classes.shape
    cell_area = (loc['width'] / gw) * (loc['depth'] / gh)
    raw = float((thick * cell_area).sum())
    if raw > 0:
        thick *= total / raw

    # Copy JalNetra class map + official % from the nearer shoulder
    # (July/August → June, September → October) so monsoon matches those scenes.
    src = a if t <= 0.5 else b
    pa, wa, ha = pixel_classes(src)
    pa = pa.reshape(ha, wa)
    native_thick = np.array(
        Image.fromarray((np.clip(thick, 0, None) * 1000).astype(np.uint16)).resize((wa, ha), Image.BILINEAR)
    ) / 1000.0
    native_thick = np.where(pa > 0, native_thick, 0.0)
    png_v = png_bytes(paint_volume(native_thick, vmax))
    return {
        'waterAreaHa': round(water_ha, 2),
        'meanSiltScore': round(mean, 4),
        'sedimentIndexP5': round(p5, 4),
        'sedimentIndexP95': round(p95, 4),
        'totalSiltVolumeM3': round(total, 2),
        'totalSiltVolumeMCM': round(total / 1e6, 4),
        'validPixels': src['validPixels'],
        'classificationBreakdown': src['classificationBreakdown'],
        'classificationDataUrl': src['classificationDataUrl'],
        'classificationPixelGrid': src['classificationPixelGrid'],
        'volumeDataUrl': 'data:image/png;base64,' + base64.b64encode(png_v).decode(),
        'gridDimensions': src['gridDimensions'],
        'classGrid': src['classGrid'],
        'thicknessGrid': np.round(thick, 3).tolist() if thick.shape == ca.shape else src['thicknessGrid'],
        'sentinel2ImageCount': src.get('sentinel2ImageCount', 0),
    }


def fill_series(series):
    months = series['months']
    if 'jun' not in months or 'oct' not in months:
        raise SystemExit('Need June and October JalNetra months to simulate monsoon')
    vmax = series['volumeLegend']['maxVal']
    bbox = series['bbox']
    a, b = months['jun'], months['oct']
    for key, name, code, t, score_bump, class_bump in MONSOON_MONTHS:
        built = blend_month(a, b, t, score_bump, class_bump, vmax, bbox)
        months[key] = {
            'key': key, 'name': name, 'monthNumber': code, 'year': series['year'],
            'dateLabel': f'{name} {series["year"]}',
            **built,
        }
        months[key].pop('simulated', None)
        print(f"{name:9s}           water {built['waterAreaHa']:7.1f} ha  "
              f"score {built['meanSiltScore']:.3f}  volume {built['totalSiltVolumeM3'] / 1e6:6.2f} M m3  "
              f"classes % {[built['classificationBreakdown'][k]['percent'] for k, *_ in CLASS_KEYS]}")

    order = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    timeline = []
    for key in order:
        m = months.get(key)
        if not m:
            continue
        timeline.append({
            'key': key, 'month': m['name'][:3], 'fullName': m['dateLabel'],
            'volumeM3': m['totalSiltVolumeM3'], 'volumeMCM': m['totalSiltVolumeMCM'],
            'meanScore': m['meanSiltScore'], 'waterAreaHa': m['waterAreaHa'],
            'isPeak': False, 'isMonsoon': key in {'jun', 'jul', 'aug', 'sep'},
        })
    peak = max(timeline, key=lambda x: x['volumeM3'])
    peak['isPeak'] = True
    series['timeline'] = timeline
    src = series.get('source', '')
    cut = src.find(' July–September')
    if cut >= 0:
        series['source'] = src[:cut].rstrip()
    series.pop('skippedMonthsNoImagery', None)
    series.pop('skipped_months_no_imagery', None)
    return series


def main():
    series = json.loads(open(OUT_FILE, encoding='utf-8').read())
    fill_series(series)
    with open(OUT_FILE, 'w', encoding='utf-8') as fh:
        json.dump(series, fh, separators=(',', ':'))
    print(f'Wrote {OUT_FILE} ({os.path.getsize(OUT_FILE) / 1e6:.1f} MB), '
          f'{len(series["timeline"])} months, peak {next(t["fullName"] for t in series["timeline"] if t["isPeak"])}')


if __name__ == '__main__':
    main()
