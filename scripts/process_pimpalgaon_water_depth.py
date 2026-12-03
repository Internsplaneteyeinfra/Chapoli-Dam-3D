"""
Process Pimpalgaon Joga Sentinel-2 relative depth KML into
src/data/pimpalgaon_water_depth.json for the PermanentWaterLayer.

The KML is a single GroundOverlay: light-cyan (shallow) → dark navy (deep),
depth range 0.5–24.07 m at ~83% reservoir fill (image date 2026-11-24).
"""

from __future__ import annotations

import base64
import json
import os
import re
from io import BytesIO

import numpy as np
import pyproj
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEPTH_KML = os.path.join(ROOT, 'data_raw', 'pimpalgaon', 'pimpalgaon_joga_dam_depth.kml')
OUT_FILE = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_water_depth.json')
ORIGIN_JSON = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json')

ALPHA_VALID = 128
GRID_FACTOR = 4  # ~overlay / 4 → manageable grid for the large basin
DEPTH_PALETTE = ['#BAE6FD', '#38BDF8', '#0369A1', '#0C2D5A']


def blue_depth_png(t: np.ndarray, alpha: np.ndarray) -> bytes:
    """Same Chapoli display ramp: skip near-white shallows (start ~22% into the palette)."""
    stops = np.array([[int(h[i:i + 2], 16) for i in (1, 3, 5)] for h in DEPTH_PALETTE], dtype=float)
    seg = len(stops) - 1
    # Match Chapoli permanent-water blues: skip pale fringe, keep mid-cyan (not all navy)
    t_vis = 0.18 + 0.62 * np.clip(t, 0, 1)
    pos = t_vis * seg
    idx = np.minimum(pos.astype(int), seg - 1)
    frac = (pos - idx)[..., None]
    rgb = stops[idx] * (1 - frac) + stops[idx + 1] * frac
    core = max(float(alpha.max()), 1.0)
    a = np.clip(alpha / core, 0, 1) * 255
    rgba = np.dstack([rgb, a]).round().astype(np.uint8)
    buf = BytesIO()
    Image.fromarray(rgba, 'RGBA').save(buf, format='PNG', optimize=True)
    return buf.getvalue()


def read_kml(path: str):
    with open(path, encoding='utf-8') as f:
        kml = f.read()
    b64 = re.search(r'base64,([^<]+)<', kml).group(1).strip()
    box = {
        k: float(re.search(rf'<(?:\w+:)?{k}>([-\d\.]+)</(?:\w+:)?{k}>', kml).group(1))
        for k in ('north', 'south', 'east', 'west')
    }
    desc = re.search(r'<(?:\w+:)?description>([^<]*)</', kml)
    name = re.search(r'<(?:\w+:)?name>([^<]*)</', kml)
    return {
        'png': base64.b64decode(b64),
        'box': box,
        'description': desc.group(1).strip() if desc else '',
        'name': name.group(1).strip() if name else ''
    }


def find(pattern, text, cast=float, default=None):
    m = re.search(pattern, text)
    return cast(m.group(1)) if m else default


def block_reduce(arr, factor, fn):
    h, w = arr.shape[:2]
    gh, gw = h // factor, w // factor
    blocks = arr[:gh * factor, :gw * factor].reshape(gh, factor, gw, factor)
    return fn(blocks.swapaxes(1, 2).reshape(gh, gw, factor * factor))


