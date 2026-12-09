# Chapoli Dam 3D

Interactive 3D digital twin of **Chapoli M.I. Tank** (Canacona, South Goa, India). It shows the terrain, the earthen dam, reservoir water depth and monthly silt, all from survey and satellite data, in the browser.

## Features

- **3D terrain and dam**: DTM ground model, 760 m earthen dam, trees, adjustable height scale.
- **Satellite water and depth**: Sentinel-1 permanent water extent, shaded blue by Sentinel-2 relative depth (6.5–20 m), with a moving water surface.
- **What-if water level**: drag a slider from the deepest bed (15.5 m) to the dam top (41 m) to see the area and volume of stored water.
- **Silt monitoring**: Sentinel-2 silt classes (Low / Moderate / High / Very High) and silt amount for each month of 2026, drawn as a solid deposit layer.
- **Cross-section**: one-click cut through the reservoir showing earth, the silt band and the water column.
- **Live sky**: current temperature, wind, clouds and rain from Open-Meteo, plus the real sun position.
- **Point inspector**: click anywhere for coordinates, elevation and water depth.
- **Dam profile and silt report**: dam cross-section with key heights, and a month-by-month silt chart.

## Tech stack

React 19 · TypeScript · Vite 6 · Three.js · Python (data preparation)

## Getting started

Requirements: Node.js 18 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:5173.

Production build:

```bash
npm run build
npm run preview
```

## Project structure

```
data_raw/            Source data (DTM, KML boundary and contours, satellite KMZ/KML)
scripts/             Python scripts that turn raw data into app data
src/
  components/
    Scene3D/         Three.js layers (terrain, dam, water, silt, sky, weather)
    Dashboard/       UI panels, controls and popups
  data/              Generated JSON used by the app
  types/             TypeScript types
  utils/             Coordinates, analysis, live weather
public/raw_data/     Raw files served to the browser
```

## Updating the data

The app reads pre-generated JSON from `src/data/`. Regenerate it after replacing files in `data_raw/` (requires Python 3 with `numpy`, `Pillow` and `pyproj`):

| Script | Input | Output |
|---|---|---|
| `scripts/process_data.py` | DTM, tank boundary, contours | `src/data/chapoli_data.json` |
| `scripts/process_silt_data.py` | `data_raw/silt_volume/*.kmz` | `src/data/silt_series.json` |
| `scripts/process_water_depth.py` | `data_raw/permanent_water.kml`, `data_raw/depth.kml` | `src/data/water_depth.json` |
| `scripts/fetch_pimpalgaon_osm_api.py` | OpenStreetMap API (box around Pimpalgaon Joga) | `data_raw/pimpalgaon/osm/osm_raw.json` |
| `scripts/fetch_pimpalgaon_fabdem.py` | JalNetra API `POST /api/fabdem-dtm-raw` with the box KML | `data_raw/pimpalgaon/FABDEM_DTM_Pimpalgaon_box_raw.tif` |
| `scripts/build_pimpalgaon.py` | `data_raw/pimpalgaon/*.kml`, FABDEM GeoTIFF, OSM download, AWS terrain tiles (SRTM) | `src/data/pimpalgaon_data.json`, `pimpalgaon_vegetation.json`, `pimpalgaon_osm.json`, `public/pimpalgaon-depth-bathymetry.html` |
| `scripts/process_pimpalgaon_jalnetra.py` (`--fetch` calls the API) | JalNetra `/api/silt-classification`, `/api/silt-volume`, `/api/drainage` with the AOI / box KML; saved in `data_raw/pimpalgaon/jalnetra/` | `src/data/pimpalgaon_silt_series.json` (drainage is read by `build_pimpalgaon.py`) |
| `scripts/process_pimpalgaon_silt.py` | Sentinel-2 L2A (Earth Search STAC); superseded by the JalNetra series | `src/data/pimpalgaon_silt_series.json` |

Run them from the project root, for example:

```bash
python scripts/process_silt_data.py
```

## URL options

Open a site directly: `?site=varthur` or `?site=pimpalgaon`.

Preview a weather state while keeping the live temperature and wind:

- `?weather=rain`
- `?weather=cloudy`
- `?weather=clear`

