"""
Download the raw FABDEM V1-2 DTM for the Pimpalgaon Joga box from the JalNetra API.

POST /api/fabdem-dtm-raw with the box KML -> the API clips FABDEM (30 m, no smoothing)
to the KML geometry and returns a GeoTIFF download URL, saved to
data_raw/pimpalgaon/FABDEM_DTM_Pimpalgaon_box_raw.tif for build_pimpalgaon.py.
Cells outside the KML polygon come back as 0.
"""
import json
import os

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, 'data_raw', 'pimpalgaon')
API = 'https://jalnetra-software-production.up.railway.app'


def main():
    with open(os.path.join(RAW, 'Pimpalgaon_joga_box.kml'), 'rb') as f:
        r = requests.post(f'{API}/api/fabdem-dtm-raw',
                          files={'kml': ('Pimpalgaon_joga_box.kml', f, 'application/vnd.google-earth.kml+xml')},
                          timeout=900)
    r.raise_for_status()
    meta = r.json()
    with open(os.path.join(RAW, 'fabdem_response.json'), 'w') as f:
        json.dump(meta, f, indent=1)
    url = f"{API}/api/fabdem-dtm-raw/tif/{meta['tif_id']}"
    tif = requests.get(url, timeout=600)
    tif.raise_for_status()
    out = os.path.join(RAW, 'FABDEM_DTM_Pimpalgaon_box_raw.tif')
    with open(out, 'wb') as f:
        f.write(tif.content)
    print(f"Saved {out} ({meta['width']} x {meta['height']} px, {len(tif.content) / 1e3:.0f} kB)")


if __name__ == '__main__':
    main()
