"""
Fallback OSM download for the Pimpalgaon Joga box using the main OSM API
(/api/0.6/map) in 2 x 2 tiles, for when Overpass mirrors are unavailable.
Writes the same file as fetch_pimpalgaon_osm.py, with way/relation geometry
resolved from the downloaded nodes ('geometry' lists like Overpass 'out geom').
"""
import json
import os
import time
import xml.etree.ElementTree as ET

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data_raw', 'pimpalgaon', 'osm', 'osm_raw.json')
S, W, N, E = 19.2853, 73.7940, 19.3755, 73.8915
SPLIT = 3


def main():
    nodes, ways, rels = {}, {}, {}
    sess = requests.Session()
    sess.headers['User-Agent'] = 'reservoir-digital-twin/1.0'
    for i in range(SPLIT):
        for j in range(SPLIT):
            w = W + (E - W) * i / SPLIT
            e = W + (E - W) * (i + 1) / SPLIT
            s = S + (N - S) * j / SPLIT
            n = S + (N - S) * (j + 1) / SPLIT
            url = f'https://api.openstreetmap.org/api/0.6/map?bbox={w:.5f},{s:.5f},{e:.5f},{n:.5f}'
            for attempt in range(3):
                try:
                    r = sess.get(url, timeout=(20, 300))
                    r.raise_for_status()
                    break
                except Exception as ex:  # noqa: BLE001
                    print('  retry', ex, flush=True)
                    time.sleep(5)
            else:
                raise SystemExit('OSM API failed for ' + url)
            root = ET.fromstring(r.content)
            for el in root:
                tags = {t.get('k'): t.get('v') for t in el.findall('tag')}
                if el.tag == 'node':
                    nodes[int(el.get('id'))] = {'type': 'node', 'id': int(el.get('id')),
                                                'lat': float(el.get('lat')), 'lon': float(el.get('lon')), 'tags': tags}
                elif el.tag == 'way':
                    ways[int(el.get('id'))] = {'type': 'way', 'id': int(el.get('id')), 'tags': tags,
                                               'nodes': [int(nd.get('ref')) for nd in el.findall('nd')]}
                elif el.tag == 'relation':
                    rels[int(el.get('id'))] = {'type': 'relation', 'id': int(el.get('id')), 'tags': tags,
                                               'members': [{'type': m.get('type'), 'ref': int(m.get('ref')), 'role': m.get('role')}
                                                           for m in el.findall('member')]}
            print(f'tile {i},{j}: nodes {len(nodes)} ways {len(ways)} rels {len(rels)}', flush=True)

    out = []
    for n in nodes.values():
        if n['tags']:
            out.append(n)
    for w in ways.values():
        geom = [{'lat': nodes[r]['lat'], 'lon': nodes[r]['lon']} for r in w['nodes'] if r in nodes]
        if len(geom) >= 2:
            out.append({'type': 'way', 'id': w['id'], 'tags': w['tags'], 'geometry': geom})
    for rel in rels.values():
        members = []
        for m in rel['members']:
            if m['type'] == 'way' and m['ref'] in ways:
                geom = [{'lat': nodes[r]['lat'], 'lon': nodes[r]['lon']} for r in ways[m['ref']]['nodes'] if r in nodes]
                members.append({'type': 'way', 'ref': m['ref'], 'role': m['role'], 'geometry': geom})
        out.append({'type': 'relation', 'id': rel['id'], 'tags': rel['tags'], 'members': members})
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'bbox_snwe': [S, W, N, E], 'source': 'api.openstreetmap.org', 'elements': out}, f)
    print(f'Saved {len(out)} elements to {OUT}')


if __name__ == '__main__':
    main()
