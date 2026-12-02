"""
Build the Pimpalgaon Joga Dam digital twin data.

Inputs
  data_raw/pimpalgaon/Pimpalgaon_joga_box.kml        terrain extent (supplied box KML)
  data_raw/pimpalgaon/Pimpalgaon_joga_reservoir.kml  supplied AOI outline of the reservoir
  data_raw/pimpalgaon/osm/osm_raw.json               OpenStreetMap download
                                                      (scripts/fetch_pimpalgaon_osm_api.py)

Outputs
  src/data/pimpalgaon_data.json        terrain grid, reservoir, dam, storage curve, specs
  src/data/pimpalgaon_vegetation.json  trees placed from OSM wood/forest/scrub, rivers, villages
  src/data/pimpalgaon_osm.json         OSM buildings, roads, waterways, saddle dam, place labels
  public/pimpalgaon-depth-bathymetry.html  depth viewer (built from the Varthur page template)

Terrain is the FABDEM V1-2 DTM (forest and buildings removed Copernicus DEM, 30 m) for the
box, from the JalNetra API (POST /api/fabdem-dtm-raw, saved as
data_raw/pimpalgaon/FABDEM_DTM_Pimpalgaon_box_raw.tif; fetch_pimpalgaon_fabdem.py).
Cells outside the KML clip are filled from AWS Terrain Tiles (SRTM).
FABDEM shows the reservoir as a flat surface (~684.5 m). SRTM (Feb 2000) caught it lower
(~678 m), so the bank between the two levels is taken from SRTM (DERIVED), and only the
bed below the SRTM surface is MODELLED: a valley floor that falls from the head of the
reservoir to the river bed just below the dam, meeting side slopes extrapolated from the
banks. It is not a hydrographic survey. The reservoir shoreline is the OSM 'Pimpalgaon Joga Reservoir'
multipolygon (islands removed); the dam is the OSM 'Pimpalgaon Joge Dam' way.
"""
import base64
import colorsys
import json
import math
import os
import re
import xml.etree.ElementTree as ET
from io import BytesIO

import numpy as np
import rasterio
import requests
from matplotlib.path import Path
from PIL import Image
from pyproj import Transformer
from scipy import ndimage
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'data_raw', 'pimpalgaon')
BOX_KML = os.path.join(RAW, 'Pimpalgaon_joga_box.kml')
AOI_KML = os.path.join(RAW, 'Pimpalgaon_joga_reservoir.kml')
OSM_JSON = os.path.join(RAW, 'osm', 'osm_raw.json')
FABDEM_TIF = os.path.join(RAW, 'FABDEM_DTM_Pimpalgaon_box_raw.tif')
OUT_DATA = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_data.json')
OUT_VEG = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_vegetation.json')
OUT_OSM = os.path.join(ROOT, 'src', 'data', 'pimpalgaon_osm.json')
BATHY_TEMPLATE = os.path.join(ROOT, 'public', 'varthur-depth-bathymetry.html')
OUT_BATHY = os.path.join(ROOT, 'public', 'pimpalgaon-depth-bathymetry.html')

TILE_ZOOM = 14
GRID_STEP = 30.0           # metres; matches SRTM's 1 arc-second spacing
MAIN_DAM_WAY = 1302226048  # OSM 'Pimpalgaon Joge Dam' (height 28.6 m)
OSM_DAM_HEIGHT_M = 28.6
M_TO_FT = 3.28084

# Maharashtra WRD daily reservoir storage report, 02/12/2026 07:27 AM (Pimpalgaon Joge).
# Volumes are official; the matching water levels are read off this model's storage curve.
WRD = {
    'date': '02/12/2026 07:27 AM',
    'timestamp': '2026-12-02T07:27:00+05:30',
    'gross_mcm': 235.34,         # designed gross storage
    'live_mcm': 110.15,          # designed live storage
    'dead_mcm': 125.19,          # designed dead storage
    'today_gross_mcm': 205.52,
    'today_live_mcm': 80.32,
    'today_live_pct': 72.92,
    'last_year_live_pct': 90.81,
    'dam_height_m': 28.6,        # above lowest foundation
    'dam_length_m': 1560.0,
}
RNG = np.random.default_rng(20261201)

to_utm = Transformer.from_crs('EPSG:4326', 'EPSG:32643', always_xy=True)
to_wgs = Transformer.from_crs('EPSG:32643', 'EPSG:4326', always_xy=True)


# ---------------------------------------------------------------- inputs
def kml_ring(path):
    root = ET.parse(path).getroot()
    for elem in root.iter():
        if '}' in elem.tag:
            elem.tag = elem.tag.split('}', 1)[1]
    text = root.find('.//coordinates').text.strip()
    return [[float(p.split(',')[0]), float(p.split(',')[1])] for p in text.split()]


def lon2px(lon, z):
    return (np.asarray(lon) + 180.0) / 360.0 * (256 * 2 ** z)


