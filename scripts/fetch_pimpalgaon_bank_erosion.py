"""Fetch Pimpalgaon Joga bank erosion from JalNetra by tiling the reservoir KML into 4 quadrants."""
import base64
import concurrent.futures
import io
import json
import os
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

from PIL import Image
from shapely.geometry import Polygon, box

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KML_IN = os.path.join(ROOT, "public", "pimpalgaon-joga-reservoir.kml")
OUT_PNG = os.path.join(ROOT, "public", "pimpalgaon-bank-erosion.png")
OUT_JSON = os.path.join(ROOT, "public", "pimpalgaon-bank-erosion.json")
API_BASE = "https://jalnetra-software-production.up.railway.app"


def load_polygon(path: str) -> Polygon:
    txt = open(path, encoding="utf-8").read()
    m = re.search(r"<coordinates>(.*?)</coordinates>", txt, re.S)
    pts = []
    for tok in m.group(1).strip().split():
        p = tok.split(",")
        if len(p) >= 2:
            pts.append((float(p[0]), float(p[1])))
    poly = Polygon(pts)
    if not poly.is_valid:
        poly = poly.buffer(0)
    return poly


def poly_to_kml(poly: Polygon, name: str) -> bytes:
    coords = " ".join(f"{x:.8f},{y:.8f},0" for x, y in poly.exterior.coords)
    kml = f"""<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>{name}</name>
    <Placemark>
      <name>{name}</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>{coords}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>"""
    return kml.encode("utf-8")


def post_multipart(url: str, field: str, filename: str, data: bytes, timeout: int = 360) -> dict:
    boundary = "----JalNetraTileBoundary7MA4YWxkTrZu0gW"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
        f"Content-Type: application/vnd.google-earth.kml+xml\r\n\r\n"
    ).encode("utf-8") + data + f"\r\n--{boundary}--\r\n".encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"HTTPError {e.code}: {e.read().decode('utf-8', 'replace')[:1000]}", flush=True)
        raise


def fetch_tile(idx: int, poly: Polygon):
    t0 = time.time()
    kml_bytes = poly_to_kml(poly, f"pimpalgaon_tile_{idx}")
    print(f"[tile {idx}] posting...", flush=True)
    meta = post_multipart(f"{API_BASE}/api/bank-erosion", "kml", f"tile_{idx}.kml", kml_bytes)
    kml_id = meta["kml_id"]
    print(f"[tile {idx}] API ok in {time.time()-t0:.1f}s, kml_id={kml_id}, area={meta.get('analysis_area_ha')} ha", flush=True)
    with urllib.request.urlopen(f"{API_BASE}/api/bank-erosion/kml/{kml_id}", timeout=120) as r:
        kml_txt = r.read().decode("utf-8")
    root = ET.fromstring(kml_txt)
    def find_text(tag: str) -> str:
        for el in root.iter():
            if el.tag.endswith(tag) and el.text:
                return el.text.strip()
        return ""
    href = find_text("href")
    b64 = href.split(",", 1)[1]
    img = Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")
    bbox = {
        "north": float(find_text("north")),
        "south": float(find_text("south")),
        "east": float(find_text("east")),
        "west": float(find_text("west")),
    }
    print(f"[tile {idx}] overlay {img.size} bbox={bbox}", flush=True)
    return meta, img, bbox


def main():
    poly = load_polygon(KML_IN)
    minx, miny, maxx, maxy = poly.bounds
    mx = (minx + maxx) / 2.0
    my = (miny + maxy) / 2.0
    quads = [
        box(minx, my, mx, maxy),
        box(mx, my, maxx, maxy),
        box(minx, miny, mx, my),
        box(mx, miny, maxx, my),
    ]
    tiles = []
    for i, q in enumerate(quads):
        inter = poly.intersection(q)
        if inter.is_empty:
            continue
        if inter.geom_type == "Polygon":
            tiles.append((i, inter))
        elif inter.geom_type == "MultiPolygon":
            largest = max(inter.geoms, key=lambda g: g.area)
            tiles.append((i, largest))
    print(f"Prepared {len(tiles)} tiles", flush=True)

    results = []
    for idx, p in tiles:
        results.append(fetch_tile(idx, p))
        time.sleep(2)

    union_n = max(b["north"] for _, _, b in results)
    union_s = min(b["south"] for _, _, b in results)
    union_e = max(b["east"] for _, _, b in results)
    union_w = min(b["west"] for _, _, b in results)

    # Compute pixels-per-degree from the tiles
    ppd_x = max(img.width / (b["east"] - b["west"]) for _, img, b in results)
    ppd_y = max(img.height / (b["north"] - b["south"]) for _, img, b in results)
    out_w = min(4096, max(512, round((union_e - union_w) * ppd_x)))
    out_h = min(4096, max(512, round((union_n - union_s) * ppd_y)))
    canvas = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))

    for _, img, b in results:
        x0 = round((b["west"] - union_w) / (union_e - union_w) * out_w)
        x1 = round((b["east"] - union_w) / (union_e - union_w) * out_w)
        y0 = round((union_n - b["north"]) / (union_n - union_s) * out_h)
        y1 = round((union_n - b["south"]) / (union_n - union_s) * out_h)
        tw, th = max(1, x1 - x0), max(1, y1 - y0)
        resized = img.resize((tw, th), Image.Resampling.NEAREST)
        canvas.alpha_composite(resized, (x0, y0))

    canvas.save(OUT_PNG, optimize=True)
    print(f"Saved {OUT_PNG} ({out_w}x{out_h})", flush=True)

    total_area = sum(float(m.get("analysis_area_ha", 0)) for m, _, _ in results)
    cat_map = {}
    for m, _, _ in results:
        for c in m.get("categories", []):
            cid = c["id"]
            if cid not in cat_map:
                cat_map[cid] = {
                    "id": cid,
                    "name": c["name"],
                    "erosion_years_range": c["erosion_years_range"],
                    "color": c["color"],
                    "area_ha": 0.0,
                    "percent": 0.0,
                }
            cat_map[cid]["area_ha"] += float(c.get("area_ha", 0))
    categories = sorted(cat_map.values(), key=lambda c: c["id"])
    for c in categories:
        c["area_ha"] = round(c["area_ha"], 2)
        c["percent"] = round((c["area_ha"] / total_area * 100.0) if total_area > 0 else 0.0, 1)

    sample = results[0][0]
    payload = {
        "start_year": sample.get("start_year", 2016),
        "end_year": sample.get("end_year", 2026),
        "satellite": sample.get("satellite", "Landsat 8/9"),
        "resolution_m": sample.get("resolution_m", 30),
        "analysis_area_ha": round(total_area, 2),
        "categories": categories,
        "kml_id": sample.get("kml_id", "tiled"),
        "overlay": {
            "imageUrl": "/pimpalgaon-bank-erosion.png",
            "north": union_n,
            "south": union_s,
            "east": union_e,
            "west": union_w,
        },
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
    }
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
    print(f"Saved {OUT_JSON} (total_area={total_area:.2f} ha)", flush=True)


if __name__ == "__main__":
    main()
