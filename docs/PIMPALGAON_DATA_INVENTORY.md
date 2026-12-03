# Pimpalgaon Joge Dam: data inventory and gaps

Audit date: 02/12/2026. This file lists what the digital twin is built from, how each value is classified, and which engineering information is still missing. Rebuild steps are in the README.

## 1. Datasets in use

| Dataset | File(s) | Source | Used for | Provenance |
|---|---|---|---|---|
| Box KML (terrain extent) | `data_raw/pimpalgaon/Pimpalgaon_joga_box.kml` | Supplied | Terrain grid extent, drainage request | — |
| Reservoir AOI KML | `data_raw/pimpalgaon/Pimpalgaon_joga_reservoir.kml` | Supplied | Reservoir footprint limit, silt requests | — |
| FABDEM V1-2 DTM, 30 m, raw | `FABDEM_DTM_Pimpalgaon_box_raw.tif` | JalNetra `POST /api/fabdem-dtm-raw` | Terrain above the FABDEM water surface (684.5 m) | OBSERVED |
| SRTM (Feb 2000) | AWS Terrain Tiles, fetched at build time | AWS open data | Bank between the 678 m and 684.5 m water lines; fill outside the FABDEM clip | DERIVED |
| Reservoir bed below 678 m | computed in `scripts/build_pimpalgaon.py` | Geodesic valley-floor model, scaled to the official storage | Bed under the Feb 2000 water | MODELLED |
| Shore band with FABDEM's flat 684.5 m water surface | computed in `scripts/build_pimpalgaon.py` | Harmonic interpolation between the measured bank and the bed (≈350 ha) | Removes the flat shelf around the shore | INTERPOLATED |
| OpenStreetMap | `data_raw/pimpalgaon/osm/osm_raw.json` | OSM API `/api/0.6/map` | Shoreline, dam axis, outlets, rivers, canals, bridges, buildings, roads, land cover, labels | DERIVED |
| Drainage network | `data_raw/pimpalgaon/jalnetra/drainage.json`, `*_main_stream.kml`, `*_sub_stream.kml` | JalNetra `POST /api/drainage` (MERIT Hydro v1.0.1) | Tributary layer, catchment area at the dam (109.6 km²) | DERIVED |
| Silt classification, Jan–Nov 2026 | `jalnetra/silt_class.json`, `class_*.kml` | JalNetra `POST /api/silt-classification` | Silt classes on the bed, class areas and percentages | OBSERVED (satellite classes) |
| Silt volume, Jan–Nov 2026 | `jalnetra/silt_volume.json`, `volume_*.kml` | JalNetra `POST /api/silt-volume` | Silt heat map and volume | MODELLED (relative index) |
| WRD storage report, 02/12/2026 07:27 AM | `WRD` block in `scripts/build_pimpalgaon.py` | Maharashtra WRD daily report, supplied | Gross, live and dead capacity; storage on the report date | OBSERVED (one dated report, not a live feed) |
| Dam height 28.6 m, length 1560 m, FRL 686.80 m | `WRD` block | Project brief / published figures | Specs; storage calibration | OBSERVED |

## 2. JalNetra API: checked against the live OpenAPI schema

Base URL: `https://jalnetra-software-production.up.railway.app`. The brief names `/silt_classification` and `/silt_volume`; the real paths are below.

| Endpoint | Request | Response | Tested with Pimpalgaon |
|---|---|---|---|
| `POST /api/silt-classification` | multipart `kml` (AOI boundary, no buffer) | JSON per month: water area, mean silt score, P5/P95, 4 classes with `area_ha`/`percent`, `kml_id` | 200 in 41 s; 8 months (Jan–Jun, Oct, Nov 2026; months without Sentinel-2 imagery are skipped) |
| `POST /api/silt-volume` | multipart `kml` | JSON per month: `total_volume_m3`, pixel scale 10 m, assumed layer thickness 1.0 m, colour scale, `kml_id` | 200 in 36 s; same 8 months |
| `GET /api/silt/kml/{kml_id}` | — | KML GroundOverlay, embedded PNG, EPSG:4326 LatLonBox | All 16 downloaded |
| `POST /api/drainage` | multipart `kml` (area polygon) | Main-stream and sub-stream KML ids, summary | 200 in 30 s; 1 main stream (10.9 km), 15 upstreams, 30 branches |