def lat2px(lat, z):
    s = np.sin(np.radians(np.asarray(lat)))
    return (0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * (256 * 2 ** z)


def fetch_mosaic(west, south, east, north, z):
    tile = 256
    x0 = int(math.floor(float(lon2px(west, z)) / tile))
    x1 = int(math.floor(float(lon2px(east, z)) / tile))
    y0 = int(math.floor(float(lat2px(north, z)) / tile))
    y1 = int(math.floor(float(lat2px(south, z)) / tile))
    mosaic = np.zeros(((y1 - y0 + 1) * tile, (x1 - x0 + 1) * tile), dtype=np.float32)
    print(f'Fetching terrarium z{z} tiles {x1 - x0 + 1} x {y1 - y0 + 1}')
    sess = requests.Session()
    sess.headers['User-Agent'] = 'reservoir-digital-twin terrain build'
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            url = f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{tx}/{ty}.png'
            resp = sess.get(url, timeout=60)
            resp.raise_for_status()
            arr = np.asarray(Image.open(BytesIO(resp.content)).convert('RGB')).astype(np.float32)
            elev = arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0 - 32768.0
            mosaic[(ty - y0) * tile:(ty - y0 + 1) * tile, (tx - x0) * tile:(tx - x0 + 1) * tile] = elev
    # SRTM voids come through as large negative values: fill from the nearest valid pixel
    bad = (mosaic < 0) | (mosaic > 3000)
    if bad.any():
        idx = ndimage.distance_transform_edt(bad, return_distances=False, return_indices=True)
        mosaic = mosaic[tuple(idx)]
        print(f'  filled {int(bad.sum())} void pixels')
    return mosaic, x0 * tile, y0 * tile


def sample_mosaic(mosaic, ox, oy, z, lon, lat):
    px = lon2px(lon, z) - ox - 0.5
    py = lat2px(lat, z) - oy - 0.5
    h, w = mosaic.shape
    px = np.clip(px, 0, w - 1.001)
    py = np.clip(py, 0, h - 1.001)
    x0 = np.floor(px).astype(int)
    y0 = np.floor(py).astype(int)
    fx = px - x0
    fy = py - y0
    return (mosaic[y0, x0] * (1 - fx) * (1 - fy) + mosaic[y0, x0 + 1] * fx * (1 - fy)
            + mosaic[y0 + 1, x0] * (1 - fx) * fy + mosaic[y0 + 1, x0 + 1] * fx * fy)


def fabdem_sampler(mosaic, mox, moy):
    """Bilinear lon/lat sampler over the FABDEM GeoTIFF; clip-mask zeros are filled from SRTM."""
    with rasterio.open(FABDEM_TIF) as src:
        arr = src.read(1).astype(np.float64)
        t = src.transform
    rows, cols = np.indices(arr.shape)
    plon = t.c + (cols + 0.5) * t.a
    plat = t.f + (rows + 0.5) * t.e
    bad = ~np.isfinite(arr) | (arr <= 0)
    arr[bad] = sample_mosaic(mosaic, mox, moy, TILE_ZOOM, plon[bad], plat[bad])
    print(f'FABDEM {arr.shape[1]} x {arr.shape[0]} px, {int(bad.sum())} clip-mask px filled from SRTM')

    def sample(lon, lat):
        lon = np.asarray(lon, float)
        lat = np.asarray(lat, float)
        shape = lon.shape
        lon, lat = lon.ravel(), lat.ravel()
        c = (lon - t.c) / t.a - 0.5
        r = (lat - t.f) / t.e - 0.5
        inside = (c >= 0) & (c <= arr.shape[1] - 1) & (r >= 0) & (r <= arr.shape[0] - 1)
        v = ndimage.map_coordinates(arr, [np.clip(r, 0, arr.shape[0] - 1), np.clip(c, 0, arr.shape[1] - 1)], order=1)
        return np.where(inside, v, sample_mosaic(mosaic, mox, moy, TILE_ZOOM, lon, lat)).reshape(shape)
    return sample


def densify(pts, step):
    out = []
    for i in range(len(pts) - 1):
        a, b = np.asarray(pts[i], float), np.asarray(pts[i + 1], float)
        n = max(1, int(math.ceil(np.linalg.norm(b - a) / step)))
        for k in range(n):
            out.append(a + (b - a) * k / n)
    out.append(np.asarray(pts[-1], float))
    return np.array(out)


def ring_area_centroid(ring):
    x = np.asarray([p[0] for p in ring])
    y = np.asarray([p[1] for p in ring])
    cross = x[:-1] * y[1:] - x[1:] * y[:-1]
    a2 = cross.sum()
    return abs(a2) / 2.0, (x[:-1] + x[1:]) @ cross / (3 * a2), (y[:-1] + y[1:]) @ cross / (3 * a2)


def assemble_rings(members):
    """Join multipolygon member ways into closed rings."""
    segs = [[(p['lon'], p['lat']) for p in m['geometry']] for m in members if len(m.get('geometry', [])) >= 2]
    rings = []
    while segs:
        ring = segs.pop(0)
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == ring[-1]:
                    ring += s[1:]
                elif s[-1] == ring[-1]:
                    ring += s[::-1][1:]
                elif s[-1] == ring[0]:
                    ring = s[:-1] + ring
                elif s[0] == ring[0]:
                    ring = s[::-1][:-1] + ring
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        if ring[0] != ring[-1]:
            ring.append(ring[0])
        if len(ring) >= 4:
            rings.append(ring)
    return rings


def element_polygons(e):
    """(outer rings, inner rings) in lon/lat for a closed way or multipolygon relation."""
    if e['type'] == 'way':
        g = [(p['lon'], p['lat']) for p in e.get('geometry', [])]
        if len(g) >= 4 and g[0] == g[-1]:
            return [g], []
        return [], []
    if e['type'] == 'relation':
        outers = assemble_rings([m for m in e.get('members', []) if m.get('role') == 'outer'])
        inners = assemble_rings([m for m in e.get('members', []) if m.get('role') == 'inner'])
        return outers, inners
    return [], []


# ---------------------------------------------------------------- main build
def main():
    box = kml_ring(BOX_KML)
    aoi = kml_ring(AOI_KML)
    osm = json.load(open(OSM_JSON, encoding='utf-8'))['elements']

    reservoir_rel = next(e for e in osm if e['type'] == 'relation' and e.get('tags', {}).get('water') == 'reservoir')
    res_outers, res_inners = element_polygons(reservoir_rel)
    res_outer = max(res_outers, key=len)
    dam_way = next(e for e in osm if e['type'] == 'way' and e['id'] == MAIN_DAM_WAY)

    # Local frame: origin at the reservoir centroid (UTM 43N), x east, z south
    ox_u, oy_u = to_utm.transform(*np.array(res_outer).T)
    res_area, cx, cy = ring_area_centroid(list(zip(ox_u, oy_u)))
    origin_lon, origin_lat = to_wgs.transform(cx, cy)
    print(f'Origin {cx:.2f} E {cy:.2f} N  ({origin_lon:.6f}, {origin_lat:.6f})  reservoir {res_area / 1e4:.1f} ha')

    def to_local(lonlat):
        arr = np.asarray(lonlat, float)
        e, n = to_utm.transform(arr[:, 0], arr[:, 1])
        return np.column_stack([e - cx, -(n - cy)])

    res_local = to_local(res_outer)
    inner_local = [to_local(r) for r in res_inners]
    aoi_local = to_local(aoi)
    box_local = to_local(box)

    # Grid over the box
    min_x = math.floor(box_local[:, 0].min() / GRID_STEP) * GRID_STEP
    max_x = math.ceil(box_local[:, 0].max() / GRID_STEP) * GRID_STEP
    min_z = math.floor(box_local[:, 1].min() / GRID_STEP) * GRID_STEP
    max_z = math.ceil(box_local[:, 1].max() / GRID_STEP) * GRID_STEP
    xs = np.arange(min_x, max_x + GRID_STEP * 0.5, GRID_STEP)
    zs = np.arange(min_z, max_z + GRID_STEP * 0.5, GRID_STEP)
    nr, nc = len(zs), len(xs)
    XX, ZZ = np.meshgrid(xs, zs)
    glon, glat = to_wgs.transform(cx + XX, cy - ZZ)
    print(f'Grid {nr} x {nc} = {nr * nc} cells at {GRID_STEP:.0f} m')

    lons = [p[0] for p in box]
    lats = [p[1] for p in box]
    mosaic, mox, moy = fetch_mosaic(min(lons) - 0.01, min(lats) - 0.01, max(lons) + 0.01, max(lats) + 0.01, TILE_ZOOM)
    srtm = sample_mosaic(mosaic, mox, moy, TILE_ZOOM, glon, glat).astype(np.float64)
    dtm = fabdem_sampler(mosaic, mox, moy)
    raw = dtm(glon, glat).astype(np.float64)  # FABDEM terrain

    pts = np.column_stack([XX.ravel(), ZZ.ravel()])
    in_res = Path(res_local).contains_points(pts).reshape(nr, nc)
    for ring in inner_local:
        in_res &= ~Path(ring).contains_points(pts).reshape(nr, nc)

    def flat_water(surface):
        """Dominant flat level inside the reservoir and its (largest) connected footprint."""
        vals, counts = np.unique(np.round(surface[in_res] * 2) / 2, return_counts=True)
        level = float(vals[int(np.argmax(counts))])
        mask = ndimage.binary_opening(in_res & (surface <= level + 0.75), iterations=1)
        lab, nlab = ndimage.label(mask)
        if nlab > 1:
            sizes = ndimage.sum(mask, lab, range(1, nlab + 1))
            mask = lab == (1 + int(np.argmax(sizes)))
        return level, mask

    w_srtm, water = flat_water(srtm)       # SRTM, Feb 2000
    w_fab, fab_water = flat_water(raw)     # FABDEM (Copernicus DEM epoch)
    fab_water |= water
    print(f'SRTM water surface {w_srtm:.2f} m ({water.sum() * GRID_STEP ** 2 / 1e4:.0f} ha), '
          f'FABDEM water surface {w_fab:.2f} m ({fab_water.sum() * GRID_STEP ** 2 / 1e4:.0f} ha)')

    # Full reservoir level from the terrain along the OSM shoreline
    shore = densify(res_outer, 0.00015)
    shore_elev = dtm(shore[:, 0], shore[:, 1])
    above = shore_elev[shore_elev > w_fab + 0.5]
    frl_shore = round(float(np.median(above)) * 4) / 4 if above.size else w_fab + 3
    print(f'Shoreline terrain median {np.median(shore_elev):.2f}, above-water median -> {frl_shore:.2f} m')

    # Dam: crest from the terrain along the OSM way, river bed just downstream
    dam_ll = [(p['lon'], p['lat']) for p in dam_way['geometry']]
    dam_local = to_local(dam_ll)
    if dam_local[0, 1] > dam_local[-1, 1]:
        dam_local = dam_local[::-1]
        dam_ll = dam_ll[::-1]
    north_ab, south_ab = dam_local[0], dam_local[-1]
    crest_pts = densify(dam_ll, 0.0001)
    crest_elev = dtm(crest_pts[:, 0], crest_pts[:, 1])
    axis = south_ab - north_ab
    crest_len = float(sum(np.linalg.norm(dam_local[i + 1] - dam_local[i]) for i in range(len(dam_local) - 1)))
    normal = np.array([-axis[1], axis[0]]) / np.linalg.norm(axis)
    mid = (north_ab + south_ab) / 2
    if normal @ (-mid) < 0:  # make it point into the reservoir (towards the origin)
        normal = -normal
    down = []
    for t in np.linspace(0.15, 0.85, 15):
        for d in np.arange(120, 700, 30):
            p = north_ab + axis * t - normal * d
            e, n = cx + p[0], cy - p[1]
            lo, la = to_wgs.transform(e, n)
            down.append(float(dtm(lo, la)))
    river_below = float(np.percentile(down, 3))
    crest_srtm = float(np.percentile(crest_elev, 90))
    top_of_dam = round(max(crest_srtm, river_below + OSM_DAM_HEIGHT_M, frl_shore + 2.0) * 2) / 2
    deepest = round(min(river_below, w_srtm - 2.0), 2)
    print(f'Dam crest FABDEM p90 {crest_srtm:.2f}, river below dam {river_below:.2f}, '
          f'top of dam {top_of_dam:.2f}, crest length {crest_len:.0f} m')

    # ------------------------------------------------ modelled bed under the SRTM water
    step = GRID_STEP
    shore_dist = ndimage.distance_transform_edt(water) * step
    gy, gx = np.gradient(raw, step)
    slope = np.hypot(gx, gy)
    # banks: SRTM ground 60-300 m from the SRTM water and above the drawdown flats
    sgy, sgx = np.gradient(srtm, step)
    srtm_slope = np.hypot(sgx, sgy)
    bank_d = ndimage.distance_transform_edt(~water) * step
    band = (~water) & (bank_d >= 60) & (bank_d <= 300) & (srtm > w_srtm + 2) & (srtm < w_srtm + 40)
    side_slope = float(np.clip(np.percentile(srtm_slope[band], 60), 0.03, 0.25))

    idx = -np.ones((nr, nc), dtype=int)
    wr, wc = np.where(water)
    idx[wr, wc] = np.arange(len(wr))
    rows, cols, wts = [], [], []
    for dr, dc in [(0, 1), (1, 0), (1, 1), (1, -1)]:
        r2, c2 = wr + dr, wc + dc
        ok = (r2 >= 0) & (r2 < nr) & (c2 >= 0) & (c2 < nc)
        ok[ok] &= water[r2[ok], c2[ok]]
        a, b = idx[wr[ok], wc[ok]], idx[r2[ok], c2[ok]]
        wgt = step * math.hypot(dr, dc)
        rows += [a, b]
        cols += [b, a]
        wts += [np.full(a.size, wgt)] * 2
    graph = coo_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))),
                       shape=(len(wr), len(wr))).tocsr()
    # seeds: water cells within 150 m of the dam axis
    wp = np.column_stack([xs[wc], zs[wr]])
    rel = wp - north_ab
    tproj = np.clip(rel @ axis / (axis @ axis), 0, 1)
    dist_axis = np.linalg.norm(rel - np.outer(tproj, axis), axis=1)
    seeds = np.where(dist_axis <= 150)[0]
    if seeds.size == 0:
        seeds = np.argsort(dist_axis)[:20]
    geo = dijkstra(graph, indices=seeds, min_only=True)
    reach = np.isfinite(geo)
    dmax = float(np.percentile(geo[reach], 97))
    floor = deepest + (w_srtm - 0.6 - deepest) * np.clip(geo / dmax, 0, 1) ** 0.85
    floor[~reach] = w_srtm - 1.0
    side = w_srtm - side_slope * shore_dist[wr, wc]
    bed_w = np.minimum(np.maximum(floor, side), w_srtm - 0.3)

    bed = raw.copy()
    # bank between the SRTM and FABDEM water lines: SRTM saw it dry in Feb 2000
    ring = fab_water & ~water
    bed[ring] = np.minimum(srtm[ring], w_fab - 0.3)
    bed[wr, wc] = bed_w
    sm = ndimage.gaussian_filter(bed, 1.0)
    bed[fab_water] = np.minimum(sm[fab_water], w_fab - 0.3)
    bed[water] = np.minimum(bed[water], w_srtm - 0.3)
    deepest_bed = float(bed[water].min())
    print(f'Side slope {side_slope:.3f}, valley length {dmax:.0f} m, modelled bed min {deepest_bed:.2f} m')

    # ------------------------------------------------ reservoir footprint
    # The OSM outline is the water at the FABDEM epoch (~684.5 m) and is cut straight where the
    # OSM download stops. At higher levels the water spreads further, so the footprint is the
    # outline plus all terrain inside the supplied AOI, upstream of the dam, that is connected to
    # it at or below the dam top. Storage is summed over this footprint exactly as the app does.
    aoi_mask = Path(aoi_local).contains_points(pts).reshape(nr, nc)
    ax_len = float(np.linalg.norm(axis))
    side = (axis[0] * (ZZ - north_ab[1]) - axis[1] * (XX - north_ab[0])) / ax_len
    origin_side = np.sign(axis[0] * (0 - north_ab[1]) - axis[1] * (0 - north_ab[0]))
    upstream = side * origin_side > -2.0
    flood = (bed <= top_of_dam) & upstream & aoi_mask
    lab, _ = ndimage.label(flood)
    ids = np.unique(lab[in_res & flood])
    res_mask = in_res | np.isin(lab, ids[ids > 0])
    print(f'Reservoir footprint {res_mask.sum() * step * step / 1e4:.0f} ha '
          f'(OSM outline {in_res.sum() * step * step / 1e4:.0f} ha, AOI {aoi_mask.sum() * step * step / 1e4:.0f} ha)')

    datum = math.floor(float(raw.min()) - 2.0)

    # ------------------------------------------------ land cover colours from OSM
    lc = landcover(osm, to_local, pts, nr, nc, raw, slope, w_fab, in_res)

    # ------------------------------------------------ cells, meshes
    def rnd(v):
        return round(float(v), 2)

    cells, verts, raw_verts, grid, raw_grid, colors = [], [], [], [], [], []
    for r in range(nr):
        row, rrow = [], []
        for c in range(nc):
            e = rnd(bed[r, c])
            re_ = rnd(raw[r, c])
            lx, lz = rnd(xs[c]), rnd(zs[r])
            row.append(e)
            rrow.append(re_)
            verts += [lx, e, lz]
            raw_verts += [lx, re_, lz]
            cells.append({
                'row': r, 'col': c,
                'x': rnd(cx + xs[c]), 'y': rnd(cy - zs[r]),
                'localX': lx, 'localZ': lz,
                'elevation': e, 'rawFabdemElevation': re_,
                'isValid': True, 'inTank': bool(res_mask[r, c]),
                'provenance': 'MODELLED' if water[r, c] else ('DERIVED' if fab_water[r, c] else 'OBSERVED')
            })
            colors += [round(float(v), 3) for v in lc[r, c]]
        grid.append(row)
        raw_grid.append(rrow)

    cell_area = step * step
    tank_bed = bed[res_mask]

    def volume_at(h):
        sub = tank_bed[tank_bed <= h]
        return float((h - sub).sum() * cell_area), int(sub.size)

    def level_for(target_mcm):
        """Water level (m) at which the reservoir footprint holds target_mcm (bisection, same sum as the app)."""
        lo, hi = float(tank_bed.min()), top_of_dam + 10.0
        for _ in range(60):
            mid_h = (lo + hi) / 2
            if volume_at(mid_h)[0] / 1e6 < target_mcm:
                lo = mid_h
            else:
                hi = mid_h
        return round((lo + hi) / 2, 2)

    # Official WRD volumes -> levels on this terrain
    frl = level_for(WRD['gross_mcm'])
    mddl = level_for(WRD['dead_mcm'])
    today_level = level_for(WRD['today_gross_mcm'])
    print(f'WRD calibration: FRL {frl:.2f} m (gross {WRD["gross_mcm"]}), MDDL {mddl:.2f} m (dead {WRD["dead_mcm"]}), '
          f'today {today_level:.2f} m (gross {WRD["today_gross_mcm"]}); shoreline estimate was {frl_shore:.2f} m')

    storage = []
    levels = set(round(float(h), 2) for h in np.arange(math.floor(deepest_bed * 2) / 2, top_of_dam + 0.01, 0.25))
    levels |= {frl, mddl, today_level}
    for h in sorted(levels):
        vol, n = volume_at(h)
        storage.append({
            'elevation': h, 'submergedCells': n,
            'area_m2': round(n * cell_area, 1), 'area_ha': round(n * cell_area / 1e4, 2),
            'volume_m3': round(vol, 1), 'volume_mcm': round(vol / 1e6, 4)
        })
    at_frl = next(s for s in storage if s['elevation'] == frl)
    at_today = next(s for s in storage if s['elevation'] == today_level)
    print(f'Storage at FRL {frl}: {at_frl["volume_mcm"]:.2f} MCM over {at_frl["area_ha"]:.0f} ha; '
          f'max depth {frl - deepest_bed:.2f} m ({(frl - deepest_bed) * M_TO_FT:.1f} ft)')

    # default transect: from the far head of the reservoir down the valley to the dam
    far = int(np.argmax(np.where(reach, geo, -1)))
    transect = {
        'start': [rnd(xs[wc[far]]), rnd(zs[wr[far]])],
        'end': [rnd(mid[0] + normal[0] * 120), rnd(mid[1] + normal[1] * 120)],
        'name': 'Reservoir head to Pimpalgaon Joge Dam'
    }

    lon_b = [p[0] for p in res_outer]
    lat_b = [p[1] for p in res_outer]
    res_e, res_n = to_utm.transform(np.array(lon_b), np.array(lat_b))
    perim = float(np.sum(np.hypot(np.diff(res_e), np.diff(res_n))))
    elevs = bed.ravel()

    data = {
        'origin': {'x': round(cx, 2), 'y': round(cy, 2), 'lon': round(origin_lon, 6), 'lat': round(origin_lat, 6), 'crs': 'EPSG:32643'},
        'tank': {
            'area_m2': round(res_area, 2), 'area_ha': round(res_area / 1e4, 2), 'perimeter_m': round(perim, 2),
            'bounds_32643': [round(float(res_e.min()), 2), round(float(res_n.min()), 2), round(float(res_e.max()), 2), round(float(res_n.max()), 2)],
            'coords_wgs84': [[round(p[0], 7), round(p[1], 7)] for p in res_outer],
            'coords_local': [[rnd(p[0]), rnd(p[1])] for p in res_local]
        },
        'aoi_local': [[rnd(p[0]), rnd(p[1])] for p in aoi_local],
        'dam_geometry': {
            'name': 'Pimpalgaon Joge Dam',
            'type': (f'Earthfill dam: {WRD["dam_height_m"]} m above lowest foundation, {WRD["dam_length_m"]:.0f} m long '
                     '(official); axis drawn from the OSM dam way'),
            'topOfDam_m': top_of_dam,
            'crestLength_m': round(crest_len, 1),
            'calculatedCrestLength_m': round(float(np.linalg.norm(axis)), 1),
            'crestWidth_m': 8.0,
            'structuralHeight_m': OSM_DAM_HEIGHT_M,
            'deepestBedLevel_m': rnd(deepest_bed),
            'spillwayCrest_m': frl,
            'spillwayType': 'Not mapped in OSM (crest drawn at full reservoir level)',
            'maxHeadOverSpillway_m': 0.0,
            'maxWaterLevel_m': frl,
            'fullReservoirLevel_m': frl,
            'minDrawdownLevel_m': mddl,
            'northAbutmentLocal': [rnd(north_ab[0]), rnd(north_ab[1])],
            'southAbutmentLocal': [rnd(south_ab[0]), rnd(south_ab[1])],
            'upstreamSlope': 2.5,
            'downstreamSlope': 2.0,
            'status': 'DERIVED_FROM_OSM_AND_SRTM'
        },
        'dem': {
            'width': nc, 'height': nr, 'crs': 'EPSG:32643',
            'bounds': {'left': float(min_x + cx), 'bottom': float(-max_z + cy), 'right': float(max_x + cx), 'top': float(-min_z + cy)},
            'dx': step, 'dy': step, 'nodata': -32768.0,
            'totalCells': nr * nc, 'validCells': nr * nc, 'nodataCells': 0,
            'minElevation': rnd(elevs.min()), 'maxElevation': rnd(elevs.max()),
            'meanElevation': rnd(elevs.mean()), 'medianElevation': rnd(np.median(elevs)),
            'rawDemValidCells': nr * nc, 'rawDemTotalCells': nr * nc, 'contourLevels': 0,
            'verticalDatum_m': float(datum),
            'sourceDtm': ('FABDEM V1-2 DTM, 30 m, raw (no smoothing), clipped to the supplied box KML via the '
                          'JalNetra API /api/fabdem-dtm-raw; SRTM fills outside the clip. FABDEM shows the reservoir '
                          f'surface at {w_fab:.1f} m: the bank down to the {w_srtm:.1f} m SRTM (Feb 2000) water line '
                          'is SRTM ground, the bed below that is modelled.')
        },
        'dem_grid': grid,
        'raw_fabdem_grid': raw_grid,
        'cells': cells,
        'mesh_data': {'vertices': verts, 'colors': [], 'indices': []},
        'raw_mesh_data': {'vertices': raw_verts, 'colors': [], 'indices': []},
        'landcover_colors': colors,
        'contours': [],
        'storage_curve': storage,
        'default_transect': transect,
        'baseline_specs': {
            'reservoirName': 'Pimpalgaon Joga Dam',
            'location': 'Junnar, Pune district, Maharashtra',
            'river': 'Pushpavati',
            'catchmentArea_km2': 0,
            'grossStorage_MCM': WRD['gross_mcm'],
            'grossStorage_Hamts': round(WRD['gross_mcm'] * 100, 2),
            'liveStorage_MCM': WRD['live_mcm'],
            'liveStorage_Hamts': round(WRD['live_mcm'] * 100, 2),
            'deadStorage_MCM': WRD['dead_mcm'],
            'deadStorage_Hamts': round(WRD['dead_mcm'] * 100, 2),
            'frl_m': frl,
            'mddl_m': mddl,
            'topOfDam_m': top_of_dam,
            'damLength_m': WRD['dam_length_m'],
            'damHeight_m': WRD['dam_height_m'],
            'foundationLevel_m': round(top_of_dam - WRD['dam_height_m'], 2),
            'deepestBedLevel_m': rnd(deepest_bed),
            'submergenceArea_ha': at_frl['area_ha'],
            'sourceAttribution': (
                f'Storage volumes from the Maharashtra WRD daily reservoir report ({WRD["date"]}): gross '
                f'{WRD["gross_mcm"]} Mcum, live {WRD["live_mcm"]} Mcum, dead {WRD["dead_mcm"]} Mcum; dam height '
                f'{WRD["dam_height_m"]} m and length {WRD["dam_length_m"]:.0f} m. FRL, MDDL and today\'s level are '
                'the levels at which this model holds those volumes (WRD reports volume, not level). '
                'Reservoir shoreline, dam, bridges, buildings, roads and vegetation from OpenStreetMap '
                '(© OpenStreetMap contributors, ODbL). Terrain from FABDEM V1-2 (via the JalNetra API) '
                f'with SRTM for the bank exposed in Feb 2000; the bed below the {w_srtm:.1f} m SRTM water '
                'surface is modelled, not a hydrographic survey.')
        },
        'live_telemetry': {
            'damId': 'pimpalgaon',
            'reportedLevel_m': today_level,
            'reportedStorage_Hamts': round(WRD['today_gross_mcm'] * 100, 2),
            'reportedStorage_MCM': WRD['today_gross_mcm'],
            'liveStorage_MCM': WRD['today_live_mcm'],
            'livePercent': WRD['today_live_pct'],
            'lastYearLivePercent': WRD['last_year_live_pct'],
            'deadLevel_m': mddl,
            'fullLevel_m': frl,
            'maxStorage_Hamts': round(WRD['gross_mcm'] * 100, 2),
            'discharge_cumecs': 0.0,
            'lastObservation': WRD['date'],
            'source': 'Maharashtra WRD daily reservoir storage report',
            'status': 'WRD_DAILY_REPORT',
            'levelNote': 'Level read off the model storage curve at the reported gross storage',
            'fetchTimestamp': WRD['timestamp']
        }
    }
    with open(OUT_DATA, 'w') as f:
        json.dump(data, f, separators=(',', ':'))
    print(f'Wrote {OUT_DATA} ({os.path.getsize(OUT_DATA) / 1e6:.1f} MB)')

    surface = bed.copy()

    def elev_at(px, pz):
        c = np.clip((np.atleast_1d(np.asarray(px, float)) - min_x) / step, 0, nc - 1.001)
        r = np.clip((np.atleast_1d(np.asarray(pz, float)) - min_z) / step, 0, nr - 1.001)
        return ndimage.map_coordinates(surface, [r, c], order=1)

    def in_grid(p):
        p = np.atleast_2d(p)
        return (p[:, 0] >= xs[0]) & (p[:, 0] <= xs[-1]) & (p[:, 1] >= zs[0]) & (p[:, 1] <= zs[-1])

    def inside_reservoir(p):
        """True where a feature must not be drawn: under the reservoir or off the terrain grid."""
        p = np.atleast_2d(p)
        m = Path(res_local).contains_points(p)
        for ring in inner_local:
            m &= ~Path(ring).contains_points(p)
        return m | ~in_grid(p)

    inside_reservoir.in_grid = in_grid

    def reservoir_only(p):
        p = np.atleast_2d(p)
        m = Path(res_local).contains_points(p)
        for ring in inner_local:
            m &= ~Path(ring).contains_points(p)
        return m

    inside_reservoir.water_only = reservoir_only

    build_osm_features(osm, to_local, elev_at, inside_reservoir, data['origin'], frl)
    build_vegetation(osm, to_local, elev_at, inside_reservoir, lc_class_fn(osm, to_local), data['origin'],
                     slope, xs, zs, min_x, min_z, step, raw, w_fab, frl)
    build_bathymetry_page(bed, res_mask, frl, xs, zs, cx, cy, step, min_x, min_z, nr, nc)


