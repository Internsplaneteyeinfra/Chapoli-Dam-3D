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
(~678 m). The COMPLETE FABDEM water footprint is MODELLED as a continuous underwater DTM:
a valley floor that falls from the head of the reservoir (and every arm/tributary) to the
river bed just below the dam, meeting side slopes extrapolated from the banks — not a
constant extrusion and not a flat shelf under the water surface. SRTM still informs the
bank band between the two water lines. It is not a hydrographic survey. The reservoir
shoreline is the OSM 'Pimpalgaon Joga Reservoir' multipolygon (islands removed); the dam
is the OSM 'Pimpalgaon Joge Dam' way.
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
JALNETRA_DIR = os.path.join(RAW, 'jalnetra')  # responses saved by scripts/process_pimpalgaon_jalnetra.py --fetch

# Release structures located from OSM: the Pushpavati is mapped through the dam as a culvert
# (river outlet), and the canal starts at the dam through a culvert (canal head). Sill levels,
# gate sizes and capacities are not published, so they are left out.
OUTLETS = [
    {'id': 'river_outlet', 'name': 'River outlet (Pushpavati)', 'kind': 'river_outlet',
     'ways': [628383702, 307751813],
     'evidence': 'OSM way 628383702 (waterway=river, tunnel=culvert) crosses the dam axis; '
                 'OSM way 307751813 is the Pushpavati downstream of it'},
    {'id': 'canal_head', 'name': 'Canal head', 'kind': 'canal_head',
     'ways': [616971706, 238424303],
     'evidence': 'OSM way 616971706 (waterway=canal, tunnel=culvert) leaves the dam; '
                 'OSM way 238424303 is the canal it feeds'},
]
OUT_BATHY = os.path.join(ROOT, 'public', 'pimpalgaon-depth-bathymetry.html')

TILE_ZOOM = 14
GRID_STEP = 30.0           # metres; matches SRTM's 1 arc-second spacing
MAIN_DAM_WAY = 1302226048  # OSM 'Pimpalgaon Joge Dam'
OSM_DAM_HEIGHT_M = 28.97     # CWC documented maximum dam height
DAM_DESIGN_HEIGHT_M = OSM_DAM_HEIGHT_M
DAM_CREST_WIDTH_M = 8.0      # drawing assumption (not published)
DAM_US_SLOPE = 2.5           # upstream H:V, drawing assumption
DAM_DS_SLOPE = 2.0           # downstream H:V, drawing assumption
# Downstream toe distance from the axis: half the drawn crest (8 m) + 2:1 downstream slope x 28.6 m.
# Both crest width and slopes are drawing assumptions, not published dimensions.
OSM_DAM_TOE_M = DAM_CREST_WIDTH_M / 2 + DAM_DS_SLOPE * DAM_DESIGN_HEIGHT_M
# Catalogue / brief pin often sits inside the pool (~5 km west of the OSM embankment).
OFFICIAL_REF_LAT, OFFICIAL_REF_LON = 19.3247468, 73.8367694
# Left-bank gated spillway: no OSM spillway way; chainage DERIVED from imagery / left abutment.
SPILLWAY_FROM_M, SPILLWAY_TO_M = 90.0, 210.0
SPILLWAY_GATES = 6
SPILLWAY_PIER_M = 2.2
SPILLWAY_CHUTE_M = 55.0
SPILLWAY_STILL_M = 28.0
M_TO_FT = 3.28084