## Data sources

- Dam and reservoir specifications: [Goa Water Resources Department](https://goawrd.gov.in/project/chapoli-mi-tank)
- Water level: Goa WRD gauge readings
- Water extent: Sentinel-1 SAR · Depth and silt: Sentinel-2
- Weather: [Open-Meteo](https://open-meteo.com/) (free for non-commercial use)
- Pimpalgaon Joga Dam: terrain from FABDEM V1-2 (30 m, raw) via the JalNetra API, with SRTM for the bank exposed in Feb 2000; shoreline, dam, bridges, buildings, roads, rivers and land use from [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL); silt from Sentinel-2 L2A

## Dam Discharge Simulator (demo)

Separate Vite entry for a fictional three-gate gravity dam with independent sluice control and **SIMULATED** discharge estimates.

### Run

```bash
npm install
npm run generate:dam
npm run dev
```

Open http://localhost:5173/simulator.html

Production:

```bash
npm run build
npm run preview
```

Then open `/simulator.html`.

### Regenerate the GLB

Shared dimensions live in `config/dam.json` (used by Blender, the Node exporter, and the app).

**Node fallback (used in this environment — Blender was not installed):**

```bash
npm run generate:dam
```

**Blender (preferred when installed) — Windows example:**

```bat
"C:\Program Files\Blender Foundation\Blender 4.2\blender.exe" --background --python blender\build_dam.py
```

Or if `blender` is on PATH:

```bash
blender --background --python blender/build_dam.py
```

Output: `public/models/dam.glb` with nodes `DamStructure`, `Gate_01`–`Gate_03`, outlets, chute anchors, `ReservoirSurface`, `TailwaterSurface`.

### Discharge check

```bash
npm run test:discharge
```

Demo formula (free-flow sluice): `Q = Cd · b · a · √(2 g H1)`. Submerged conditions beyond the configured limit are flagged in the UI and return 0 until a real rating curve is wired in (`config/dam.json` → `hydraulics.ratingCurveHook`).

### Simulator layout

```
config/dam.json              Shared geometry + hydraulics
blender/build_dam.py         Blender procedural exporter
scripts/generate_dam_glb.mjs Node GLB fallback
public/models/dam.glb        Loadable model
src/simulator/               Three.js + React UI
simulator.html               App entry
```

## Notes

- Satellite depth and silt values are **relative estimates**, not survey-grade measurements.
- Pimpalgaon Joga: storage volumes come from the Maharashtra WRD daily report of 02/12/2026 (gross 235.34, live 110.15, dead 125.19 Mcum; today 205.52 Mcum gross, live 72.92 %), with dam height 28.6 m and length 1560 m. FRL is 686.80 m (project brief); the modelled bed below 678 m is scaled so the reservoir holds the gross storage at FRL. WRD reports volume, not level, so MDDL (682.10 m) and the report-date level (685.65 m) are the levels at which the model holds the dead and reported gross storage. All of these are set in the `WRD` block of `scripts/build_pimpalgaon.py`. The reservoir footprint is the OSM outline plus AOI terrain connected to it up to the dam top. FABDEM shows the reservoir surface (684.5 m) and SRTM a lower one (678 m); the bank between them is SRTM ground and the bed below 678 m is modelled. A shore band where FABDEM still holds its flat 684.5 m water surface is interpolated between the measured bank and the bed, so the basin has no flat shelf. Basin Depth view shows the bed coloured by each point's depth through see-through water. Levels and depths are shown in m and ft. Tributaries are MERIT Hydro streams from JalNetra `/api/drainage`; the river outlet and canal head are located from OSM culverts, and their release is a SIMULATED scenario (no discharge data). Silt is the JalNetra series, a relative index. See [docs/PIMPALGAON_DATA_INVENTORY.md](docs/PIMPALGAON_DATA_INVENTORY.md) for the data inventory and the missing engineering information. Bridge decks run on a straight grade between the OSM abutments and are raised above full level where they cross the reservoir. Tree positions are generated inside OSM vegetation areas; trees are drawn 3x and building heights 2x for visibility at basin scale.
- Height and depth exaggeration are for display only. Readouts and calculations use real metres.