# ---------------------------------------------------------------- land cover
LC_PRIORITY = ['water', 'residential', 'forest', 'scrub', 'orchard', 'farmland', 'grass', 'rock']
LC_COLORS = {
    'water': (0.33, 0.52, 0.62),
    'residential': (0.62, 0.56, 0.48),
    'forest': (0.17, 0.33, 0.15),
    'scrub': (0.38, 0.42, 0.22),
    'orchard': (0.27, 0.45, 0.20),
    'farmland': (0.47, 0.55, 0.27),
    'grass': (0.55, 0.55, 0.33),
    'rock': (0.42, 0.38, 0.33),
}


def osm_class(tags):
    lu, nat = tags.get('landuse'), tags.get('natural')
    if nat == 'water' and tags.get('water') != 'reservoir':
        return 'water'
    if lu in ('residential', 'village_green') or tags.get('place') in ('village', 'hamlet'):
        return 'residential'
    if lu == 'forest' or nat == 'wood':
        return 'forest'
    if nat in ('scrub', 'heath'):
        return 'scrub'
    if lu == 'orchard':
        return 'orchard'
    if lu in ('farmland', 'farmyard', 'meadow'):
        return 'farmland'
    if lu == 'grass' or nat == 'grassland':
        return 'grass'
    if nat == 'bare_rock':
        return 'rock'
    return None