Units and CRS: overlays are EPSG:4326 and are reprojected to UTM 43N (EPSG:32643). Areas are in ha and volumes in m³. Classification resolution is 20 m.

The API itself says its volume is "silt score × pixel area × 1.0 m assumed layer thickness — relative index, not surveyed sediment volume". The app shows silt volume and thickness as a relative index and tags them MODELLED.

## 3. Calibration and cross-checks

- **Storage:** the only modelled part of the terrain is the bed below the 678 m SRTM water surface. Its depth is scaled by ×0.952 so the reservoir holds the official 235.34 Mcum at the official FRL of 686.80 m.
- **Levels:** WRD reports volume, not level. The level for dead storage (125.19 Mcum) comes out at **682.10 m**, and the level for the reported gross storage (205.52 Mcum) at **685.65 m**. Both are DERIVED.
- **Thalweg:** MERIT Hydro puts the main stream's outlet at 664.3 m; the modelled deepest bed is 665.29 m.
- **Foundation:** dam top 691.5 m minus the 28.6 m height gives a foundation at 662.90 m, below the deepest bed.
- **Shoreline:** the FRL estimated from shoreline terrain alone was 686.0 m, within 0.8 m of the official 686.80 m.

- **Dam:** the model uses the documented 28.6 m height (labelled ≈29 m in the app).
  - The 30 m DEM holds the embankment only as a smoothed lump, about 684–685 m along the axis. The foundation is therefore taken from the natural valley floor 100–300 m downstream, at 10 m stations along the OSM axis.
  - The lowest foundation is 663.67 m, so the crest is **692.27 m**, level along the whole dam. FABDEM along the axis gives 691.1 m.
  - Downstream of the axis, DEM cells inside the embankment footprint are set to the foundation and blend back into the DEM beyond the toe; they are tagged INTERPOLATED. The upstream side and the reservoir bed are unchanged.
  - Height check at the deepest point of each third of the axis: left 28.17 m, centre 28.11 m (both within ±0.5 m of the design height), right 18.40 m, where the ground rises toward the south abutment. The single deepest section, at chainage 600 m, is exactly 28.60 m. The embankment footprint is excluded from the reservoir footprint.

## 4. Missing engineering information

These items are UNAVAILABLE. Nothing is drawn or computed for them beyond what is stated.

| Item | Status in the twin | What would close the gap |
|---|---|---|
| Hydrographic / bathymetric survey | Bed below 678 m is modelled | WRD / MERI sedimentation or capacity survey (XYZ or contours) |
| Elevation–area–capacity table | Built from the model, calibrated to 3 official volumes | Official capacity table |
| MDDL, MWL, spillway crest level | MDDL derived from dead storage; MWL and spillway not shown | Project data sheet |
| Spillway location and geometry | Not mapped in OSM; not drawn | Drawings or verified imagery |
| Outlet sill levels, gate sizes, capacities | Locations only, from OSM culverts (river outlet, canal head) | Drawings / operation manual |
| Release discharge | No data: the release is a user-set scenario tagged SIMULATED, default 0 | WRD release records or a gauge |
| Crest width, upstream and downstream slopes | Drawn with 8 m, 2.5:1, 2:1; tagged ASSUMED | Dam cross-section drawing |
| Catchment boundary polygon | Area only (MERIT, 109.6 km²) | Catchment polygon (MERIT basin delineation or WRD) |
| Continuous water level / storage feed | Single report of 02/12/2026; not shown as live | A WRD feed or API |
| Dam material | OSM says reinforced concrete; brief and published sources say earthfill; drawn as earthfill | Confirmed by WRD |

## 5. Reach of the terrain grid

The supplied box ends about 250 m east of the dam. The downstream channels are therefore shown only where they are on the grid: the river outlet's channel for 1.32 km and the canal for 1.10 km. A wider box KML would show more of both.