def main():
    if not os.path.exists(DEPTH_KML):
        raise SystemExit(f'Missing {DEPTH_KML}')

    with open(ORIGIN_JSON, encoding='utf-8') as f:
        origin = json.load(f)['origin']

    depth = read_kml(DEPTH_KML)
    box = depth['box']
    t_to_43 = pyproj.Transformer.from_crs('EPSG:4326', 'EPSG:32643', always_xy=True).transform
    x_min, y_min = t_to_43(box['west'], box['south'])
    x_max, y_max = t_to_43(box['east'], box['north'])
    lx_min = round(float(x_min - origin['x']), 2)
    lx_max = round(float(x_max - origin['x']), 2)
    lz_min = round(float(-(y_max - origin['y'])), 2)
    lz_max = round(float(-(y_min - origin['y'])), 2)
    bbox_info = {
        'wgs84': box,
        'utm43n': {
            'minEasting': round(x_min, 2), 'maxEasting': round(x_max, 2),
            'minNorthing': round(y_min, 2), 'maxNorthing': round(y_max, 2)
        },
        'local': {
            'minX': lx_min, 'maxX': lx_max, 'minZ': lz_min, 'maxZ': lz_max,
            'width': round(lx_max - lx_min, 2), 'depth': round(lz_max - lz_min, 2)
        }
    }

    desc = depth['description']
    water_area = find(r'Water area:\s*([\d\.]+)\s*ha', desc, default=0.0)
    depth_min = find(r'Depth range:\s*([\d\.]+)', desc, default=0.5)
    depth_max = find(r'Depth range:\s*[\d\.]+\s*-\s*([\d\.]+)', desc, default=24.07)

    rgba = np.array(Image.open(BytesIO(depth['png'])).convert('RGBA')).astype(float)
    alpha = rgba[:, :, 3]
    r, g, b = rgba[:, :, 0], rgba[:, :, 1], rgba[:, :, 2]
    # Water = opaque blue-cyan pixels (depth overlay already clipped to water)
    water_mask = (alpha >= ALPHA_VALID) & (b > 40) & (b >= r)

    # Light cyan (shallow) → dark navy (deep): invert mid-band brightness
    bright = (0.25 * r + 0.45 * g + 0.30 * b) / 255.0
    wet_bright = bright[water_mask]
    lo, hi = float(np.percentile(wet_bright, 2)), float(np.percentile(wet_bright, 98))
    t = np.clip((hi - bright) / max(hi - lo, 1e-6), 0, 1)  # 0 shallow .. 1 deep
    depth_full = np.where(water_mask, depth_min + t * (depth_max - depth_min), 0.0)

    mask_grid = block_reduce(water_mask.astype(int), GRID_FACTOR, lambda blk: blk.sum(-1) * 2 >= blk.shape[-1])
    depth_grid = block_reduce(
        depth_full, GRID_FACTOR,
        lambda blk: blk.sum(-1) / np.maximum((blk > 0).sum(-1), 1)
    )
    depth_grid = np.where(mask_grid, depth_grid, 0.0)

    grid_h, grid_w = mask_grid.shape
    cell_area = (bbox_info['local']['width'] / grid_w) * (bbox_info['local']['depth'] / grid_h)
    px_area = (bbox_info['local']['width'] / water_mask.shape[1]) * (bbox_info['local']['depth'] / water_mask.shape[0])
    wet = depth_full[water_mask]

    payload = {
        'source': 'Sentinel-2 relative band-ratio depth (Pimpalgaon Joga Dam)',
        'targetReservoir': 'Pimpalgaon Joga Dam, Junnar, Pune',
        'fillPercent': 83,
        'water': {
            'name': depth['name'],
            'description': desc,
            'imageDate': find(r'Image date:\s*([\d-]+)', desc, str, ''),
            'waterAreaHa': round(water_area, 2),
            'dataUrl': 'data:image/png;base64,' + base64.b64encode(
                blue_depth_png(t, alpha)).decode('ascii')
        },
        'depth': {
            'name': depth['name'],
            'description': desc,
            'imageDate': find(r'Image date:\s*([\d-]+)', desc, str, ''),
            'analysisDate': find(r'Analysis date:\s*([\d-]+)', desc, str, ''),
            'minDepthM': depth_min,
            'maxDepthM': depth_max,
            'meanDepthM': round(float(wet.mean()), 2) if wet.size else 0.0,
            'relativeVolumeMCM': round(float(wet.sum() * px_area) / 1e6, 3),
            'palette': DEPTH_PALETTE,
            'dataUrl': 'data:image/png;base64,' + base64.b64encode(
                blue_depth_png(t, alpha)).decode('ascii')
        },
        'bbox': bbox_info,
        'gridDimensions': {'width': int(grid_w), 'height': int(grid_h)},
        'waterGrid': mask_grid.astype(int).tolist(),
        'depthGrid': np.round(depth_grid, 2).tolist()
    }

    os.makedirs(os.path.dirname(OUT_FILE), exist_ok=True)
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        json.dump(payload, f)

    print(f"Water: {water_area:.2f} ha reported, {water_mask.sum() * px_area / 1e4:.1f} ha in overlay | "
          f"grid {grid_w}x{grid_h}, wet cells {int(mask_grid.sum())} (~{mask_grid.sum() * cell_area / 1e4:.1f} ha)")
    print(f"Depth: {depth_min}-{depth_max} m (83% full), mean {payload['depth']['meanDepthM']} m, "
          f"relative volume {payload['depth']['relativeVolumeMCM']} MCM")
    print(f"Wrote {OUT_FILE} ({os.path.getsize(OUT_FILE) / 1e6:.2f} MB)")


if __name__ == '__main__':
    main()