def osm_area_polys(osm, to_local):
    out = []
    for e in osm:
        cls = osm_class(e.get('tags', {}))
        if not cls:
            continue
        outers, inners = element_polygons(e)
        for o in outers:
            out.append((cls, to_local(o), [to_local(i) for i in inners]))
    return out


def lc_class_fn(osm, to_local):
    polys = osm_area_polys(osm, to_local)
    paths = [(cls, Path(o), [Path(i) for i in ins], o.min(0), o.max(0)) for cls, o, ins in polys]

    def classify(p):
        p = np.atleast_2d(p)
        out = np.array([None] * len(p), dtype=object)
        for cls in LC_PRIORITY[::-1]:
            for c2, path, ins, lo, hi in paths:
                if c2 != cls:
                    continue
                box = np.all((p >= lo) & (p <= hi), axis=1)
                if not box.any():
                    continue
                m = np.zeros(len(p), bool)
                m[box] = path.contains_points(p[box])
                for ip in ins:
                    m[box] &= ~ip.contains_points(p[box])
                out[m] = cls
        return out
    return classify


def landcover(osm, to_local, pts, nr, nc, raw, slope, w_srtm, in_res):
    """Per-cell RGB: OSM land use where mapped, else a Deccan plateau mosaic by height and slope."""
    noise = ndimage.gaussian_filter(RNG.standard_normal((nr, nc)), 2.0)
    noise = (noise - noise.min()) / (np.ptp(noise) + 1e-9)
    fine = ndimage.gaussian_filter(RNG.standard_normal((nr, nc)), 0.8)
    fine = (fine - fine.min()) / (np.ptp(fine) + 1e-9)
    rgb = np.zeros((nr, nc, 3))
    rel = raw - w_srtm
    # lowland fields: rabi crops green, fallow ochre, mixed with noise
    crop = np.array([0.40, 0.56, 0.25])
    fallow = np.array([0.60, 0.53, 0.36])
    olive = np.array([0.45, 0.49, 0.28])
    dry = np.array([0.62, 0.58, 0.38])
    rock = np.array(LC_COLORS['rock'])
    t = np.clip(noise, 0, 1)[..., None]
    lowland = crop * (1 - t) + fallow * t
    upland = olive * (1 - t) + dry * t
    hw = np.clip((rel - 25) / 90, 0, 1)[..., None]
    rgb = lowland * (1 - hw) + upland * hw
    steep = np.clip((slope - 0.35) / 0.35, 0, 1)[..., None]
    rgb = rgb * (1 - steep) + (rock * 0.6 + olive * 0.4) * steep
    # drawdown band between the SRTM water surface and the full level: bare silt / grass
    draw = in_res & (rel > 0.5)
    rgb[draw] = np.array([0.55, 0.50, 0.38])
    classify = lc_class_fn(osm, to_local)
    cls = classify(pts).reshape(nr, nc)
    for name, col in LC_COLORS.items():
        m = (cls == name) & ~in_res
        if m.any():
            rgb[m] = np.array(col)
    rgb *= (0.92 + 0.16 * fine)[..., None]
    print('Land cover cells:', {k: int((cls == k).sum()) for k in LC_COLORS})
    return np.clip(rgb, 0, 1)