# Maharashtra WRD daily reservoir storage report, 02/12/2026 07:27 AM (Pimpalgaon Joge).
# Volumes are official; the matching water levels are read off this model's storage curve.
WRD = {
    'date': '2026-11-24 (Sentinel-2 depth, 83% full)',
    'timestamp': '2026-11-24T00:00:00+05:30',
    'gross_mcm': 235.28,         # designed gross storage (~235.28 MCM)
    'live_mcm': 110.15,          # designed live storage (WRD)
    'dead_mcm': 125.19,          # designed dead storage (WRD)
    # 83% full ≈ depth column 0.50–24.07 m (24.07 / 28.97 ≈ 83%)
    'today_gross_mcm': round(235.28 * 0.83, 2),
    'today_live_mcm': round(110.15 * 0.83, 2),
    'today_live_pct': 83.0,
    'last_year_live_pct': 90.81,
    'frl_m': 686.80,             # full reservoir level as given in the project brief
    'dam_height_m': 28.97,       # CWC maximum dam height
    'dam_length_m': 1490.0,      # dam length
    'completion_year': 2000,
    'river': 'Ar tributary of Kukadi',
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

    # ------------------------------------------------ modelled underwater DTM (complete water-holding basin)
    # 1) Deep valley floor under the SRTM pool (actual river basin toward the dam).
    # 2) Continuous side slopes under the FULL FABDEM water footprint so left/right/front/back
    #    arms descend from the shoreline into that valley — not a flat 684.5 m shelf and not a
    #    constant extrusion depth. Bed elevations are absolute MSL, independent of operating level.
    step = GRID_STEP
    gy, gx = np.gradient(raw, step)
    slope = np.hypot(gx, gy)
    sgy, sgx = np.gradient(srtm, step)
    srtm_slope = np.hypot(sgx, sgy)
    bank_d = ndimage.distance_transform_edt(~water) * step
    band = (~water) & (bank_d >= 60) & (bank_d <= 300) & (srtm > w_srtm + 2) & (srtm < w_srtm + 40)
    side_slope = float(np.clip(np.percentile(srtm_slope[band], 60) if band.any() else 0.08, 0.04, 0.25))

    # --- deep core (SRTM water) -------------------------------------------------
    shore_dist_core = ndimage.distance_transform_edt(water) * step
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
    wp = np.column_stack([xs[wc], zs[wr]])
    rel = wp - north_ab
    tproj = np.clip(rel @ axis / (axis @ axis), 0, 1)
    dist_axis = np.linalg.norm(rel - np.outer(tproj, axis), axis=1)
    seeds = np.where(dist_axis <= 150)[0]
    if seeds.size == 0:
        seeds = np.argsort(dist_axis)[:20]
    geo = dijkstra(graph, indices=seeds, min_only=True)
    reach = np.isfinite(geo)
    dmax = float(geo[reach].max())
    floor = deepest + (w_srtm - 0.6 - deepest) * np.clip(geo / dmax, 0, 1) ** 0.85
    floor[~reach] = w_srtm - 1.0
    side_core = w_srtm - side_slope * shore_dist_core[wr, wc]
    bed_core = np.minimum(np.maximum(floor, side_core), w_srtm - 0.35)

    bed = raw.copy()
    bed[wr, wc] = bed_core

    # --- FABDEM ring + arms: continuous slopes from shoreline into the deep core ---------------
    # Distance from the FABDEM shoreline (0 at waterline) and distance to the deep SRTM pool.
    wet = fab_water.copy()
    shore_dist_fab = ndimage.distance_transform_edt(wet) * step
    dist_to_core = ndimage.distance_transform_edt(~water) * step
    ring = wet & ~water
    # Upper envelope: descends from w_fab at the shore; never below the thalweg floor `deepest`
    ring_side = np.maximum(deepest, w_fab - side_slope * shore_dist_fab)
    # Blend toward the adjacent core bed so arms meet the valley without a step
    core_edge = bed.copy()
    near_core = ndimage.distance_transform_edt(ring, return_distances=False, return_indices=True)
    core_edge[ring] = bed[near_core[0][ring], near_core[1][ring]]
    blend = np.clip(dist_to_core / np.maximum(dist_to_core[ring].max() if ring.any() else 1.0, 1.0), 0, 1)
    # Near the core (blend~0) keep core-edge elevations; near the outer shore (blend~1) follow side slopes
    ring_bed = (1.0 - blend) * core_edge + blend * ring_side
    # Prefer SRTM dry-season ground when it is below the FABDEM clamp, still under the envelope
    ring_bed = np.minimum(ring_bed, np.minimum(np.maximum(srtm, deepest), w_fab - 0.35))
    bed[ring] = ring_bed[ring]
    bed[ring] = np.minimum(bed[ring], w_fab - 0.35)
    bed[ring] = np.maximum(bed[ring], deepest)

    sm = ndimage.gaussian_filter(bed, 1.0)
    bed[wet] = sm[wet]
    bed[wet] = np.minimum(bed[wet], w_fab - 0.35)
    bed[water] = np.minimum(bed[water], w_srtm - 0.35)
    bed[wet] = np.maximum(bed[wet], deepest)
    deepest_bed = float(bed[wet].min())
    print(f'Side slope {side_slope:.3f}, valley length {dmax:.0f} m, core {water.sum()} + ring {ring.sum()} cells, '
          f'modelled bed min {deepest_bed:.2f} m')

    # ------------------------------------------------ dam foundation, crest and embankment footprint
    # The 30 m DEM holds the embankment as a smoothed lump (~684-685 m along the axis), not ground.
    # Natural ground under the dam is taken from the valley just below it: at each 10 m station of
    # the OSM axis, the lowest DEM value 100-300 m downstream. The crest is level along the whole
    # dam at the lowest foundation + the design height. On the downstream side, the DEM inside the
    # embankment footprint is replaced by that foundation and blends back into the DEM beyond the
    # toe; the upstream side (reservoir bed) is left as it is.
    ax_u = axis / np.linalg.norm(axis)
    ax_L = float(np.linalg.norm(axis))

    def grid_at(arr, p):
        return ndimage.map_coordinates(arr, [(p[:, 1] - min_z) / step, (p[:, 0] - min_x) / step], order=1, mode='nearest')

    stations = np.arange(0.0, ax_L + 0.01, 10.0)
    axis_pts = north_ab[None, :] + np.outer(stations, ax_u)
    below = np.stack([grid_at(raw, axis_pts - normal[None, :] * off) for off in np.arange(100.0, 301.0, 10.0)])
    foundation = ndimage.median_filter(below.min(0), size=5, mode='nearest')
    foundation = np.minimum(foundation, grid_at(raw, axis_pts))  # never above the DEM at the axis
    found_min = float(foundation.min())
    top_of_dam = round(found_min + DAM_DESIGN_HEIGHT_M, 2)
    print(f'Dam foundation: lowest {found_min:.2f} m at chainage {stations[foundation.argmin()]:.0f} m; '
          f'crest {top_of_dam:.2f} m (FABDEM along the axis p90 {crest_srtm:.2f} m)')

    rel = np.stack([XX - north_ab[0], ZZ - north_ab[1]], -1)
    chain = rel @ ax_u
    down_d = -(rel @ normal)
    f_cell = np.interp(chain, stations, foundation)
    h_cell = np.maximum(0.0, top_of_dam - f_cell)
    toe_d = DAM_CREST_WIDTH_M / 2 + DAM_DS_SLOPE * h_cell
    apron = 140.0
    wgt = np.clip((down_d - toe_d) / apron, 0, 1)
    wgt = wgt * wgt * (3 - 2 * wgt)
    target = f_cell + (raw - f_cell) * wgt
    dam_found = ((chain >= 0) & (chain <= ax_L) & (down_d >= 0) & (down_d <= toe_d + apron)
                 & (h_cell > 0) & (target < bed - 0.01))
    bed[dam_found] = target[dam_found]
    print(f'Embankment footprint: {dam_found.sum()} downstream cells set to the foundation / apron')

    # Upstream face / foundation connection: lower the reservoir bed approaching the axis so the
    # embankment is not floating above a FABDEM shelf. Crest stays at top_of_dam (not lowered).
    us_toe = DAM_CREST_WIDTH_M / 2 + DAM_US_SLOPE * h_cell
    upstream_near = ((chain >= 0) & (chain <= ax_L) & (down_d < 0) & (down_d >= -(us_toe + 180.0))
                     & wet & ~dam_found)
    if upstream_near.any():
        # Blend from foundation at the axis toward the already-modelled basin further upstream
        t_up = np.clip((-down_d) / np.maximum(us_toe + 180.0, 1.0), 0, 1)
        t_up = t_up * t_up * (3 - 2 * t_up)
        us_target = f_cell + (bed - f_cell) * t_up
        # Keep a clear descent into the basin; never raise bed; stay below the water clamp
        us_target = np.minimum(us_target, np.minimum(bed, w_fab - 0.5))
        bed[upstream_near] = np.minimum(bed[upstream_near], us_target[upstream_near])
        print(f'Upstream foundation connection: {upstream_near.sum()} cells blended to foundation '
              f'(bed now {bed[upstream_near].min():.2f}-{bed[upstream_near].max():.2f} m)')

    # Height check at the deepest point of each third of the axis (left / centre / right bank,
    # looking downstream). Heights are crest - foundation there, not forced to be equal.
    down_en = np.array([-normal[0], normal[1]])          # local z points south -> flip for east/north
    left_en = np.array([-down_en[1], down_en[0]])
    south_end_left = left_en @ np.array([ax_u[0], -ax_u[1]]) > 0
    names = ['Right section', 'Centre section', 'Left section'] if south_end_left else ['Left section', 'Centre section', 'Right section']
    height_sections = []
    for k, name in enumerate(names):
        m = (stations >= k * ax_L / 3) & (stations <= (k + 1) * ax_L / 3)
        fmin_k = float(np.min(foundation[m]))
        # deepest section of the third; among stations within 0.5 m of it, the one nearest the
        # middle of the third, so the three sections do not bunch at a shared boundary
        cand = m & (foundation <= fmin_k + 0.5)
        mid_k = (k + 0.5) * ax_L / 3
        i = int(np.argmin(np.where(cand, np.abs(stations - mid_k), np.inf)))
        height_sections.append({
            'name': name, 'chainageFrom_m': round(k * ax_L / 3, 1), 'chainageTo_m': round((k + 1) * ax_L / 3, 1),
            'chainage_m': round(float(stations[i]), 1),
            'x': round(float(axis_pts[i, 0]), 1), 'z': round(float(axis_pts[i, 1]), 1),
            'foundation_m': round(float(foundation[i]), 2), 'crest_m': top_of_dam,
            'height_m': round(top_of_dam - float(foundation[i]), 2)})
    height_sections.sort(key=lambda h: h['chainage_m'])
    for h in height_sections:
        print(f"  {h['name']:15s} ch {h['chainage_m']:6.0f} m: foundation {h['foundation_m']:.2f}, crest {h['crest_m']:.2f}, height {h['height_m']:.2f} m")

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
    res_mask = (in_res | np.isin(lab, ids[ids > 0])) & ~dam_found  # the embankment footprint is not reservoir
    print(f'Reservoir footprint {res_mask.sum() * step * step / 1e4:.0f} ha '
          f'(OSM outline {in_res.sum() * step * step / 1e4:.0f} ha, AOI {aoi_mask.sum() * step * step / 1e4:.0f} ha)')

    # ------------------------------------------------ remove residual flat water-surface shelves
    # Cells still pinned to the FABDEM/SRTM water clamps are not ground. Fill them from the
    # modelled underwater DTM and true banks (Laplace). Envelope is clamped to `deepest` so the
    # solver cannot excavate below the thalweg / foundation family.
    frl_ref = WRD['frl_m']
    shore_inside = ndimage.distance_transform_edt(res_mask & ~dam_found) * step
    flat_clamp = (
        (np.abs(bed - w_fab) <= 0.30) & (np.abs(raw - w_fab) <= 0.50)
    ) | (np.abs(bed - (w_fab - 0.35)) < 0.02) | (np.abs(bed - (w_srtm - 0.35)) < 0.02)
    interp = res_mask & ~dam_found & flat_clamp
    if interp.any():
        fill = bed.copy()
        near = ndimage.distance_transform_edt(interp, return_distances=False, return_indices=True)
        fill[interp] = bed[near[0][interp], near[1][interp]]
        for _ in range(1500):
            p = np.pad(fill, 1, mode='edge')
            avg = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]) / 4.0
            fill[interp] = avg[interp]
        envelope = np.maximum(deepest, w_fab - side_slope * shore_inside)
        fill[interp] = np.clip(fill[interp], deepest, np.minimum(envelope[interp], w_fab - 0.35))
        bed[interp] = fill[interp]
        print(f'Interpolated {interp.sum()} flat water-surface / shelf cells '
              f'({interp.sum() * step * step / 1e4:.0f} ha): now {bed[interp].min():.2f}-{bed[interp].max():.2f} m')
    else:
        interp = np.zeros_like(res_mask, dtype=bool)

    # ------------------------------------------------ FRL arms beyond the FABDEM water footprint
    frl_wet = res_mask & ~dam_found & (bed <= frl_ref)
    extra = frl_wet & ~wet & (np.abs(raw - w_fab) <= 0.75)
    if extra.any():
        near_e = ndimage.distance_transform_edt(extra, return_distances=False, return_indices=True)
        seeded = bed[near_e[0], near_e[1]]
        d_from_dry = ndimage.distance_transform_edt(frl_wet) * step
        side_extra = np.maximum(deepest, frl_ref - side_slope * d_from_dry)
        bed[extra] = np.clip(np.minimum(seeded[extra], side_extra[extra]), deepest, frl_ref - 0.2)
        print(f'FRL arms extended: {extra.sum()} cells '
              f'({extra.sum() * step * step / 1e4:.0f} ha) now {bed[extra].min():.2f}-{bed[extra].max():.2f} m')
    else:
        extra = np.zeros_like(res_mask, dtype=bool)

    bed[res_mask & ~dam_found] = np.maximum(bed[res_mask & ~dam_found], deepest)

    if os.environ.get('PIMPALGAON_DEBUG_NPZ'):
        np.savez(os.environ['PIMPALGAON_DEBUG_NPZ'], raw=raw, srtm=srtm, bed=bed, res_mask=res_mask, in_res=in_res,
                 water=water, fab_water=fab_water, aoi=aoi_mask, wet=wet, interp=interp)

    # ------------------------------------------------ calibrate storage to official gross at FRL
    # Scale depths under the remodelled basin so gross storage at FRL = 235.34 Mcum.
    # Dam crest / foundation cells are excluded and re-applied afterward.
    def gross_mcm(b, h):
        sub = b[res_mask]
        sub = sub[sub <= h]
        return float((h - sub).sum()) * step * step / 1e6

    scale_mask = res_mask & ~dam_found & (wet | interp | extra) & (bed < frl_ref)
    if not scale_mask.any():
        scale_mask = water & res_mask
    base_bed = bed.copy()
    # Depths relative to the local pre-scale surface proxy (FABDEM water line)
    surface_ref = w_fab
    lo, hi = 0.25, 2.5
    for _ in range(50):
        k = (lo + hi) / 2
        trial = base_bed.copy()
        trial[scale_mask] = surface_ref - k * (surface_ref - base_bed[scale_mask])
        trial[scale_mask] = np.maximum(trial[scale_mask], deepest - 0.5)
        if gross_mcm(trial, WRD['frl_m']) < WRD['gross_mcm']:
            lo = k
        else:
            hi = k
    bed_scale = (lo + hi) / 2
    bed[scale_mask] = surface_ref - bed_scale * (surface_ref - base_bed[scale_mask])
    bed[scale_mask] = np.maximum(bed[scale_mask], deepest - 0.5)
    bed[dam_found] = target[dam_found]
    deepest_bed = float(bed[res_mask & ~dam_found].min())
    print(f'Modelled bed depth x{bed_scale:.3f} on {scale_mask.sum()} cells -> '
          f'{gross_mcm(bed, WRD["frl_m"]):.2f} Mcum at FRL {WRD["frl_m"]} m; '
          f'basin bed min {deepest_bed:.2f} m')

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
                'provenance': ('INTERPOLATED' if (interp[r, c] or dam_found[r, c] or extra[r, c])
                               else 'MODELLED' if wet[r, c]
                               else 'DERIVED' if fab_water[r, c] else 'OBSERVED')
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
    frl = WRD['frl_m']
    mddl = level_for(WRD['dead_mcm'])
    today_level = level_for(WRD['today_gross_mcm'])
    print(f'WRD calibration: FRL {frl:.2f} m (brief; storage there {volume_at(frl)[0] / 1e6:.2f} Mcum), MDDL {mddl:.2f} m (dead {WRD["dead_mcm"]}), '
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

    dr_path = os.path.join(JALNETRA_DIR, 'drainage.json')
    drainage_summary = json.load(open(dr_path, encoding='utf-8'))['summary'] if os.path.exists(dr_path) else None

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
            'crestWidth_m': DAM_CREST_WIDTH_M,
            'structuralHeight_m': DAM_DESIGN_HEIGHT_M,
            'documentedHeight_m': OSM_DAM_HEIGHT_M,
            'foundationLevel_m': round(found_min, 2),
            'foundationProfile': [[round(float(c), 1), round(float(f), 2)] for c, f in zip(stations, foundation)],
            'heightSections': height_sections,
            'deepestBedLevel_m': rnd(deepest_bed),
            'spillwayCrest_m': frl,
            'spillwayType': 'Gated concrete spillway (DERIVED left-bank placement; not mapped as a separate OSM way)',
            'maxHeadOverSpillway_m': 0.0,
            'maxWaterLevel_m': frl,
            'fullReservoirLevel_m': frl,
            'minDrawdownLevel_m': mddl,
            'northAbutmentLocal': [rnd(north_ab[0]), rnd(north_ab[1])],
            'southAbutmentLocal': [rnd(south_ab[0]), rnd(south_ab[1])],
            'upstreamSlope': DAM_US_SLOPE,
            'downstreamSlope': DAM_DS_SLOPE,
            'length_m': WRD['dam_length_m'],
            'status': 'DERIVED_FROM_OSM_AND_SRTM',
            'officialReference': {
                'lat': OFFICIAL_REF_LAT,
                'lon': OFFICIAL_REF_LON,
                'note': ('Catalogue pin falls inside the reservoir pool; embankment alignment uses '
                         f'OSM way {MAIN_DAM_WAY} from hillside to hillside, not that pin.')
            },
            'spillway': {
                'chainageFrom_m': SPILLWAY_FROM_M,
                'chainageTo_m': SPILLWAY_TO_M,
                'crest_m': frl,
                'gates': SPILLWAY_GATES,
                'pierWidth_m': SPILLWAY_PIER_M,
                'chuteLength_m': SPILLWAY_CHUTE_M,
                'stillingLength_m': SPILLWAY_STILL_M,
                'provenance': 'DERIVED'
            },
            'provenance': {
                'axis': 'DERIVED',                 # OSM dam way 1302226048
                'topOfDam_m': 'DERIVED',           # lowest foundation + design height
                'foundation': 'DERIVED',           # valley floor 100-300 m below the dam
                'structuralHeight_m': 'OBSERVED',  # published CWC height
                'crestLength_m': 'DERIVED',        # length of the OSM line (official WRD length separate)
                'crestWidth_m': 'ASSUMED',
                'upstreamSlope': 'ASSUMED',
                'downstreamSlope': 'ASSUMED',
                'spillway': 'DERIVED',             # gated structure placed at left-bank chainage
                'outlets': 'DERIVED'               # located from OSM culverts; sills and capacities unavailable
            }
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
            'river': 'Pushpavati (Ar), Kukadi river system',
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
            'damHeight_m': DAM_DESIGN_HEIGHT_M,
            'foundationLevel_m': round(found_min, 2),
            'deepestBedLevel_m': rnd(deepest_bed),
            'submergenceArea_ha': at_frl['area_ha'],
            'catchmentArea_km2': round(float(drainage_summary['main_stream_upa_outlet_km2']), 1) if drainage_summary else 0,
            'provenance': {
                'grossStorage_MCM': 'OBSERVED', 'liveStorage_MCM': 'OBSERVED', 'deadStorage_MCM': 'OBSERVED',
                'damHeight_m': 'OBSERVED', 'damLength_m': 'OBSERVED', 'frl_m': 'OBSERVED',
                'mddl_m': 'DERIVED', 'topOfDam_m': 'DERIVED', 'foundationLevel_m': 'DERIVED',
                'deepestBedLevel_m': 'MODELLED', 'submergenceArea_ha': 'MODELLED',
                'catchmentArea_km2': 'DERIVED', 'liveLevel_m': 'DERIVED'
            },
            'sourceAttribution': (
                f'Storage volumes from the Maharashtra WRD daily reservoir report ({WRD["date"]}): gross '
                f'{WRD["gross_mcm"]} Mcum, live {WRD["live_mcm"]} Mcum, dead {WRD["dead_mcm"]} Mcum; dam height '
                f'{WRD["dam_height_m"]} m and length {WRD["dam_length_m"]:.0f} m. FRL {WRD["frl_m"]} m as given in the '
                'project brief; the modelled bed is scaled so the reservoir holds the gross storage at FRL. MDDL and '
                'the report-date level are the levels at which this model holds the dead and reported gross storage '
                '(WRD reports volume, not level). '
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

    def downstream_of_dam(p):
        """Distance (m) downstream of the dam axis; negative on the reservoir side."""
        p = np.atleast_2d(p)
        return -((p - north_ab) @ normal)

    inside_reservoir.downstream = downstream_of_dam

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


def kml_lines(path):
    """(name, [(lon, lat), ...]) for every LineString placemark in a KML file."""
    root = ET.parse(path).getroot()
    for elem in root.iter():
        if '}' in elem.tag:
            elem.tag = elem.tag.split('}', 1)[1]
    out = []
    for pm in root.iter('Placemark'):
        name = (pm.findtext('name') or '').strip()
        for ls in pm.iter('LineString'):
            pts = [tuple(map(float, c.split(',')[:2])) for c in ls.findtext('coordinates').split()]
            if len(pts) >= 2:
                out.append((name, pts))
    return out


def build_hydro_network(osm, to_local, elev_at, inside_reservoir):
    """MERIT Hydro drainage (JalNetra /api/drainage) and the OSM-located outlets with their channels."""
    tributaries = []
    summary = None
    dr_json = os.path.join(JALNETRA_DIR, 'drainage.json')
    if os.path.exists(dr_json):
        dr = json.load(open(dr_json, encoding='utf-8'))
        summary = dr['summary']
        for kind in ('main_stream', 'sub_stream'):
            path = os.path.join(JALNETRA_DIR, dr[kind]['kml_filename'])
            for i, (name, ll) in enumerate(kml_lines(path)):
                line = densify(to_local(ll), 25.0)
                keep = inside_reservoir.in_grid(line)
                if keep.sum() < 2:
                    continue
                line = line[keep]
                el = elev_at(line[:, 0], line[:, 1])
                length = float(np.sum(np.linalg.norm(np.diff(line, axis=0), axis=1)))
                tributaries.append({
                    'id': f'{kind}_{i}', 'kind': kind,
                    'name': 'Main stream (Pushpavati)' if kind == 'main_stream' else (name or f'Upstream {i + 1}'),
                    'lengthM': round(length, 1),
                    'points': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(h), 2), True]
                               for p, h in zip(line, el)]})
        print(f'Tributaries: {len(tributaries)} MERIT Hydro lines on the grid '
              f'({sum(t["lengthM"] for t in tributaries) / 1000:.1f} km)')

    ways = {e['id']: e for e in osm if e['type'] == 'way'}
    outlets = []
    for spec in OUTLETS:
        ll = []
        for wid in spec['ways']:
            g = [(p['lon'], p['lat']) for p in ways[wid]['geometry']]
            ll += g if not ll else g[1:]
        line = densify(to_local(ll), 15.0)
        on = inside_reservoir.in_grid(line)
        # keep the channel from the outlet to where it first leaves the terrain grid
        stop = int(np.argmin(on)) if not on.all() else len(line)
        line = line[:stop]
        if spec['kind'] == 'river_outlet':
            # water leaves the conduit at the downstream toe, not on the embankment
            toe = OSM_DAM_TOE_M
            past = np.where(inside_reservoir.downstream(line) >= toe)[0]
            line = line[past[0]:] if past.size else line[:0]
        if len(line) < 2:
            print(f'  outlet {spec["id"]}: channel is off the grid, skipped')
            continue
        el = elev_at(line[:, 0], line[:, 1])
        length = float(np.sum(np.linalg.norm(np.diff(line, axis=0), axis=1)))
        outlets.append({
            'id': spec['id'], 'name': spec['name'], 'kind': spec['kind'], 'evidence': spec['evidence'],
            'provenance': 'DERIVED',
            'x': round(float(line[0, 0]), 1), 'z': round(float(line[0, 1]), 1), 'ground': round(float(el[0]), 2),
            'channelLengthOnGridM': round(length, 1),
            'sillLevel_m': None, 'designDischarge_cumecs': None,
            'channel': [[round(float(p[0]), 1), round(float(p[1]), 1), round(float(h), 2)] for p, h in zip(line, el)]})
        print(f'  outlet {spec["id"]}: origin ({line[0, 0]:.0f}, {line[0, 1]:.0f}) ground {el[0]:.1f} m, '
              f'channel {length:.0f} m on the grid, {el[0]:.1f} -> {el[-1]:.1f} m')
    return tributaries, outlets, summary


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
    tributaries, outlets, drainage = build_hydro_network(osm, to_local, elev_at, inside_reservoir)
    out = {'source': 'OpenStreetMap (© OpenStreetMap contributors, ODbL)', 'origin': origin,
           'buildings': buildings, 'roads': roads, 'waterways': waterways, 'dams': dams, 'bridges': bridges,
           'places': places, 'tributaries': tributaries, 'outlets': outlets,
           'drainageSource': (f"{drainage['data_source']} via JalNetra /api/drainage ({drainage['processed_utc']} UTC), "
                              f"streams draining >= {drainage['stream_threshold_km2']} km2"
                              if drainage else None),
           'drainageSummary': drainage}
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