# ---------------------------------------------------------------- OSM features
ROAD_STYLE = {
    'trunk': (9.0, '#f2b45c'), 'primary': (8.0, '#f4c46e'), 'secondary': (7.0, '#f6d48c'),
    'tertiary': (6.0, '#ece4cf'), 'unclassified': (5.0, '#e2dccb'), 'residential': (4.5, '#d9d3c4'),
    'service': (3.5, '#d3ccbd'), 'track': (3.0, '#b49a72'), 'path': (1.8, '#a88f6a')
}
BUILDING_HEIGHT = {'house': 4.2, 'residential': 5.0, 'yes': 4.5, 'school': 6.5, 'temple': 9.0,
                   'religious': 8.0, 'commercial': 6.0, 'industrial': 7.0, 'shed': 3.2, 'farm': 4.0,
                   'farm_auxiliary': 3.2, 'hut': 3.0, 'apartments': 12.0}
ROOFS = ['#b5542d', '#9c4a2a', '#8f8a84', '#a3a19c', '#6f8fa8', '#c9c2b4']


def display_name(tags):
    for k in ('name:en', 'name'):
        if tags.get(k):
            return tags[k]
    return None


def build_osm_features(osm, to_local, elev_at, inside_reservoir, origin, frl):
    buildings, roads, waterways, places, dams, bridges = [], [], [], [], [], []
    for e in osm:
        tags = e.get('tags', {})
        geom = e.get('geometry')
        if tags.get('building') and e['type'] == 'way' and geom and len(geom) >= 4:
            loc = to_local([(p['lon'], p['lat']) for p in geom])[:-1]
            if inside_reservoir(loc).any():
                continue
            base = float(np.min(elev_at(loc[:, 0], loc[:, 1])))
            kind = tags['building']
            if 'height' in tags:
                try:
                    h = float(re.sub('[^0-9.]', '', tags['height']))
                except ValueError:
                    h = BUILDING_HEIGHT.get(kind, 4.5)
            elif 'building:levels' in tags:
                try:
                    h = float(tags['building:levels']) * 3.2
                except ValueError:
                    h = BUILDING_HEIGHT.get(kind, 4.5)
            else:
                h = BUILDING_HEIGHT.get(kind, 4.5)
            buildings.append({'id': e['id'], 'kind': kind, 'name': display_name(tags),
                              'base': round(base, 2), 'height': round(h, 1),
                              'roof': ROOFS[e['id'] % len(ROOFS)],
                              'footprint': [[round(float(x), 1), round(float(z), 1)] for x, z in loc]})
        elif tags.get('highway') and tags.get('bridge') not in (None, 'no') and geom:
            # Bridge deck: straight grade between the abutments, clear of the ground and of full level
            line = densify(to_local([(p['lon'], p['lat']) for p in geom]), 8.0)
            if not inside_reservoir.in_grid(line).all():
                continue
            ground = elev_at(line[:, 0], line[:, 1])
            dist = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
            span = max(float(dist[-1]), 1.0)
            ends = ground[[0, -1]]
            deck = ends[0] + (ends[-1] - ends[0]) * dist / span
            over_water = bool(inside_reservoir.water_only(line).any())
            # rise from each abutment at no more than an 8 % grade
            ramp = np.minimum(ends[0] + 0.08 * dist, ends[-1] + 0.08 * (span - dist))
            if over_water:
                deck = np.maximum(deck, np.minimum(frl + 3.0, ramp))
            deck = np.maximum(deck, np.minimum(ground + 1.5, ramp))
            width, color = ROAD_STYLE.get(tags['highway'], (6.0, '#e2dccb'))
            label = display_name(tags) or (f"{tags['ref']} bridge" if tags.get('ref') else None)
            bridges.append({'id': e['id'], 'kind': tags['highway'], 'name': label, 'width': width + 2.0,
                            'color': color, 'lengthM': round(span, 1), 'overReservoir': over_water,
                            'points': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(d), 2), round(float(g), 2)]
                                       for p, d, g in zip(line, deck, ground)]})
            print(f'  bridge {e["id"]} {tags["highway"]} {label or ""} {span:.0f} m, deck {deck.min():.1f}-{deck.max():.1f} m, '
                  f'ground min {ground.min():.1f} m{" over reservoir" if over_water else ""}')
        elif tags.get('highway') in ROAD_STYLE and geom:
            line = densify(to_local([(p['lon'], p['lat']) for p in geom]), 20.0)
            keep = ~inside_reservoir(line)
            if keep.sum() < 2:
                continue
            width, color = ROAD_STYLE[tags['highway']]
            if tags.get('waterway') == 'dam':
                width, color = 9.0, '#d8c9a3'
            el = elev_at(line[:, 0], line[:, 1])
            roads.append({'id': e['id'], 'kind': tags['highway'], 'name': display_name(tags), 'width': width,
                          'color': color, 'onDam': tags.get('waterway') == 'dam',
                          'points': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(h), 2), bool(k)]
                                     for p, h, k in zip(line, el, keep)]})
        elif tags.get('waterway') in ('river', 'stream', 'canal', 'drain') and geom:
            line = densify(to_local([(p['lon'], p['lat']) for p in geom]), 25.0)
            keep = ~inside_reservoir(line)
            if keep.sum() < 2:
                continue
            el = elev_at(line[:, 0], line[:, 1])
            waterways.append({'id': e['id'], 'kind': tags['waterway'], 'name': display_name(tags),
                              'width': {'river': 14.0, 'canal': 5.0}.get(tags['waterway'], 4.0),
                              'points': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(h), 2), bool(k)]
                                         for p, h, k in zip(line, el, keep)]})
        elif tags.get('waterway') in ('dam', 'weir') and e['id'] != MAIN_DAM_WAY and geom:
            line = densify(to_local([(p['lon'], p['lat']) for p in geom]), 15.0)
            line = line[inside_reservoir.in_grid(line)]  # keep on-grid points
            if len(line) < 2:
                continue
            el = elev_at(line[:, 0], line[:, 1])
            dams.append({'id': e['id'], 'kind': tags['waterway'], 'name': display_name(tags) or (
                'Saddle dam' if tags['waterway'] == 'dam' else 'Weir'),
                'points': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(h), 2)] for p, h in zip(line, el)]})
        if e['type'] == 'node' and (tags.get('place') in ('village', 'hamlet', 'town') or tags.get('natural') == 'peak'):
            name = display_name(tags)
            if not name:
                continue
            p = to_local([(e['lon'], e['lat'])])[0]
            if not inside_reservoir.in_grid(p)[0]:
                continue  # off the terrain grid
            places.append({'name': name, 'kind': 'peak' if tags.get('natural') == 'peak' else tags['place'],
                           'x': round(float(p[0]), 1), 'z': round(float(p[1]), 1),
                           'elevation': round(float(elev_at(p[0], p[1])[0]), 1)})
        elif e['type'] == 'way' and tags.get('place') in ('village', 'hamlet') and display_name(tags) and geom:
            loc = to_local([(p['lon'], p['lat']) for p in geom])
            p = loc.mean(0)
            if inside_reservoir(p)[0]:
                continue
            places.append({'name': display_name(tags), 'kind': tags['place'], 'x': round(float(p[0]), 1),
                           'z': round(float(p[1]), 1), 'elevation': round(float(elev_at(p[0], p[1])[0]), 1)})
    out = {'source': 'OpenStreetMap (© OpenStreetMap contributors, ODbL)', 'origin': origin,
           'buildings': buildings, 'roads': roads, 'waterways': waterways, 'dams': dams, 'bridges': bridges,
           'places': places}
    with open(OUT_OSM, 'w', encoding='utf-8') as f:
        json.dump(out, f, separators=(',', ':'), ensure_ascii=False)
    print(f'OSM layer: {len(buildings)} buildings, {len(bridges)} bridges, {len(roads)} roads, {len(waterways)} waterways, '
          f'{len(dams)} other dams/weirs, {len(places)} labels ({os.path.getsize(OUT_OSM) / 1e3:.0f} kB)')


# ---------------------------------------------------------------- vegetation
PALETTE = {
    'large_canopy': ['#2c4a22', '#33522a', '#3b5a2c', '#2f4f26', '#405f30'],     # banyan, mango, peepal
    'medium_forest': ['#46652d', '#4f6e33', '#5a7536', '#677a38', '#73803d'],    # teak, neem, ain (some yellowing)
    'small_tree': ['#5d7d39', '#6a8640', '#768d45', '#5a7537', '#82904a'],       # young teak, karanj, babul
    'shrub': ['#6b7a3e', '#788647', '#858c50', '#5f6f3b', '#8f9157'],            # lantana, karvand, dry scrub
}


def build_vegetation(osm, to_local, elev_at, inside_reservoir, classify, origin, slope, xs, zs, min_x, min_z,
                     step, raw, w_srtm, frl):
    trees = []

    def add(points, mix):
        if len(points) == 0:
            return
        points = np.asarray(points)
        ok = ~inside_reservoir(points)
        points = points[ok]
        if len(points) == 0:
            return
        el = elev_at(points[:, 0], points[:, 1])
        dry = el > frl + 0.5
        points, el = points[dry], el[dry]
        kinds = RNG.choice(list(mix.keys()), size=len(points), p=np.array(list(mix.values())) / sum(mix.values()))
        for p, h0, kind in zip(points, el, kinds):
            if kind == 'large_canopy':
                h = RNG.uniform(11, 17); cr = h * RNG.uniform(0.42, 0.58)
            elif kind == 'medium_forest':
                h = RNG.uniform(7, 12); cr = h * RNG.uniform(0.40, 0.58)
            elif kind == 'small_tree':
                h = RNG.uniform(4, 7.5); cr = h * RNG.uniform(0.45, 0.65)
            else:
                h = RNG.uniform(1.6, 3.4); cr = h * RNG.uniform(0.65, 0.95)
            trees.append((float(p[0]), float(p[1]), float(h0), round(float(h), 2), round(float(cr), 2), str(kind)))

    def sample_poly(poly, holes, density_m2, cap):
        lo, hi = poly.min(0), poly.max(0)
        area = abs(ring_area_centroid([tuple(p) for p in poly])[0])
        n = int(min(cap, area / density_m2))
        if n <= 0:
            return []
        cand = lo + RNG.random((n * 2, 2)) * (hi - lo)
        m = Path(poly).contains_points(cand)
        for hole in holes:
            m &= ~Path(hole).contains_points(cand)
        return cand[m][:n]

    polys = osm_area_polys(osm, to_local)
    forest = [p for p in polys if p[0] == 'forest']
    scrub = [p for p in polys if p[0] == 'scrub']
    resid = [p for p in polys if p[0] in ('residential', 'orchard')]
    forest_area = sum(ring_area_centroid([tuple(q) for q in p[1]])[0] for p in forest)
    f_density = max(350.0, forest_area / 16000)
    for _, o, ins in forest:
        add(sample_poly(o, ins, f_density, 4000), {'large_canopy': 0.25, 'medium_forest': 0.5, 'small_tree': 0.2, 'shrub': 0.05})
    for _, o, ins in scrub:
        add(sample_poly(o, ins, 1400.0, 1500), {'shrub': 0.6, 'small_tree': 0.35, 'medium_forest': 0.05})
    for _, o, ins in resid:
        add(sample_poly(o, ins, 900.0, 600), {'large_canopy': 0.45, 'medium_forest': 0.35, 'small_tree': 0.2})

    # riparian belts along rivers and streams outside the reservoir
    rip = []
    for e in osm:
        tags = e.get('tags', {})
        if tags.get('waterway') in ('river', 'stream') and e.get('geometry'):
            line = densify(to_local([(p['lon'], p['lat']) for p in e['geometry']]), 22.0)
            for i in range(len(line) - 1):
                if RNG.random() < 0.55:
                    d = line[i + 1] - line[i]
                    nrm = np.array([-d[1], d[0]]) / (np.linalg.norm(d) + 1e-9)
                    rip.append(line[i] + nrm * RNG.uniform(-28, 28))
    add(rip[:3500], {'large_canopy': 0.35, 'medium_forest': 0.4, 'small_tree': 0.15, 'shrub': 0.1})

    # village groves around mapped settlements
    grove = []
    for e in osm:
        tags = e.get('tags', {})
        if e['type'] == 'node' and tags.get('place') in ('village', 'hamlet'):
            c = to_local([(e['lon'], e['lat'])])[0]
            n = 70 if tags['place'] == 'village' else 35
            rr = np.sqrt(RNG.random(n)) * (260 if tags['place'] == 'village' else 160)
            th = RNG.random(n) * 2 * math.pi
            grove += list(c + np.column_stack([rr * np.cos(th), rr * np.sin(th)]))
    add(grove, {'large_canopy': 0.4, 'medium_forest': 0.4, 'small_tree': 0.2})

    # scattered field-boundary trees and hill scrub over unmapped ground
    n_fields = 11000
    cand = np.column_stack([RNG.uniform(xs[0], xs[-1], n_fields), RNG.uniform(zs[0], zs[-1], n_fields)])
    cls = classify(cand)
    cand = cand[cls == None]  # noqa: E711  (unmapped by OSM)
    c = np.clip(((cand[:, 0] - min_x) / step).astype(int), 0, len(xs) - 1)
    r = np.clip(((cand[:, 1] - min_z) / step).astype(int), 0, len(zs) - 1)
    rel = raw[r, c] - w_srtm
    steep = slope[r, c] > 0.45
    low = (rel < 40) & ~steep
    keep_low = low & (RNG.random(len(cand)) < 0.55)
    add(cand[keep_low], {'large_canopy': 0.25, 'medium_forest': 0.35, 'small_tree': 0.3, 'shrub': 0.1})
    hill = (~low) & (RNG.random(len(cand)) < 0.45)
    add(cand[hill], {'shrub': 0.55, 'small_tree': 0.35, 'medium_forest': 0.1})

    out_trees = []
    counts = {}
    for i, (x, z, el, h, cr, kind) in enumerate(trees, start=1):
        e, n = origin['x'] + x, origin['y'] - z
        lon, lat = to_wgs.transform(e, n)
        counts[kind] = counts.get(kind, 0) + 1
        out_trees.append({'id': i, 'lat': round(lat, 6), 'lon': round(lon, 6), 'utmX': round(e, 1), 'utmY': round(n, 1),
                          'localX': round(x, 1), 'localZ': round(z, 1), 'elevation': round(el, 2),
                          'height': h, 'crownRadius': cr, 'type': kind,
                          'color': PALETTE[kind][i % len(PALETTE[kind])]})
    hs = [t['height'] for t in out_trees]
    payload = {
        'totalTrees': len(out_trees), 'crs': 'EPSG:32643', 'origin': origin,
        'heightStats': {'minHeight_m': min(hs), 'maxHeight_m': max(hs), 'meanHeight_m': round(sum(hs) / len(hs), 2)},
        'typeCounts': counts,
        'source': ('Placed inside OSM wood/forest/scrub/residential areas, along OSM rivers and around OSM villages, '
                   'plus scattered field trees; individual positions are generated, not mapped trees.'),
        'trees': out_trees
    }
    with open(OUT_VEG, 'w') as f:
        json.dump(payload, f, separators=(',', ':'))
    print(f'Vegetation: {len(out_trees)} trees {counts} ({os.path.getsize(OUT_VEG) / 1e6:.1f} MB)')


# ---------------------------------------------------------------- depth viewer page
def build_bathymetry_page(bed, in_res, frl, xs, zs, cx, cy, step, min_x, min_z, nr, nc):
    depth = np.where(in_res, frl - bed, 0.0)
    wet = in_res & (depth > 0.1)
    rr, cc = np.where(wet)
    pad = 3
    r0, r1 = max(0, rr.min() - pad), min(nr - 1, rr.max() + pad)
    c0, c1 = max(0, cc.min() - pad), min(nc - 1, cc.max() + pad)
    e_lo, e_hi = cx + xs[c0], cx + xs[c1]
    n_lo, n_hi = cy - zs[r1], cy - zs[r0]
    corners_lon, corners_lat = to_wgs.transform([e_lo, e_hi, e_lo, e_hi], [n_lo, n_lo, n_hi, n_hi])
    west, east = min(corners_lon), max(corners_lon)
    south, north = min(corners_lat), max(corners_lat)
    W = 720
    H = int(round(W * (north - south) * 110574 / ((east - west) * 111320 * math.cos(math.radians((north + south) / 2)))))
    LON, LAT = np.meshgrid(np.linspace(west, east, W), np.linspace(north, south, H))
    E, N = to_utm.transform(LON, LAT)
    c = (E - cx - min_x) / step
    r = (-(N - cy) - min_z) / step
    d = ndimage.map_coordinates(np.where(wet, depth, 0.0), [r, c], order=1, cval=0)
    m = ndimage.map_coordinates(wet.astype(float), [r, c], order=1, cval=0) > 0.5
    dmax = math.ceil(float(depth[wet].max()))
    dmin = 0.1
    t = np.clip((d - dmin) / (dmax - dmin), 0, 1)
    rgba = np.zeros((H, W, 4), np.uint8)
    for (i, j) in zip(*np.where(m)):
        rr_, gg, bb = colorsys.hsv_to_rgb((120 * (1 - t[i, j])) / 360, 1, 1)
        rgba[i, j] = [int(rr_ * 255), int(gg * 255), int(bb * 255), 255]
    buf = BytesIO()
    Image.fromarray(rgba, 'RGBA').save(buf, 'PNG', optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode()
    area_ha = wet.sum() * step * step / 1e4

    html = open(BATHY_TEMPLATE, encoding='utf-8').read()
    q = [round(dmax * f) for f in (0.25, 0.5, 0.75)]
    rep = [
        (r'<title>.*?</title>', '<title>Pimpalgaon Joga Dam 3D Digital Twin | Water Depth</title>'),
        (r'<span>Varthur Lake<br>Digital Twin</span>', '<span>Pimpalgaon Joga Dam<br>Digital Twin</span>'),
        (r'Sentinel-2 relative depth', 'Modelled depth at full level'),
        (r'<div id="rv">.*?</div>', f'<div id="rv">{dmin} – {dmax} m</div>'),
        (r'<input id="rmin"[^>]*>', f'<input id="rmin" type="range" min="{dmin}" max="{dmax}" step="0.1" value="{dmin}">'),
        (r'<input id="rmax"[^>]*>', f'<input id="rmax" type="range" min="{dmin}" max="{dmax}" step="0.1" value="{dmax}">'),
        (r'<div><b>Image date:</b>.*?</div>', f'<div><b>Full level:</b> {frl:.2f} m ({frl * M_TO_FT:.1f} ft)</div>'),
        (r'<div><b>Analysis date:</b>.*?</div>', '<div><b>Shoreline:</b> OSM outline + terrain flooded to FRL</div>'),
        (r'<div><b>Water area:</b>.*?</div>', f'<div><b>Water area:</b> {area_ha:.0f} ha</div>'),
        (r'<div><b>Depth range:</b>.*?</div>',
         f'<div><b>Depth range:</b> {dmin}–{dmax} m</div><div><b>In feet:</b> {dmin * M_TO_FT:.1f}–{dmax * M_TO_FT:.1f} ft</div>'),
        (r'Relative band-ratio estimate — not survey-grade bathymetry\.',
         'SRTM terrain above the Feb 2000 water surface; the bed below it is modelled — not survey-grade bathymetry.'),
        (r'<span>0\.1 shallow</span>', f'<span>{dmin} shallow</span>'),
        (r'<span>2\.3 deep</span>', f'<span>{dmax} deep</span>'),
        (r'const IMG_B64 = ".*?";', f'const IMG_B64 = "{b64}";'),
        (r'const BOUNDS = \{.*?\};', f'const BOUNDS = {{ north:{north:.8f}, south:{south:.8f}, east:{east:.8f}, west:{west:.8f} }};'),
        (r'const DMIN = [0-9.]+, DMAX = [0-9.]+;', f'const DMIN = {dmin}, DMAX = {dmax};'),
        (r'new THREE\.Fog\(0x0b1620,250,700\)', 'new THREE.Fog(0x0b1620,900,3200)'),
        (r'new THREE\.PerspectiveCamera\(45,1,0\.1,2000\)', 'new THREE.PerspectiveCamera(45,1,0.5,6000)'),
        (r"\$\('p1'\)\.textContent=.*?\$\('p4'\)\.textContent='[^']*';",
         f"$('p1').textContent='{dmin}–{q[0]}'; $('p2').textContent='{q[0]}–{q[1]}'; "
         f"$('p3').textContent='{q[1]}–{q[2]}'; $('p4').textContent='{q[2]}–{dmax}';"),
        (r"\$\('p1'\)\.onclick=.*?\$\('pall'\)",
         f"$('p1').onclick=()=>setR({dmin},{q[0]}); $('p2').onclick=()=>setR({q[0]},{q[1]}); "
         f"$('p3').onclick=()=>setR({q[1]},{q[2]}); $('p4').onclick=()=>setR({q[2]},{dmax}); $('pall')"),
        (r"\$\('rv'\)\.textContent=fmt\(lo\)\+' – '\+fmt\(hi\)\+' m';",
         "$('rv').innerHTML=fmt(lo)+' – '+fmt(hi)+' m<br><span style=\"font-size:13px;opacity:.75\">'+(lo*3.28084).toFixed(1)+' – '+(hi*3.28084).toFixed(1)+' ft</span>';"),
        (r"\? fmt\(depth\[k\]\)\+' m' :",
         "? fmt(depth[k])+' m · '+(depth[k]*3.28084).toFixed(1)+' ft' :"),
        (r"'Depth: '\+fmt\(depth\[k\]\)\+' m'",
         "'Depth: '+fmt(depth[k])+' m ('+(depth[k]*3.28084).toFixed(1)+' ft)'"),
    ]
    for pat, new in rep:
        html, n = re.subn(pat, lambda _m, s=new: s, html, count=1, flags=re.S)
        if n != 1:
            raise SystemExit(f'Bathymetry template pattern not found: {pat}')
    with open(OUT_BATHY, 'w', encoding='utf-8') as f:
        f.write(html)
    print(f'Wrote {OUT_BATHY} ({W}x{H} depth image, {dmin}–{dmax} m, {area_ha:.0f} ha)')


if __name__ == '__main__':
    main()
