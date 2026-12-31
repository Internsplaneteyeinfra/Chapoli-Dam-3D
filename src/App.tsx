import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import rawData from './data/chapoli_data.json';
import rawVarthur from './data/varthur_data.json';
import rawSiltData from './data/silt_series.json';
import rawVarthurSiltData from './data/varthur_silt_series.json';
import rawWaterDepthData from './data/water_depth.json';
import { WaterDepthPayload } from './types/waterDepth';
// Lazy-loaded with the Pimpalgaon bundle (Sentinel-2 depth 0.5–24.07 m at 83% full)
import { WaterToggleControl } from './components/Dashboard/WaterToggleControl';
import { ChapoliData, InspectionResult, ImportedSurvey, DtmSurfaceMode, LiveTelemetry } from './types/reservoir';
import {
  areaFromGrossMcm,
  fetchWrdPimpalgaonRow,
  fetchSavedWrdRow,
  isTodaysBulletin,
  readStoredWrdLive,
  wrdObservationIso,
  wrdPollIntervalMs,
  wrdRowToTelemetry,
  shouldApplyWrdRow,
  writeStoredWrdLive,
  wrdTodayIso
} from './utils/wrdDailyReport';
import {
  WATER_DEPTH_POLL_MS,
  apiDepthIsAccurate,
  fetchLiveWaterDepth,
  readCachedWaterDepth,
  type LiveWaterDepth
} from './utils/liveWaterDepth';
import { SiltSeriesPayload, SiltVisualMode } from './types/silt';
import { SedimentAnalysisEngine } from './utils/sedimentAnalysis';
import { ReservoirCanvas } from './components/Scene3D/ReservoirCanvas';
import { Spline, SlidersHorizontal, FileDown, Waves, Thermometer, Wind, Droplets, CloudSun, CloudMoon, Map as MapIcon } from 'lucide-react';
import {
  LiveWeather, describeWeather, describeForecastSky, rainIntensityFor, compassLabel, fetchLiveWeather
} from './utils/liveWeather';
import { ReservoirOverviewAndInspectorPanel } from './components/Dashboard/ReservoirOverviewAndInspectorPanel';
import { RightVerticalToolbar, RightToolbarTab } from './components/Dashboard/RightVerticalToolbar';
import { computeGateDischarge, liftFromOpeningPct } from './simulator/discharge';
import { SiltTimelineControl } from './components/Dashboard/SiltTimelineControl';
import { CrossSectionModal } from './components/Dashboard/CrossSectionModal';
import { SedimentVolumeModal } from './components/Dashboard/SedimentVolumeCard';
import { SurveyImportModal } from './components/Dashboard/SurveyImportModal';
import { ExportReportModal } from './components/Dashboard/ExportReportModal';
import { PushpawatiRiverView } from './components/Scene3D/PushpawatiRiverView';
import { DamElevationProfileModal } from './components/Dashboard/DamElevationProfileModal';
import { DepthChartModal } from './components/Dashboard/DepthChartModal';
import './components/hud/pimpalgaon-hud.css';
import { KpiCarousel } from './components/hud/KpiCarousel';
import chapoliLogo from './assets/chapoli-logo.png';
import pimpalgaonLogo from './assets/pimpalgaon-logo.png';
import { VegetationPayload } from './types/vegetation';
import { OsmFeaturesPayload } from './types/osm';
import type { TributaryNetworkPayload } from './types/tributaries';
import type { LiveWaterOverlay } from './types/liveWater';
import type { ChainagePayload } from './types/chainage';
import { HydroControls } from './components/Dashboard/OutletDischargeControl';
import { PimpalgaonSceneLoader, PimpalgaonLoadPhase } from './components/Dashboard/PimpalgaonSceneLoader';
import { PimpalgaonTwinGlassBox, TwinCenterLogo, TwinHudMarks } from './components/Dashboard/PimpalgaonTwinGlass';
import { StreamFlowBar } from './components/Dashboard/StreamFlowBar';
import type { StreamDay } from './utils/streamFlow';
import { dayIST } from './utils/nadiDischarge';
import { AquaTerraGis, EtExcelStage } from './components/Dashboard/AquaTerraGis';
import './components/Dashboard/aqua-terra-gis.css';
import type { EtCell } from './utils/evapotranspiration';
import {
  EtPayload,
  EtVariable,
  ET_POLL_MS,
  buildEtCells,
  cachedEvapotranspiration,
  etKpis,
  istToday,
  loadEvapotranspiration,
  dataDateForToday
} from './utils/evapotranspiration';
import { ChainageNavigator } from './components/Dashboard/ChainageNavigator';
import { buildChainageLandmarks, chainageIndexAt, formatChainage, landmarkNear } from './utils/chainageProfile';
import { formatSiltK } from './utils/siltMonthDelta';
import { cachedBankErosion, loadBankErosion, type BankErosionPayload } from './utils/bankErosion';
import { BankErosionPanel } from './components/Dashboard/BankErosionPanel';
import { fetchNadiTwinReach, qAtChainage, type GlofasReach } from './utils/basinLive';

const chapoliSiltData = (rawSiltData as unknown) as SiltSeriesPayload;
const varthurSiltData = (rawVarthurSiltData as unknown) as SiltSeriesPayload;

type SiteId = 'chapoli' | 'varthur' | 'pimpalgaon';

const SITE_BATHYMETRY: Record<SiteId, { title: string; src: string }> = {
  chapoli: { title: 'Chapoli Bathymetry', src: '/depth-bathymetry.html' },
  varthur: { title: 'Varthur Bathymetry', src: '/varthur-depth-bathymetry.html' },
  pimpalgaon: { title: 'Pimpalgaon Joga Bathymetry', src: '/pimpalgaon-depth-bathymetry.html' }
};

/** Pimpalgaon Joga is a ~10 km basin (~35 MB of data), so it is loaded only when selected. */
interface PimpalgaonBundle {
  data: ChapoliData;
  silt: SiltSeriesPayload;
  vegetation: VegetationPayload;
  osm: OsmFeaturesPayload;
  waterDepth: WaterDepthPayload;
  chainage: ChainagePayload;
  tributaries: TributaryNetworkPayload;
  liveWater: LiveWaterOverlay;
}

const loadPimpalgaon = async (): Promise<PimpalgaonBundle> => {
  const [data, silt, vegetation, osm, waterDepth, chainage, tributaries, liveWater] = await Promise.all([
    import('./data/pimpalgaon_data.json'),
    import('./data/pimpalgaon_silt_series.json'),
    import('./data/pimpalgaon_vegetation.json'),
    import('./data/pimpalgaon_osm.json'),
    import('./data/pimpalgaon_water_depth.json'),
    import('./data/pimpalgaon_chainage.json'),
    import('./data/pimpalgaon_tributaries.json'),
    import('./data/pimpalgaon_live_water.json')
  ]);
  return {
    data: (data.default as unknown) as ChapoliData,
    silt: (silt.default as unknown) as SiltSeriesPayload,
    vegetation: (vegetation.default as unknown) as VegetationPayload,
    osm: (osm.default as unknown) as OsmFeaturesPayload,
    waterDepth: (waterDepth.default as unknown) as WaterDepthPayload,
    chainage: (chainage.default as unknown) as ChainagePayload,
    tributaries: (tributaries.default as unknown) as TributaryNetworkPayload,
    liveWater: (liveWater.default as unknown) as LiveWaterOverlay
  };
};

const bootSite = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('site') : null;
const pimpalgaonBoot: Promise<PimpalgaonBundle> | null =
  typeof window !== 'undefined' && bootSite !== 'chapoli' && bootSite !== 'varthur' ? loadPimpalgaon() : null;

const getWeatherEmoji = (weather: LiveWeather | null): string => {
  if (!weather || !weather.ok) return '🌦️';
  if (weather.precipitationMm >= 0.1) {
    if (weather.precipitationMm >= 7.6) return '⛈️';
    if (weather.precipitationMm >= 2.5) return '🌧️';
    return '🌦️';
  }
  if (weather.cloudCover >= 80) return '☁️';
  if (weather.cloudCover >= 35) return weather.isDay ? '⛅' : '☁️';
  return weather.isDay ? '☀️' : '🌙';
};

export const App: React.FC = () => {
  const [siteId, setSiteId] = useState<SiteId>('chapoli');
  const [pimpalgaon, setPimpalgaon] = useState<PimpalgaonBundle | null>(null);
  const [wrdLive, setWrdLive] = useState<LiveTelemetry | null>(() => readStoredWrdLive());
  const wrdLiveRef = useRef(wrdLive);
  wrdLiveRef.current = wrdLive;
  const urlSite = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('site') : null;
  const bootPimpalgaon = urlSite !== 'chapoli' && urlSite !== 'varthur';
  const [siteLoading, setSiteLoading] = useState<boolean>(bootPimpalgaon);
  const [loadPhase, setLoadPhase] = useState<PimpalgaonLoadPhase>(bootPimpalgaon ? 'data' : 'scene');
  const [sceneReady, setSceneReady] = useState<boolean>(false);
  const loaderPlayingRef = useRef(false);
  const siteDataFor = (id: SiteId, bundle: PimpalgaonBundle | null = pimpalgaon): ChapoliData =>
    id === 'pimpalgaon' && bundle ? bundle.data : ((id === 'varthur' ? rawVarthur : rawData) as unknown) as ChapoliData;
  const siltDataFor = (id: SiteId, bundle: PimpalgaonBundle | null = pimpalgaon): SiltSeriesPayload =>
    id === 'pimpalgaon' && bundle ? bundle.silt : id === 'varthur' ? varthurSiltData : chapoliSiltData;
  const data = siteDataFor(siteId);
  // Pimpalgaon water figures come only from the live WRD bulletin, never the packed older report.
  const liveTelemetry = siteId === 'pimpalgaon' ? wrdLive : data.live_telemetry;
  const [satDepth, setSatDepth] = useState<LiveWaterDepth | null>(() => readCachedWaterDepth());
  const siltData = siltDataFor(siteId);
  const chapoliWaterDepthData = (rawWaterDepthData as unknown) as WaterDepthPayload;
  const waterDepthData: WaterDepthPayload | undefined =
    siteId === 'pimpalgaon' ? pimpalgaon?.waterDepth : siteId === 'chapoli' ? chapoliWaterDepthData : undefined;
  const engine = useMemo(() => new SedimentAnalysisEngine(data), [data]);
  const [liveWeather, setLiveWeather] = useState<LiveWeather | null>(null);
  const [isMobileWeatherOpen, setIsMobileWeatherOpen] = useState<boolean>(false);
  const [chainageM, setChainageM] = useState(0);
  const [nadiReach, setNadiReach] = useState<GlofasReach | null>(null);

  useEffect(() => {
    let cancelled = false;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const weather = await fetchLiveWeather(data.origin.lat, data.origin.lon);
        if (!cancelled) setLiveWeather(weather);
      } finally {
        busy = false;
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [data.origin.lat, data.origin.lon]);

  useEffect(() => {
    if (siteId !== 'pimpalgaon' || !pimpalgaon) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failStreak = 0;
    let latestRow: Awaited<ReturnType<typeof fetchWrdPimpalgaonRow>> | null = null;

    const applyRow = (row: Awaited<ReturnType<typeof fetchWrdPimpalgaonRow>>) => {
      if (!shouldApplyWrdRow(row, wrdLiveRef.current)) return row;
      const tel = wrdRowToTelemetry(
        row,
        pimpalgaon.data.storage_curve,
        pimpalgaon.data.live_telemetry,
        pimpalgaon.data.baseline_specs.deepestBedLevel_m
      );
      setWrdLive(tel);
      writeStoredWrdLive(tel);
      setWaterLevel(tel.reportedLevel_m);
      latestRow = row;
      return row;
    };

    const pull = () => {
      void fetchWrdPimpalgaonRow({
        refresh: true,
        minDateIso: wrdObservationIso(wrdLiveRef.current?.lastObservation) || undefined
      })
        .then((row) => {
          if (cancelled) return;
          failStreak = 0;
          applyRow(row);
          schedule(row);
        })
        .catch((err) => {
          console.warn('[WRD] daily report unavailable', err);
          failStreak += 1;
          if (!cancelled) schedule(latestRow);
        });
    };

    const schedule = (row: Awaited<ReturnType<typeof fetchWrdPimpalgaonRow>> | null) => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(pull, wrdPollIntervalMs(row, failStreak));
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') pull();
    };
    const onOnline = () => pull();

    // The last saved entry first, so no made-up figure stands in while today's is read
    void fetchSavedWrdRow().then((row) => { if (row && !cancelled) applyRow(row); });
    pull();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [siteId, pimpalgaon]);

  // The water in view stands at the last bulletin's level whenever Pimpalgaon is shown
  useEffect(() => {
    if (siteId === 'pimpalgaon' && pimpalgaon && wrdLive) setWaterLevel(wrdLive.reportedLevel_m);
  }, [siteId, pimpalgaon, wrdLive?.reportedLevel_m]);

  // Satellite depth: send today's WRD depth as the scale, then keep the API result only if it
  // measures depth on its own and agrees with the bulletin. Otherwise the WRD depth stays on screen.
  useEffect(() => {
    const bed = pimpalgaon?.data.baseline_specs.deepestBedLevel_m;
    const wrdDepth =
      wrdLive?.maxDepth_m ??
      (wrdLive && bed != null ? Math.max(0, wrdLive.reportedLevel_m - bed) : null);
    if (siteId !== 'pimpalgaon' || wrdDepth == null) return;
    let cancelled = false;
    const minM = 0.5;
    const maxM = Math.max(minM + 0.5, wrdDepth);
    const pull = () => {
      void fetchLiveWaterDepth(minM, maxM)
        .then((depth) => {
          if (!cancelled) setSatDepth(depth);
        })
        .catch((err) => {
          console.warn('[depth] JalNetra water-depth unavailable', err);
        });
    };
    pull();
    const timer = window.setInterval(pull, WATER_DEPTH_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [siteId, pimpalgaon, wrdLive?.maxDepth_m, wrdLive?.reportedLevel_m, wrdLive?.lastObservation]);

  // Operational Simulation State
  const [waterLevel, setWaterLevel] = useState<number>(38.25); // Default to FRL (38.25m)
  const [verticalExaggeration, setVerticalExaggeration] = useState<number>(4.0); // 4x so the hills, dam and carved basin read clearly on load
  const [sampleMode, setSampleMode] = useState<boolean>(false); // Default to false (real observed survey bathymetry & Sentinel-2 silt)
  const [activeTool, setActiveTool] = useState<'inspect' | 'transect' | 'measure' | null>('inspect');
  const [dtmMode, setDtmMode] = useState<DtmSurfaceMode>('bathymetric');

  // Right-side Vertical Toolbar & Drawer State (RIVER.EYE style)
  const [activeRightTab, setActiveRightTab] = useState<RightToolbarTab>(null);
  const [viewPresetTrigger, setViewPresetTrigger] = useState<{ preset: 'perspective' | 'top' | 'depth' | 'side' | 'reset' | 'section'; timestamp: number } | null>(null);

  const handleSelectViewPreset = (preset: 'perspective' | 'top' | 'depth' | 'side' | 'reset' | 'section') => {
    setViewPresetTrigger({ preset, timestamp: performance.now() });
  };

  // 3D Layer Visibility & Rendering
  const [terrainVisible, setTerrainVisible] = useState<boolean>(true);
  // Simulated water-level plane is off by default; the satellite permanent water + depth layer replaces it
  const [waterVisible, setWaterVisible] = useState<boolean>(false);
  const [permanentWaterVisible, setPermanentWaterVisible] = useState<boolean>(true);
  // Satellite water body / basin depth exaggeration (x5 so the 6.5-20 m column reads in 3D)
  const [permanentWaterDepthScale, setPermanentWaterDepthScale] = useState<number>(5);
  // Pimpalgaon: mild dual scales so hills stay natural (Google Earth–like), basin still readable
  // 83% full ≈ 195.3 MCM on the storage curve → ~685.25 m MSL (Sentinel depth max 24.07 m)
  const PIMPALGAON_OPERATING_LEVEL_M = 685.25;
  const PIMPALGAON_HILLS_EXAGGERATION = 1.45;
  const PIMPALGAON_BASIN_EXAGGERATION_DEFAULT = 30;
  const [pimpalgaonBasinExaggeration, setPimpalgaonBasinExaggeration] = useState<number>(
    PIMPALGAON_BASIN_EXAGGERATION_DEFAULT
  );
  // Satellite water surface sits at the observed SCADA level (falls back to FRL)
  const observedWaterLevel = data.live_telemetry?.reportedLevel_m ?? 38.25;
  const [waterOpacity, setWaterOpacity] = useState<number>(0.90);
  const [bedVisible, setBedVisible] = useState<boolean>(true);
  const [damVisible, setDamVisible] = useState<boolean>(true);
  const [damScaleVisible, setDamScaleVisible] = useState<boolean>(true);
  const [sedimentVisible, setSedimentVisible] = useState<boolean>(false); // Default to clean natural bed without Z-fighting
  const [sedimentOpacity, setSedimentOpacity] = useState<number>(0.85);
  const [treesVisible, setTreesVisible] = useState<boolean>(true); // 3D Trees and natural forest vegetation across catchment
  const [osmVisible, setOsmVisible] = useState<boolean>(true); // OpenStreetMap buildings, roads, rivers and labels
  const [tributariesVisible, setTributariesVisible] = useState<boolean>(true); // MERIT Hydro drainage
  const [kmlTributariesVisible, setKmlTributariesVisible] = useState<boolean>(true);
  const [streamFlowOpen, setStreamFlowOpen] = useState(false);
  const [streamFlowDate, setStreamFlowDate] = useState<string | null>(null);
  const [streamDay, setStreamDay] = useState<StreamDay | null>(null);
  /** Where the 3D camera is asked to fly: one stream, or (id null) all of them */
  const [streamFocus, setStreamFocus] = useState<{ id: string | null; at: number } | null>(null);
  const [kmlLiveWaterVisible, setKmlLiveWaterVisible] = useState<boolean>(true);
  const [outletsVisible, setOutletsVisible] = useState<boolean>(true); // release outlets and channels
  // Release scenario per outlet (m³/s). No measured discharge exists, so every outlet starts closed.
  const [outletDischarge, setOutletDischarge] = useState<Record<string, number>>({});
  /** Spillway gate opening %, keyed by spillway_gate_N. Starts closed. */
  const [spillwayOpening, setSpillwayOpening] = useState<Record<string, number>>({});
  const [contoursVisible, setContoursVisible] = useState<boolean>(false); // Turn off contours by default so terrain is not a wireframe mesh
  const [wireframe, setWireframe] = useState<boolean>(false);
  const [hillshade, setHillshade] = useState<boolean>(true);
  const [sectionCutX, setSectionCutX] = useState<number | null>(null);

  // One-click cross-section through the middle of the reservoir, viewed square-on from the west
  const SECTION_CUT_X = -40;
  const handleToggleSection = (on: boolean) => {
    setSectionCutX(on ? (siteId === 'chapoli' ? SECTION_CUT_X : 0) : null);
    handleSelectViewPreset(on ? 'section' : 'perspective');
  };

  // Sentinel-2 Silt Classification & Volume Surface Series
  const [siltVisible, setSiltVisible] = useState<boolean>(false); // opens on the water view; Silt pill turns it on
  const [siltMonth, setSiltMonth] = useState<string>(chapoliSiltData.activeDefaultMonth); // peak-volume month from the silt series
  const [siltVisualMode, setSiltVisualMode] = useState<SiltVisualMode>('classification');
  const [siltOpacity, setSiltOpacity] = useState<number>(0.85);
  const [siltThicknessMultiplier, setSiltThicknessMultiplier] = useState<number>(1.0);

  // Inspection & Cross-Section Transect
  const [inspectedPoint, setInspectedPoint] = useState<InspectionResult | null>(null);
  const [transectPoints, setTransectPoints] = useState<{ start: [number, number]; end: [number, number] }>({
    start: [0, -450], // North Inflow
    end: [0, 400]     // South Dam Face
  });
  const [activePresetName, setActivePresetName] = useState<string>('Longitudinal Thalweg (Inflow to Dam)');

  // fromUrl: the ?site= link starts with the loader already up (siteLoading true), so it must not be blocked by it
  const selectSite = async (nextId: SiteId, fromUrl = false) => {
    if (nextId === siteId || (siteLoading && !fromUrl)) return;
    let bundle = pimpalgaon;
    if (nextId === 'pimpalgaon') {
      setSiteLoading(true);
      setSceneReady(false);
      setLoadPhase('data');
      if (!fromUrl) loaderPlayingRef.current = false;
      try {
        if (!bundle) {
          bundle = await (pimpalgaonBoot ?? loadPimpalgaon());
          setPimpalgaon(bundle);
        }
        // Building the 3D scene blocks the page, so let the video get going first (3 s at most)
        const waitFrom = performance.now();
        while (!loaderPlayingRef.current && performance.now() - waitFrom < 3000) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
        setLoadPhase('scene');
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      } catch (err) {
        console.error('Could not load Pimpalgaon Joga data', err);
        setSiteLoading(false);
        return;
      }
    } else {
      setSiteLoading(false);
    }
    const next = siteDataFor(nextId, bundle);
    const nextSilt = siltDataFor(nextId, bundle);
    setSiteId(nextId);
    if (nextId !== 'pimpalgaon') setTwinGlassOpen(false);
    setWaterLevel(
      nextId === 'chapoli'
        ? 38.25
        : wrdLive?.reportedLevel_m ??
          (nextId === 'pimpalgaon' ? PIMPALGAON_OPERATING_LEVEL_M : next.baseline_specs.frl_m)
    );
    setVerticalExaggeration(nextId === 'pimpalgaon' ? PIMPALGAON_HILLS_EXAGGERATION : 4.0);
    setPimpalgaonBasinExaggeration(PIMPALGAON_BASIN_EXAGGERATION_DEFAULT);
    setWaterVisible(nextId === 'varthur');
    setWaterOpacity(nextId === 'pimpalgaon' ? 0.28 : 0.90);
    // Chapoli uses satellite depth; Pimpalgaon shows KML Water by default, Depth off
    setPermanentWaterVisible(nextId === 'chapoli');
    setKmlLiveWaterVisible(true);
    setDamVisible(nextId !== 'varthur');
    setTreesVisible(nextId !== 'varthur');
    setOsmVisible(true);
    // MERIT drainage / OSM stream ribbons are overlays — hide on Pimpalgaon for a clean basin
    setTributariesVisible(nextId !== 'pimpalgaon');
    setOutletsVisible(true);
    setOutletDischarge({});
    setSpillwayOpening({});
    setSiltVisible(false);
    setSiltMonth(nextSilt.activeDefaultMonth);
    setSiltVisualMode('classification');
    setSedimentVisible(false);
    setDtmMode('bathymetric');
    setSectionCutX(null);
    setInspectedPoint(null);
    setSampleMode(false);
    if (nextId === 'chapoli') {
      setTransectPoints({ start: [0, -450], end: [0, 400] });
      setActivePresetName('Longitudinal Thalweg (Inflow to Dam)');
    } else if (next.default_transect) {
      setTransectPoints({ start: next.default_transect.start, end: next.default_transect.end });
      setActivePresetName(next.default_transect.name);
    } else {
      const xs = next.tank.coords_local.map(p => p[0]);
      const zs = next.tank.coords_local.map(p => p[1]);
      const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
      setTransectPoints({ start: [midX, Math.min(...zs)], end: [midX, Math.max(...zs)] });
      setActivePresetName('North to south across Varthur Lake');
    }
  };

  // Default start is Pimpalgaon Joga; ?site=chapoli | varthur still opens those sites
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('site');
    if (requested === 'chapoli') return;
    void selectSite(requested === 'varthur' ? 'varthur' : 'pimpalgaon', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!siteLoading) return;
    const t = window.setTimeout(() => setSiteLoading(false), 90000);
    return () => window.clearTimeout(t);
  }, [siteLoading]);

  // Modals
  const [isDamProfileOpen, setIsDamProfileOpen] = useState<boolean>(false);
  const [isCrossSectionOpen, setIsCrossSectionOpen] = useState<boolean>(false);
  const [isVolumeModalOpen, setIsVolumeModalOpen] = useState<boolean>(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);
  const [isRiverOpen, setIsRiverOpen] = useState<boolean>(false);
  const closeRiver = useCallback(() => setIsRiverOpen(false), []);
  const [isDamSimOpen, setIsDamSimOpen] = useState<boolean>(false);
  const [isDepthBathymetryOpen, setIsDepthBathymetryOpen] = useState<boolean>(false);
  const [isDepthChartOpen, setIsDepthChartOpen] = useState<boolean>(false);
  const [twinGlassOpen, setTwinGlassOpen] = useState<boolean>(false);
  const [etOpen, setEtOpen] = useState(false);
  const [etPayload, setEtPayload] = useState<EtPayload | null>(() => cachedEvapotranspiration());
  const [etLoading, setEtLoading] = useState(false);
  const [etError, setEtError] = useState<string | null>(null);
  const [etVariable, setEtVariable] = useState<EtVariable>('ET0');
  const [etCellsOn, setEtCellsOn] = useState(true);
  const [etPointsOn, setEtPointsOn] = useState(true);
  const [etSelectedId, setEtSelectedId] = useState<string | null>(null);
  const [etFocusAt, setEtFocusAt] = useState<number | null>(null);
  const [etFocusZoom, setEtFocusZoom] = useState<'in' | 'out'>('in');
  const [etZoomedIn, setEtZoomedIn] = useState(false);
  const [etFullValues, setEtFullValues] = useState(false);
  const [etExcelOpen, setEtExcelOpen] = useState(false);
  const [etTip, setEtTip] = useState<{ x: number; y: number; cell: EtCell } | null>(null);
  const [etIstDay, setEtIstDay] = useState(istToday);
  const [bankErosionOpen, setBankErosionOpen] = useState(false);
  const [bankErosionPayload, setBankErosionPayload] = useState<BankErosionPayload | null>(() => cachedBankErosion());
  const [bankErosionLoading, setBankErosionLoading] = useState(false);
  const [bankErosionError, setBankErosionError] = useState<string | null>(null);
  const bankErosionRequestRef = useRef(0);

  const runBankErosion = async (force: boolean) => {
    const req = ++bankErosionRequestRef.current;
    setBankErosionLoading(true);
    setBankErosionError(null);
    try {
      const payload = await loadBankErosion(force);
      if (req === bankErosionRequestRef.current) setBankErosionPayload(payload);
    } catch (err) {
      if (req !== bankErosionRequestRef.current) return;
      const msg = (err as Error).message || 'Bank erosion request failed';
      setBankErosionError(
        /50[24]|timed out|abort/i.test(msg)
          ? 'JalNetra did not finish the 2016–2026 Landsat analysis in time (server timeout). Try again later.'
          : msg
      );
    } finally {
      if (req === bankErosionRequestRef.current) setBankErosionLoading(false);
    }
  };

  const toggleBankErosion = () => {
    if (bankErosionOpen) {
      setBankErosionOpen(false);
      return;
    }
    setBankErosionOpen(true);
    if (!bankErosionPayload && !bankErosionLoading) void runBankErosion(false);
  };

  useEffect(() => {
    const id = window.setInterval(() => setEtIstDay(istToday()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (siteId !== 'pimpalgaon') return;
    let stop = false;
    const run = async (force: boolean) => {
      if (etOpen) setEtLoading(true);
      try {
        const next = await loadEvapotranspiration(force);
        if (!stop) {
          setEtPayload(next);
          setEtError(null);
        }
      } catch (err) {
        if (!stop) setEtError(err instanceof Error ? err.message : 'Evapotranspiration failed');
      } finally {
        if (!stop) setEtLoading(false);
      }
    };
    void run(false);
    const id = window.setInterval(() => void run(true), ET_POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [siteId, etOpen, etIstDay]);

  const etCells = useMemo(() => {
    if (!etPayload) return [];
    return buildEtCells(etPayload, etIstDay);
  }, [etPayload, etIstDay]);

  useEffect(() => {
    const handleBathymetryMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'chapoli:close-bathymetry') setIsDepthBathymetryOpen(false);
    };
    window.addEventListener('message', handleBathymetryMessage);
    return () => window.removeEventListener('message', handleBathymetryMessage);
  }, []);

  // Registered Bathymetric Surveys
  const [surveys, setSurveys] = useState<ImportedSurvey[]>([
    {
      id: 'chapoli-fabdem-dtm',
      name: 'FABDEM DTM (Clipped, No Smoothing) & 1m Bathymetry',
      surveyDate: '2026-10-21',
      surveyor: 'Copernicus FABDEM & Goa WRD',
      pointCount: data.dem.rawDemValidCells,
      meanElevation: data.dem.meanElevation,
      isCustom: false
    }
  ]);
  const [activeSurveyId, setActiveSurveyId] = useState<string>('chapoli-fabdem-dtm');

  // Compute live water storage & sediment statistics
  const waterStorage = useMemo(() => engine.calculateWaterStorage(waterLevel), [engine, waterLevel]);
  const liveGlance = useMemo(() => {
    const gross = wrdLive?.reportedStorage_MCM;
    if (siteId !== 'pimpalgaon' || gross == null || !Number.isFinite(gross)) {
      return { areaHa: waterStorage.areaHa, volumeMCM: waterStorage.volumeMCM };
    }
    return {
      areaHa: areaFromGrossMcm(data.storage_curve, gross) ?? waterStorage.areaHa,
      volumeMCM: Math.round(gross * 100) / 100
    };
  }, [siteId, wrdLive?.reportedStorage_MCM, data.storage_curve, waterStorage.areaHa, waterStorage.volumeMCM]);

  const siteOsm = siteId === 'pimpalgaon' ? pimpalgaon?.osm ?? null : null;
  const chainagePayload = siteId === 'pimpalgaon' ? pimpalgaon?.chainage ?? null : null;
  const chainageLandmarks = useMemo(
    () =>
      chainagePayload
        ? buildChainageLandmarks(chainagePayload, siteOsm, data.dam_geometry)
        : [],
    [chainagePayload, siteOsm, data.dam_geometry]
  );
  const chainageNearby = useMemo(
    () => (chainageLandmarks.length ? landmarkNear(chainageLandmarks, chainageM) : null),
    [chainageLandmarks, chainageM]
  );

  useEffect(() => {
    if (!pimpalgaon?.chainage) return;
    const marks = buildChainageLandmarks(pimpalgaon.chainage, pimpalgaon.osm, pimpalgaon.data.dam_geometry);
    const dam = marks.find((m) => m.id === 'dam');
    setChainageM(dam?.chainage_m ?? 0);
  }, [pimpalgaon]);
  const spillwayGateState = useMemo(() => {
    const spill = data.dam_geometry?.spillway;
    if (siteId !== 'pimpalgaon' || !spill?.gates) return [];
    // The embedded spillway GLB and the dam-view panel contain five operable gates.
    const n = Math.max(1, Math.min(5, spill.gates));
    const pier = spill.pierWidth_m || 2.4;
    const span = Math.max(40, Math.min(180, spill.chainageTo_m - spill.chainageFrom_m));
    const width = Math.max(5, (span - pier * (n + 1)) / n);
    const crest = spill.crest_m;
    const sill = crest - 2;
    const travel = Math.min(7, Math.max(3.5, (data.dam_geometry?.topOfDam_m ?? crest + 5) - crest)) * 0.75;
    const ds = data.dam_geometry?.minDrawdownLevel_m ?? sill - 8;
    return Array.from({ length: n }, (_, i) => {
      const id = `spillway_gate_${i + 1}`;
      const openingPct = spillwayOpening[id] ?? 0;
      const opening_m = liftFromOpeningPct(openingPct, travel);
      const r = computeGateDischarge({
        opening_m,
        width_m: width,
        sillElevation_m: sill,
        upstreamWaterLevel_m: waterLevel,
        downstreamWaterLevel_m: ds,
        Cd: 0.6,
        g_m_s2: 9.80665,
        minOpening_m: 0.04,
        submergenceLimit: 0.7
      });
      return { id, label: `Gate ${i + 1}`, openingPct, q_m3s: r.Q_m3s, opening_m };
    });
  }, [siteId, data.dam_geometry, spillwayOpening, waterLevel, data.baseline_specs]);

  const spillwayDischarge = useMemo(() => {
    const out: Record<string, { q_m3s: number; opening_m: number; openingPct: number }> = {};
    for (const g of spillwayGateState) out[g.id] = { q_m3s: g.q_m3s, opening_m: g.opening_m, openingPct: g.openingPct };
    return out;
  }, [spillwayGateState]);

  const totalDischargeM3s = useMemo(() => {
    const spill = spillwayGateState.reduce((s, g) => s + g.q_m3s, 0);
    const outlets = Object.values(outletDischarge).reduce((s, q) => s + q, 0);
    const wrd = liveTelemetry?.discharge_cumecs ?? 0;
    return spill + outlets + wrd;
  }, [spillwayGateState, outletDischarge, liveTelemetry]);

  useEffect(() => {
    if (siteId !== 'pimpalgaon') return;
    let cancelled = false;
    let busy = false;
    const pull = async () => {
      if (busy) return;
      busy = true;
      const g = await fetchNadiTwinReach();
      if (!cancelled) setNadiReach(g);
      busy = false;
    };
    void pull();
    const t = window.setInterval(pull, 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void pull(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [siteId]);

  const liveChainageQ = qAtChainage(nadiReach, chainageM);
  const riverQUp = nadiReach?.qUp ?? nadiReach?.qNow ?? null;
  const riverQOutlet = nadiReach?.qOutlet ?? null;
  const nadiClimate = nadiReach?.climate;
  const displayWeather: LiveWeather | null =
    siteId === 'pimpalgaon' && nadiClimate?.ok
      ? {
          temperatureC: nadiClimate.temperatureC,
          cloudCover: liveWeather?.cloudCover ?? 0,
          // Same current reading that drives the 3D rain, so card and scene always agree
          precipitationMm: liveWeather?.precipitationMm ?? 0,
          weatherCode: liveWeather?.weatherCode ?? 0,
          isDay: liveWeather?.isDay ?? true,
          windSpeedKmh: nadiClimate.windKmh,
          windDirectionDeg: liveWeather?.windDirectionDeg ?? 0,
          nextHourForecast: liveWeather?.nextHourForecast ?? null,
          fetchedAt: new Date(nadiClimate.fetchedAt),
          ok: true
        }
      : liveWeather;
  const wet0AtChainage = useMemo(() => {
    if (!etCells.length) return null;
    const pts = chainagePayload?.points;
    if (!chainagePayload || !pts?.length) {
      return etCells.reduce((s, c) => s + c.wet0, 0) / etCells.length;
    }
    const p = pts[chainageIndexAt(chainagePayload, chainageM)];
    let best = etCells[0];
    let bestD = Infinity;
    for (const c of etCells) {
      const d = (c.lon - p.lon) ** 2 + (c.lat - p.lat) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best.wet0;
  }, [etCells, chainagePayload, chainageM]);
  /** The day the WET0 figure is for, and whether it can no longer be refreshed */
  const etDataDay = etPayload ? dataDateForToday(etPayload, etIstDay) : null;
  const etOld = Boolean(etDataDay && (etError || etDataDay !== etIstDay));
  const shortDay = (iso: string) =>
    new Date(`${iso}T12:00:00+05:30`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const soilLoss = useMemo(() => {
    const tl = siltData.timeline;
    if (tl.length < 2) return null;
    const first = tl[0];
    const last = tl[tl.length - 1];
    const firstRec = siltData.months[first.key];
    const lastRec = siltData.months[last.key];
    return {
      // The last satellite day in the stored series, where its source note gives one
      through: /through (\d{4}-\d{2}-\d{2})/.exec((siltData as { source?: string }).source ?? '')?.[1],
      m3: last.volumeM3 - first.volumeM3,
      from: first.month,
      to: last.month,
      fromFull: firstRec?.dateLabel || first.fullName || first.month,
      toFull: lastRec?.dateLabel || last.fullName || last.month
    };
  }, [siltData]);

  const hydroControls = useMemo<HydroControls | undefined>(() => {
    const hasOsm = Boolean(siteOsm && ((siteOsm.tributaries?.length ?? 0) > 0 || (siteOsm.outlets?.length ?? 0) > 0));
    if (!hasOsm && spillwayGateState.length === 0) return undefined;
    return {
      tributariesVisible,
      setTributariesVisible,
      outletsVisible,
      setOutletsVisible,
      outlets: siteOsm?.outlets ?? [],
      discharge: outletDischarge,
      setDischarge: (id: string, q: number) => setOutletDischarge((prev) => ({ ...prev, [id]: q })),
      drainageSource: siteOsm?.drainageSource,
      spillwayGates: spillwayGateState.map(({ id, label, openingPct, q_m3s }) => ({
        id, label, openingPct, q_m3s
      })),
      setSpillwayOpening: (id: string, pct: number) =>
        setSpillwayOpening((prev) => ({ ...prev, [id]: Math.min(100, Math.max(0, pct)) }))
    };
  }, [siteOsm, tributariesVisible, outletsVisible, outletDischarge, spillwayGateState]);

  useEffect(() => {
    (window as unknown as { __pimpalgaonWater?: unknown }).__pimpalgaonWater = {
      setAll: (pct: number) => {
        const next: Record<string, number> = {};
        const n = spillwayGateState.length || 6;
        for (let i = 1; i <= n; i++) next[`spillway_gate_${i}`] = pct;
        setSpillwayOpening(next);
      },
      setOne: (index: number, pct: number) => {
        setSpillwayOpening((prev) => ({ ...prev, [`spillway_gate_${index}`]: pct }));
      },
      get: () => spillwayGateState,
      setWater: (m: number) => setWaterLevel(m)
    };
  }, [spillwayGateState]);

  const sedimentStats = useMemo(() => engine.computeSedimentStats(sampleMode), [engine, sampleMode]);

  // Handle custom interactive transect drawn on 3D canvas
  const handleTransectDrawn = (start: [number, number], end: [number, number]) => {
    setTransectPoints({ start, end });
    setActivePresetName('Custom 3D Cut');
    setIsCrossSectionOpen(true);
    setActiveTool('inspect');
  };

  const handleSelectPreset = (start: [number, number], end: [number, number], name: string) => {
    setTransectPoints({ start, end });
    setActivePresetName(name);
  };

  const handleImportSurvey = (newSurvey: ImportedSurvey) => {
    setSurveys((prev) => [newSurvey, ...prev]);
    setActiveSurveyId(newSurvey.id);
  };

  // Keep the selected point in sync with the active silt month.
  useEffect(() => {
    if (!inspectedPoint || !siltData) return;
    const monthRecord = siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth];
    if (!monthRecord) return;
    const bbox = siltData.bbox.local;
    const { x: localX, z: localZ } = inspectedPoint;
    let classVal = 0;
    let thickVal = 0;
    if (localX >= bbox.minX && localX <= bbox.maxX && localZ >= bbox.minZ && localZ <= bbox.maxZ) {
      const u = inspectedPoint.siltTextureU ?? (localX - bbox.minX) / bbox.width;
      const v = inspectedPoint.siltTextureV ?? (localZ - bbox.minZ) / bbox.depth;
      const raster = monthRecord.classificationPixelGrid;
      if (raster) {
        const col = Math.min(raster.width - 1, Math.max(0, Math.floor(u * raster.width)));
        const row = Math.min(raster.height - 1, Math.max(0, Math.floor(v * raster.height)));
        classVal = Number(raster.values[row * raster.width + col]) || 0;
      } else {
        const col = Math.min(monthRecord.gridDimensions.width - 1, Math.max(0, Math.floor(u * monthRecord.gridDimensions.width)));
        const row = Math.min(monthRecord.gridDimensions.height - 1, Math.max(0, Math.floor(v * monthRecord.gridDimensions.height)));
        classVal = monthRecord.classGrid[row]?.[col] ?? 0;
      }
      const scoreCol = Math.min(monthRecord.gridDimensions.width - 1, Math.max(0, Math.floor(((localX - bbox.minX) / bbox.width) * monthRecord.gridDimensions.width)));
      const scoreRow = Math.min(monthRecord.gridDimensions.height - 1, Math.max(0, Math.floor(((localZ - bbox.minZ) / bbox.depth) * monthRecord.gridDimensions.height)));
      thickVal = monthRecord.thicknessGrid[scoreRow]?.[scoreCol] ?? 0;
    }
    const classMap: Record<number, { name: 'Low' | 'Moderate' | 'High' | 'Very High'; color: string }> = {
      1: { name: 'Low', color: '#22c55e' },
      2: { name: 'Moderate', color: '#eab308' },
      3: { name: 'High', color: '#f97316' },
      4: { name: 'Very High', color: '#ef4444' }
    };
    const classInfo = classMap[classVal];
    const thicknessM = classInfo ? Math.round(thickVal * 100) / 100 : undefined;
    const volumeScore = classInfo ? Math.round(thickVal * 100 * 100) / 100 : undefined;
    const pixelAreaM2 = (bbox.width / monthRecord.gridDimensions.width) * (bbox.depth / monthRecord.gridDimensions.height);
    setInspectedPoint(prev => prev ? ({
      ...prev,
      siltClass: classInfo?.name,
      siltClassColor: classInfo?.color,
      siltVolumeScore: volumeScore,
      siltVolumeM3: thicknessM === undefined ? undefined : Math.round(thicknessM * pixelAreaM2 * 100) / 100,
      siltThicknessM: thicknessM,
      siltMonthName: monthRecord.name,
      sedimentThickness: siltVisible ? thicknessM ?? null : null,
      // Only the silt layer speaks for the point's provenance; otherwise keep the bed's own source
      ...(siltVisible ? {
        provenance: siltData.provenance ?? 'OBSERVED',
        qualityNote: classInfo
          ? `${siltData.provider ? `${siltData.provider} ` : 'Observed '}silt classification: ${classInfo.name}${siltData.provenance === 'MODELLED' ? ' (thickness is a relative index, 1 m assumed layer)' : ''}`
          : `No silt classification at this point for ${monthRecord.name}`
      } : {})
    }) : null);
  }, [siltMonth, siltData, siltVisible, inspectedPoint?.x, inspectedPoint?.z, inspectedPoint?.siltTextureU, inspectedPoint?.siltTextureV]);

  const siltMonthRecord = siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth];
  const siltAvgM3 = siltData.timeline.length
    ? siltData.timeline.reduce((sum, m) => sum + m.volumeM3, 0) / siltData.timeline.length
    : 0;

  return (
    <div
      className={`app-shell site-${siteId}${siteId === 'pimpalgaon' && etOpen ? ' et-gis-open' : ''}`}
      data-site={siteId}
      style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
    >
      {siteLoading && (
        <PimpalgaonSceneLoader
          phase={loadPhase}
          sceneReady={sceneReady}
          onDone={() => setSiteLoading(false)}
          onPlaying={() => { loaderPlayingRef.current = true; }}
        />
      )}
      {isDepthBathymetryOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 2000,
            background: '#0b1620',
            animation: 'depthBathymetryEnter 220ms cubic-bezier(0.2, 0.75, 0.25, 1) both'
          }}
        >
          <style>{'@keyframes depthBathymetryEnter { from { opacity: 0; transform: translateY(8px) scale(0.995); } to { opacity: 1; transform: translateY(0) scale(1); } }'}</style>
          <iframe
            title={SITE_BATHYMETRY[siteId].title}
            src={SITE_BATHYMETRY[siteId].src}
            style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
          />
        </div>
      )}
      {/* Main Workspace: 3D Viewport + Engineering Sidebars */}
      <div className="workspace-shell" style={{ flex: 1, position: 'relative', display: 'flex', overflow: 'hidden' }}>
        {/* Three.js Interactive 3D Canvas */}
        <div className="scene-shell" style={{ flex: 1, height: '100%', position: 'relative', minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
          {/* On first load, skip the placeholder site's scene: building it would freeze the video */}
          {!(siteLoading && bootPimpalgaon && siteId === 'chapoli') && (
          <ReservoirCanvas
            key={siteId}
            data={data}
            waterLevel={waterLevel}
            verticalExaggeration={verticalExaggeration}
            terrainVisible={terrainVisible}
            waterVisible={waterVisible}
            waterOpacity={siltVisible && siteId !== 'chapoli' ? Math.min(waterOpacity, 0.35) : waterOpacity}
            bedVisible={bedVisible}
            damVisible={!!data.dam_geometry && damVisible}
            damScaleVisible={siteId === 'pimpalgaon' && damScaleVisible}
            treesVisible={siteId !== 'varthur' && treesVisible}
            sedimentVisible={sedimentVisible}
            sedimentOpacity={sedimentOpacity}
            contoursVisible={contoursVisible}
            wireframe={wireframe}
            hillshade={hillshade}
            sampleMode={sampleMode}
            dtmMode={dtmMode}
            sectionCutX={sectionCutX}
            transectPoints={transectPoints}
            onPointInspected={setInspectedPoint}
            activeTool={activeTool}
            onTransectDrawn={handleTransectDrawn}
            siltData={siltData}
            siltVisible={siltVisible}
            siltMonth={siltMonth}
            siltVisualMode={siltVisualMode}
            siltOpacity={siltOpacity}
            siltThicknessMultiplier={siltThicknessMultiplier}
            waterDepthData={waterDepthData}
            permanentWaterVisible={permanentWaterVisible}
            permanentWaterOpacity={siltVisible ? 0.3 : 0.88} // mostly clear over silt so its colours read from above
            permanentWaterLevel={waterLevel} // live simulated water level, rises and falls with the slider
            permanentWaterAreaHa={siteId === 'pimpalgaon' ? liveGlance.areaHa : null}
            permanentWaterDepthScale={siteId === 'pimpalgaon' ? 1 : permanentWaterDepthScale}
            basinDepthVisualScale={1}
            basinExaggeration={siteId === 'pimpalgaon' ? pimpalgaonBasinExaggeration : null}
            viewPresetTrigger={viewPresetTrigger}
            navigationRightOffset={activeRightTab ? 450 : 70}
            onWeatherLoaded={setLiveWeather}
            catchmentTrees={siteId === 'chapoli'}
            vegetationData={siteId === 'pimpalgaon' ? pimpalgaon?.vegetation ?? null : null}
            treeScale={siteId === 'pimpalgaon' ? 3 : 1}
            osmData={siteId === 'pimpalgaon' ? pimpalgaon?.osm ?? null : null}
            chainageData={chainagePayload}
            followChainageM={chainagePayload ? chainageM : null}
            followChainageLabel={chainageNearby?.id === 'dam' ? null : chainageNearby?.name ?? null}
            liveDrawMcm={siteId === 'pimpalgaon' ? wrdLive?.liveStorage_MCM ?? null : null}
            liveDrawToFillMcm={
              siteId === 'pimpalgaon' &&
              wrdLive?.liveStorage_MCM != null &&
              wrdLive?.designedLive_MCM != null
                ? Math.max(0, wrdLive.designedLive_MCM - wrdLive.liveStorage_MCM)
                : null
            }
            liveFillPercent={siteId === 'pimpalgaon' ? wrdLive?.livePercent ?? null : null}
            liveDepthM={
              siteId === 'pimpalgaon'
                ? apiDepthIsAccurate(satDepth, wrdLive?.maxDepth_m ?? 0, wrdTodayIso())
                  ? satDepth?.maxDepthM ?? null
                  : wrdLive?.maxDepth_m ?? null
                : null
            }
            liveDepthSource={
              siteId === 'pimpalgaon'
                ? apiDepthIsAccurate(satDepth, wrdLive?.maxDepth_m ?? 0, wrdTodayIso())
                  ? `API ${satDepth?.imageDate ?? ''}`
                  : wrdLive
                    ? isTodaysBulletin(wrdLive.lastObservation) ? 'WRD today' : `WRD ${wrdLive.lastObservation.slice(0, 10)}`
                    : ''
                : ''
            }
            liveObservedAt={siteId === 'pimpalgaon' ? wrdLive?.lastObservation ?? '' : ''}
            liveMddlM={siteId === 'pimpalgaon' ? wrdLive?.deadLevel_m ?? data.baseline_specs.mddl_m : null}
            liveFrlM={siteId === 'pimpalgaon' ? wrdLive?.fullLevel_m ?? data.baseline_specs.frl_m : null}
            osmVisible={osmVisible}
            tributariesVisible={tributariesVisible}
            kmlTributaries={siteId === 'pimpalgaon' ? pimpalgaon?.tributaries ?? null : null}
            kmlTributariesVisible={kmlTributariesVisible}
            streamFlows={siteId === 'pimpalgaon' && kmlTributariesVisible ? streamDay?.lines ?? null : null}
            streamFocus={siteId === 'pimpalgaon' ? streamFocus : null}
            onStreamPick={(id) => {
              setStreamFocus({ id, at: Date.now() });
              setStreamFlowOpen(true);
            }}
            kmlLiveWater={siteId === 'pimpalgaon' ? pimpalgaon?.liveWater ?? null : null}
            kmlLiveWaterVisible={kmlLiveWaterVisible}
            outletsVisible={outletsVisible}
            outletDischarge={outletDischarge}
            spillwayDischarge={spillwayDischarge}
            onSpillwayOpeningChange={(id, pct) =>
              setSpillwayOpening((prev) => ({ ...prev, [id]: Math.min(100, Math.max(0, pct)) }))
            }
            onDamFocus={
              siteId === 'pimpalgaon'
                ? () => {
                    // The gate panel takes the right-hand side in the dam view; close the drawer.
                    setOutletsVisible(true);
                    setActiveRightTab(null);
                  }
                : undefined
            }
            hudLayout={siteId === 'pimpalgaon' ? 'pimpalgaon' : 'default'}
            etPayload={siteId === 'pimpalgaon' && etOpen ? etPayload : null}
            etVisible={siteId === 'pimpalgaon' && etOpen}
            bankErosionPayload={siteId === 'pimpalgaon' ? bankErosionPayload : null}
            bankErosionVisible={siteId === 'pimpalgaon' && bankErosionOpen}
            etPolygonsVisible={etCellsOn}
            etPointsVisible={etPointsOn}
            etVariable={etVariable}
            etSelectedId={etSelectedId}
            etFocusAt={etFocusAt}
            etFocusZoom={etFocusZoom}
            etFullValues={etFullValues}
            onEtCellPick={(cell, x, y) => {
              setEtSelectedId(cell.id);
              setEtZoomedIn(false);
              setEtFullValues(false);
              setEtTip({ x, y, cell });
            }}
            introHold={siteId === 'pimpalgaon' && siteLoading}
            paused={isRiverOpen || isDamSimOpen || (twinGlassOpen && siteId === 'pimpalgaon')}
            onSceneReady={() => {
              if (siteId === 'pimpalgaon') setSceneReady(true);
            }}
          />
          )}

          <div className={siteId === 'pimpalgaon' ? 'pj-brand' : undefined}>
            <img
              className="app-logo"
              src={siteId === 'pimpalgaon' ? pimpalgaonLogo : chapoliLogo}
              alt={
                siteId === 'pimpalgaon'
                  ? 'Pimpalgaon Joga Dam'
                  : 'Chapoli 3D Sediment Measurement Digital Twin'
              }
              style={
                siteId === 'pimpalgaon'
                  ? undefined
                  : {
                      position: 'absolute',
                      top: 8,
                      left: 18,
                      width: 128,
                      height: 64,
                      objectFit: 'contain',
                      zIndex: 48,
                      pointerEvents: 'none',
                      filter: 'drop-shadow(0 2px 8px rgba(0, 0, 0, 0.65))'
                    }
              }
            />
            {siteId === 'pimpalgaon' ? (
              <div
                className="pj-q-now hud-glass"
                title={
                  wrdLive?.lastObservation
                    ? `${isTodaysBulletin(wrdLive.lastObservation) ? 'Today’s bulletin' : 'Last bulletin, not today’s:'} ${wrdLive.lastObservation}`
                    : 'Waiting for the reservoir bulletin'
                }
              >
                <KpiCarousel>
                {(() => {
                  const fullPct =
                    wrdLive?.livePercent != null && Number.isFinite(wrdLive.livePercent)
                      ? wrdLive.livePercent
                      : wrdLive?.liveStorage_MCM != null &&
                          wrdLive?.designedLive_MCM != null &&
                          wrdLive.designedLive_MCM > 0
                        ? (100 * wrdLive.liveStorage_MCM) / wrdLive.designedLive_MCM
                        : null;
                  const emptyPct = fullPct != null ? Math.max(0, 100 - fullPct) : null;
                  return (
                    <div
                      className="pj-q-row pj-q-row-fill"
                      title={
                        wrdLive?.lastObservation
                          ? `Full and empty usable space ${wrdLive.lastObservation}`
                          : 'Full and empty share of usable space'
                      }
                    >
                      <span className="pj-q-pair">
                        <span className="pj-q-pair-item">
                          <span className="pj-q-now-lab">Full</span>
                          <span className="pj-q-val">
                            <b>{fullPct != null ? fullPct.toFixed(1) : '—'}</b>
                            <span className="pj-q-now-unit">%</span>
                          </span>
                        </span>
                        <span className="pj-q-pair-item">
                          <span className="pj-q-now-lab">Empty</span>
                          <span className="pj-q-val">
                            <b>{emptyPct != null ? emptyPct.toFixed(1) : '—'}</b>
                            <span className="pj-q-now-unit">%</span>
                          </span>
                        </span>
                      </span>
                    </div>
                  );
                })()}
                <div
                  className="pj-q-row"
                  title={
                    wrdLive?.liveStorage_MCM != null && Number.isFinite(wrdLive.liveStorage_MCM)
                      ? `Total water on ${wrdLive.lastObservation.slice(0, 10)} (Usable ${wrdLive.liveStorage_MCM.toFixed(2)} Mcum)`
                      : 'Total water in the dam'
                  }
                >
                  <span className="pj-q-now-lab">
                    Storage · WRD {wrdLive && !isTodaysBulletin(wrdLive.lastObservation) ? wrdLive.lastObservation.slice(0, 5) : 'daily'}
                    {wrdLive?.liveStorage_MCM != null && Number.isFinite(wrdLive.liveStorage_MCM)
                      ? ` · Usable ${wrdLive.liveStorage_MCM.toFixed(2)}`
                      : ''}
                  </span>
                  <span className="pj-q-val">
                    <b>
                      {wrdLive?.reportedStorage_MCM != null && Number.isFinite(wrdLive.reportedStorage_MCM)
                        ? wrdLive.reportedStorage_MCM.toFixed(2)
                        : '—'}
                    </b>
                    <span className="pj-q-now-unit">Mcum</span>
                  </span>
                </div>
                {(() => {
                  const bedNow = data.baseline_specs.deepestBedLevel_m;
                  const wrdDepth =
                    wrdLive?.maxDepth_m ??
                    (wrdLive && bedNow != null ? Math.max(0, wrdLive.reportedLevel_m - bedNow) : undefined);
                  const apiOk = apiDepthIsAccurate(satDepth, wrdDepth ?? 0, wrdTodayIso());
                  const liveDepthM = apiOk && satDepth ? satDepth.maxDepthM : wrdDepth;
                  const bed = data.baseline_specs.deepestBedLevel_m;
                  const fullEl = wrdLive?.fullLevel_m ?? data.baseline_specs.frl_m;
                  const fullDepthM =
                    bed != null && fullEl != null ? Math.max(0, fullEl - bed) : null;
                  const source = apiOk
                    ? `JalNetra depth ${satDepth?.imageDate}`
                    : wrdLive?.lastObservation
                      ? `WRD fill ${wrdLive.lastObservation}`
                      : 'Waiting for the WRD bulletin';
                  return (
                    <div
                      className="pj-q-row"
                      title={`${source}${fullDepthM != null ? ` · full depth ${fullDepthM.toFixed(2)} m` : ''}`}
                    >
                      <span className="pj-q-now-lab">Reservoir depth · WRD</span>
                      <span className="pj-q-val">
                        <b>{liveDepthM != null && Number.isFinite(liveDepthM) ? liveDepthM.toFixed(2) : '—'}</b>
                        {fullDepthM != null ? (
                          <span className="pj-q-full">/ {fullDepthM.toFixed(2)}</span>
                        ) : null}
                        <span className="pj-q-now-unit">m</span>
                      </span>
                    </div>
                  );
                })()}
                <div className="pj-q-row" title="How much usable water the dam can hold">
                  <span className="pj-q-now-lab">Capacity</span>
                  <span className="pj-q-val">
                    <b>
                      {wrdLive?.designedLive_MCM != null && Number.isFinite(wrdLive.designedLive_MCM)
                        ? wrdLive.designedLive_MCM.toFixed(2)
                        : '—'}
                    </b>
                    <span className="pj-q-now-unit">Mcum</span>
                  </span>
                </div>
                <div
                  className="pj-q-row pj-q-row-q"
                  title={`NadiTwin Open-Meteo GloFAS model. ${chainagePayload ? `At ${formatChainage(chainageM)}: ${liveChainageQ.toFixed(3)} m³/s · ` : ''}${nadiReach?.fetchedAt ? `updated ${new Date(nadiReach.fetchedAt).toLocaleString('en-IN')}` : 'waiting for live feed'}${nadiReach?.source.includes('stale') ? ' · cached feed' : ''}`}
                >
                  <span className="pj-q-now-lab">River flow · GloFAS model</span>
                  <span className="pj-q-flow">
                    <Droplets size={12} strokeWidth={2.4} />
                    <b>{nadiReach?.ok && riverQUp != null
                      ? `${riverQUp.toFixed(2)} → ${(riverQOutlet ?? liveChainageQ).toFixed(2)}`
                      : '—'}</b>
                    <span className="pj-q-now-unit">m³/s</span>
                  </span>
                </div>
                <div
                  className="pj-q-row"
                  title={
                    wet0AtChainage != null
                      ? `WET0 at ${formatChainage(chainageM)} from JalNetra (mm/day), calculated for ${etDataDay}${etPayload?.as_of_utc ? `, fetched ${new Date(etPayload.as_of_utc).toLocaleString('en-IN')}` : ''}${etOld ? '. Old: the service could not be refreshed' : ''}`
                      : 'WET0 loads with the live ET feed'
                  }
                >
                  <span className="pj-q-now-lab">
                    WET0 {formatChainage(chainageM)}{etDataDay ? ` · ${shortDay(etDataDay)}` : ''}{etOld ? ' · old' : ''}
                  </span>
                  <span className="pj-q-val">
                    <b>{wet0AtChainage != null && Number.isFinite(wet0AtChainage) ? wet0AtChainage.toFixed(2) : '—'}</b>
                    <span className="pj-q-now-unit">mm/d</span>
                  </span>
                </div>
                <div
                  className="pj-q-row"
                  title={
                    soilLoss
                      ? `Satellite silt index change ${soilLoss.fromFull} → ${soilLoss.toFull}. A relative estimate from stored data, not a surveyed sediment volume`
                      : 'Needs first and latest silt entries'
                  }
                >
                  <span className="pj-q-now-lab">
                    Silt index change (satellite{soilLoss ? `, to ${soilLoss.through ? shortDay(soilLoss.through) : soilLoss.to}` : ''})
                  </span>
                  <span className="pj-q-val">
                    <b>
                      {soilLoss
                        ? `${soilLoss.m3 >= 0 ? '+' : '−'}${formatSiltK(Math.abs(soilLoss.m3))}`
                        : '—'}
                    </b>
                    <span className="pj-q-now-unit">m³</span>
                  </span>
                </div>
                </KpiCarousel>
              </div>
            ) : null}
          </div>

          {siteId === 'pimpalgaon' ? (
            <TwinCenterLogo>
              {chainagePayload ? (
                <ChainageNavigator
                  payload={chainagePayload}
                  value={chainageM}
                  onChange={setChainageM}
                  landmarks={chainageLandmarks}
                  nearbyName={chainageNearby?.name}
                  caption="Pimpalgaon Joge Dam"
                  part="top"
                />
              ) : null}
            </TwinCenterLogo>
          ) : null}

          {siteId === 'pimpalgaon' && chainagePayload ? (
            <ChainageNavigator
              payload={chainagePayload}
              value={chainageM}
              onChange={setChainageM}
              landmarks={chainageLandmarks}
              nearbyName={chainageNearby?.name}
              part="rail"
            />
          ) : null}

          {siteId === 'pimpalgaon' && bankErosionOpen ? (
            <BankErosionPanel
              payload={bankErosionPayload}
              loading={bankErosionLoading}
              error={bankErosionError}
              onRefresh={() => void runBankErosion(true)}
              onClose={() => setBankErosionOpen(false)}
            />
          ) : null}

          {siteId === 'pimpalgaon' && etOpen && !etPayload ? (
            <div className="at-gis">
              <aside className="at-gis-side at-gis-left">
                <div className="at-gis-brand">
                  <strong>AQUATERRA GIS</strong>
                  <span>Untitled polygon_1</span>
                </div>
                <div className="at-gis-status">
                  {etLoading ? 'Fetching live Open-Meteo ET…' : etError || 'No ET data'}
                </div>
              </aside>
            </div>
          ) : null}
          {siteId === 'pimpalgaon' && etOpen && etPayload ? (
            <AquaTerraGis
              payload={etPayload}
              cells={etCells}
              variable={etVariable}
              cellsOn={etCellsOn}
              pointsOn={etPointsOn}
              selectedId={etSelectedId}
              tooltip={etTip}
              loading={etLoading}
              error={etError}
              onVariable={setEtVariable}
              onCellsOn={setEtCellsOn}
              onPointsOn={setEtPointsOn}
              onSelect={(id) => {
                setEtSelectedId(id);
                setEtZoomedIn(false);
                setEtFullValues(false);
                const cell = etCells.find((c) => c.id === id);
                if (cell) setEtTip({ x: 320, y: 120, cell });
              }}
              onFlyTo={(id) => {
                setEtSelectedId(id);
                setEtFullValues(false);
                setEtFocusZoom('in');
                setEtZoomedIn(true);
                setEtFocusAt(Date.now());
                const cell = etCells.find((c) => c.id === id);
                if (cell) setEtTip({ x: 320, y: 120, cell });
              }}
              zoomedIn={etZoomedIn}
              onToggleZoom={() => {
                if (!etSelectedId) return;
                const next = etZoomedIn ? 'out' : 'in';
                setEtFocusZoom(next);
                setEtFocusAt(Date.now());
                setEtZoomedIn(!etZoomedIn);
              }}
              fullValues={etFullValues}
              onShowAllValues={() => setEtFullValues(true)}
              onOpenExcel={() => setEtExcelOpen(true)}
            />
          ) : null}
          {siteId === 'pimpalgaon' && etExcelOpen && etPayload ? (
            <EtExcelStage
              payload={etPayload}
              selectedId={etSelectedId}
              onSelect={(id) => {
                setEtSelectedId(id);
                const cell = id ? etCells.find((c) => c.id === id) : null;
                setEtTip(cell ? { x: 320, y: 120, cell } : null);
              }}
              onClose={() => setEtExcelOpen(false)}
            />
          ) : null}

          <PimpalgaonTwinGlassBox
            open={twinGlassOpen && siteId === 'pimpalgaon'}
            onClose={() => setTwinGlassOpen(false)}
            loading={siteId !== 'pimpalgaon' || siteLoading}
            waterLevel={waterLevel}
            liveTelemetry={liveTelemetry ?? undefined}
            storageMCM={waterStorage.volumeMCM}
            data={siteId === 'pimpalgaon' ? data : pimpalgaon?.data ?? null}
            chainage={pimpalgaon?.chainage ?? null}
            outlets={pimpalgaon?.osm?.outlets}
            totalQ={totalDischargeM3s}
            outletQ={outletDischarge}
            chainageM={chainageM}
            onChainageChange={setChainageM}
            onShowStreamFlow={(day, streamId) => {
              setStreamFocus({ id: streamId, at: Date.now() });
              setStreamFlowDate(day >= dayIST(Date.now()) ? null : day);
              setStreamFlowOpen(true);
              setKmlTributariesVisible(true);
              setTwinGlassOpen(false);
            }}
          />

          {siteId === 'pimpalgaon' && pimpalgaon && kmlTributariesVisible ? (
            <StreamFlowBar
              open={streamFlowOpen}
              onOpen={() => setStreamFlowOpen(true)}
              hidden={twinGlassOpen || etOpen}
              date={streamFlowDate}
              onDate={setStreamFlowDate}
              selectedId={streamFocus?.id ?? null}
              onClearSelected={() => setStreamFocus({ id: null, at: Date.now() })}
              onDay={setStreamDay}
              onClose={() => {
                setStreamFlowOpen(false);
                setStreamFocus(null);
              }}
            />
          ) : null}

          <div
            className="site-selector"
            style={{
              position: 'absolute',
              top: 76,
              left: 18,
              zIndex: 48,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              pointerEvents: 'auto'
            }}
          >
            <label style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#bae6fd' }}>
              Site
            </label>
            <select
              value={siteId}
              disabled={siteLoading}
              onChange={(event) => { void selectSite(event.target.value as SiteId); }}
              aria-label="Choose a lake"
              style={{
                background: 'rgba(8, 14, 28, 0.92)',
                color: '#f8fafc',
                border: '1px solid rgba(56, 189, 248, 0.45)',
                borderRadius: 8,
                padding: '8px 12px',
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
                minWidth: 220
              }}
            >
              <option value="pimpalgaon">Pimpalgaon Joga Dam</option>
              <option value="chapoli">Chapoli M.I. Tank</option>
              <option value="varthur">Varthur Lake</option>
            </select>
            <span style={{ fontSize: 11, color: '#e2e8f0', textShadow: '0 1px 4px rgba(0,0,0,0.8)' }}>
              {siteLoading
                ? 'Loading Pimpalgaon Joga terrain, trees and OSM…'
                : `${data.tank.area_ha.toFixed(1)} ha • ${data.dem.minElevation.toFixed(0)}–${data.dem.maxElevation.toFixed(0)} m`}
            </span>
          </div>

          {/* Bottom dock: water on/off toggle above the silt timeline HUD */}
          <div
            className="bottom-control-dock"
            style={{
              position: 'absolute',
              bottom: 24,
              left: '50%',
              transform: 'translateX(-50%)',
              width: 'min(96%, 960px)',
              zIndex: 40,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              pointerEvents: 'none'
            }}
          >
            <div style={{ pointerEvents: 'auto' }}>
              <WaterToggleControl
                waterDepthData={waterDepthData}
                visible={waterDepthData ? permanentWaterVisible : waterVisible}
                onToggle={
                  waterDepthData
                    ? (on) => {
                        setPermanentWaterVisible(on);
                        if (on && siteId === 'pimpalgaon') setKmlLiveWaterVisible(false);
                      }
                    : setWaterVisible
                }
                siltVisible={siltVisible}
                onToggleSilt={setSiltVisible}
                sectionOn={sectionCutX !== null}
                onToggleSection={handleToggleSection}
                strip={siteId === 'pimpalgaon'}
                surfaceLevel={waterLevel}
                liveStats={(() => {
                  if (siteId !== 'pimpalgaon' || !wrdLive) return undefined;
                  // Today's official storage while the view is at today's level, else the what-if level
                  const today = Math.abs(waterLevel - wrdLive.reportedLevel_m) < 0.01;
                  return {
                    ...(today ? liveGlance : waterStorage),
                    todayDate: today ? wrdLive.lastObservation.slice(0, 10) : null
                  };
                })()}
                depthScale={siteId === 'pimpalgaon' ? pimpalgaonBasinExaggeration : permanentWaterDepthScale}
                onDepthScale={
                  siteId === 'chapoli'
                    ? setPermanentWaterDepthScale
                    : siteId === 'pimpalgaon'
                      ? setPimpalgaonBasinExaggeration
                      : undefined
                }
                depthScalePresets={siteId === 'pimpalgaon' ? [1, 5, 15, 30, 50, 80] : [1, 2, 3, 5]}
                depthScaleLabel={siteId === 'pimpalgaon' ? 'Bed ↓' : 'Depth'}
                areaHa={siteId === 'pimpalgaon' ? liveGlance.areaHa : data.tank.area_ha}
                kmlTributariesOn={siteId === 'pimpalgaon' ? kmlTributariesVisible : undefined}
                onToggleKmlTributaries={siteId === 'pimpalgaon' ? setKmlTributariesVisible : undefined}
                kmlLiveWaterOn={siteId === 'pimpalgaon' ? kmlLiveWaterVisible : undefined}
                onToggleKmlLiveWater={
                  siteId === 'pimpalgaon'
                    ? (on) => {
                        setKmlLiveWaterVisible(on);
                        if (on) setPermanentWaterVisible(false);
                      }
                    : undefined
                }
                docked
              />
            </div>
            {/* Timeline only while silt is on; the Silt pill above switches it */}
            {siltVisible && (
              <div style={{ pointerEvents: 'auto', width: '100%' }}>
                <SiltTimelineControl
                  siltData={siltData}
                  activeMonth={siltMonth}
                  onSelectMonth={setSiltMonth}
                  visualMode={siltVisualMode}
                  onToggleVisualMode={setSiltVisualMode}
                  siltVisible={siltVisible}
                  onToggleSiltVisible={setSiltVisible}
                  docked
                />
              </div>
            )}
          </div>

          {/* Floating Left Panel: Reservoir Basin Overview & 3D Point Inspector (RIVER.EYE) */}
          {!(siteId === 'pimpalgaon' && etOpen) ? (
          <ReservoirOverviewAndInspectorPanel
              noBulletin={siteId === 'pimpalgaon' && !wrdLive}
            inspection={inspectedPoint}
            onClearInspection={() => setInspectedPoint(null)}
            specs={data.baseline_specs}
            waterLevel={waterLevel}
            submergedAreaHa={liveGlance.areaHa}
            submergedVolumeMCM={liveGlance.volumeMCM}
            liveTelemetry={liveTelemetry ?? undefined}
            onOpenDamProfile={() => setIsDamProfileOpen(true)}
            onOpenCrossSection={() => setIsCrossSectionOpen(true)}
            siltVisible={siltVisible}
            siltMonthName={siltData.months[siltMonth]?.name || 'September'}
            siltRecord={siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth]}
            siltVolumeLegend={siltData.volumeLegend}
            siltVisualMode={siltVisualMode}
            verticalExaggeration={verticalExaggeration}
            compact={siteId === 'pimpalgaon'}
          />
          ) : null}

          {/* Tool Active Instruction Banner */}
          {activeTool === 'transect' && (
            <div
              style={{
                position: 'absolute',
                top: 20,
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(14, 165, 233, 0.9)',
                color: '#ffffff',
                padding: '8px 16px',
                borderRadius: 20,
                fontSize: 12,
                fontWeight: 600,
                boxShadow: '0 4px 15px rgba(0,0,0,0.5)',
                zIndex: 60,
                pointerEvents: 'none'
              }}
            >
              Click 2 points on the reservoir to cut an interactive 3D cross-section
            </div>
          )}

          {/* Backdrop for closing mobile weather popover when clicking outside */}
          {isMobileWeatherOpen && (
            <div
              className="mobile-weather-backdrop"
              onClick={() => setIsMobileWeatherOpen(false)}
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                width: '100vw',
                height: '100vh',
                zIndex: 44,
                background: 'transparent'
              }}
            />
          )}

          {/* Floating top-right actions */}
          <div
            className={`scene-actions${activeRightTab ? ' drawer-open' : ''}`}
            style={{
              position: 'absolute',
              top: 20,
              right: (activeRightTab ? 450 : 70) + 54,
              transition: 'right 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
              zIndex: 45,
              pointerEvents: 'auto',
              display: 'flex',
              flexDirection: siteId === 'pimpalgaon' ? 'row' : 'column',
              alignItems: siteId === 'pimpalgaon' ? 'center' : 'flex-end',
              gap: 8
            }}
          >
            <div className="scene-actions-row">
            {/* Mobile-Only Weather Emoji Button (side of Bathymetry button) */}
            <button
              onClick={() => setIsMobileWeatherOpen(prev => !prev)}
              title={displayWeather ? `${siteId === 'pimpalgaon' ? 'NadiTwin · Open-Meteo' : 'Open-Meteo'}: ${displayWeather.temperatureC !== null ? `${displayWeather.temperatureC.toFixed(1)}°C` : '--'}, ${describeWeather(displayWeather.cloudCover, displayWeather.precipitationMm)}` : 'Live Weather'}
              className={`mobile-weather-btn ${isMobileWeatherOpen ? 'active' : ''}`}
              aria-label="Toggle live reservoir weather"
              style={{
                height: 38,
                width: 38,
                minWidth: 38,
                padding: 0,
                fontSize: 18,
                borderRadius: 8,
                border: isMobileWeatherOpen ? '1px solid #38bdf8' : '1px solid rgba(56, 189, 248, 0.4)',
                background: isMobileWeatherOpen ? 'rgba(14, 165, 233, 0.3)' : 'rgba(8, 14, 28, 0.88)',
                color: '#e0f2fe',
                display: 'none', // Handled by CSS: display: flex on mobile <= 600px, hidden on tablet/PC/laptop
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                backdropFilter: 'blur(12px)',
                boxShadow: isMobileWeatherOpen ? '0 0 14px rgba(56, 189, 248, 0.5)' : '0 4px 18px rgba(0, 0, 0, 0.45)',
                transition: 'all 0.15s ease'
              }}
            >
              <span style={{ transform: 'translateY(-0.5px)' }}>{getWeatherEmoji(displayWeather)}</span>
            </button>

            {siteId === 'pimpalgaon' ? (
              <TwinHudMarks
                markVisible={!twinGlassOpen}
                etActive={etOpen}
                onOpen={() => {
                  setTwinGlassOpen(true);
                  handleSelectViewPreset('perspective');
                }}
                onEtToggle={() => {
                  setEtOpen((v) => !v);
                  setEtTip(null);
                }}
                bankErosionActive={bankErosionOpen}
                bankErosionLoading={bankErosionLoading}
                onBankErosionToggle={toggleBankErosion}
              />
            ) : null}

            {siteId !== 'chapoli' && (
              <button
                onClick={() => {
                  setIsDepthChartOpen(true);
                  if (siteId === 'pimpalgaon' && pimpalgaon) {
                    void fetchWrdPimpalgaonRow({ refresh: true })
                      .then((row) => {
                        const tel = wrdRowToTelemetry(
                          row,
                          pimpalgaon.data.storage_curve,
                          pimpalgaon.data.live_telemetry,
                          pimpalgaon.data.baseline_specs.deepestBedLevel_m
                        );
                        setWrdLive(tel);
                        writeStoredWrdLive(tel);
                        setWaterLevel(tel.reportedLevel_m);
                      })
                      .catch(() => {});
                  }
                }}
                title="Depth chart from today's live reservoir bulletin"
                style={{
                  height: 38, padding: '0 13px', fontSize: 12, fontWeight: 600, borderRadius: 8,
                  border: '1px solid rgba(56, 189, 248, 0.4)', background: 'rgba(8, 14, 28, 0.88)', color: '#e0f2fe',
                  display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer', backdropFilter: 'blur(12px)',
                  boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)', whiteSpace: 'nowrap'
                }}
                className="depth-chart-action hover:brightness-110 active:scale-95"
              >
                <MapIcon size={15} />
                <span>Depth Chart</span>
              </button>
            )}
            <button
              onClick={() => setIsDepthBathymetryOpen(true)}
              title="Open the bathymetry viewer"
              style={{
                height: 38,
                padding: '0 13px',
                fontSize: 12,
                fontWeight: 600,
                borderRadius: 8,
                border: '1px solid rgba(56, 189, 248, 0.4)',
                background: 'rgba(8, 14, 28, 0.88)',
                color: '#e0f2fe',
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                cursor: 'pointer',
                backdropFilter: 'blur(12px)',
                boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)',
                whiteSpace: 'nowrap'
              }}
              className="depth-bathymetry-action hover:brightness-110 active:scale-95"
            >
              <Waves size={15} />
              <span>Bathymetry</span>
            </button>
            <button
              onClick={() => setIsExportModalOpen(true)}
              title="Export Digital Twin Report, GeoJSON, CSV & Bathymetry Data"
              style={{
                height: 38,
                padding: '0 16px',
                fontSize: 12,
                fontWeight: 600,
                borderRadius: 8,
                border: '1px solid rgba(56, 189, 248, 0.4)',
                background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                cursor: 'pointer',
                backdropFilter: 'blur(12px)',
                boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45), 0 0 12px rgba(56, 189, 248, 0.3)',
                transition: 'all 0.15s ease'
              }}
              className="export-action hover:brightness-110 active:scale-95"
            >
              <FileDown size={15} />
              <span>Export</span>
            </button>
            {siteId === 'pimpalgaon' && (
              <button
                onClick={() => setIsRiverOpen(true)}
                title="Open the Pushpawati River 3D view"
                style={{
                  height: 38, padding: '0 14px', fontSize: 12, fontWeight: 600, borderRadius: 8,
                  border: '1px solid rgba(56, 189, 248, 0.4)', background: 'rgba(8, 14, 28, 0.88)', color: '#e0f2fe',
                  display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer', whiteSpace: 'nowrap',
                  boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)'
                }}
                className="hover:brightness-110 active:scale-95"
              >
                <Spline size={15} />
                <span>Pushpawati River</span>
              </button>
            )}
            {siteId === 'pimpalgaon' && (
              <button
                onClick={() => setIsDamSimOpen(true)}
                title="Open the 3D dam and spillway simulator"
                style={{
                  height: 38, padding: '0 14px', fontSize: 12, fontWeight: 600, borderRadius: 8,
                  border: '1px solid rgba(56, 189, 248, 0.4)', background: 'rgba(8, 14, 28, 0.88)', color: '#e0f2fe',
                  display: 'flex', alignItems: 'center', gap: 7, cursor: 'pointer', whiteSpace: 'nowrap',
                  boxShadow: '0 4px 18px rgba(0, 0, 0, 0.45)'
                }}
                className="hover:brightness-110 active:scale-95"
              >
                <SlidersHorizontal size={15} />
                <span>Dam Simulations</span>
              </button>
            )}
            </div>

            {siltVisible && siltMonthRecord && (
              <div className="export-silt-vol" title="Selected month silt volume, and average of all months">
                <div className="export-silt-vol-month">
                  ({siltMonthRecord.name} - {Math.round(siltMonthRecord.totalSiltVolumeM3).toLocaleString()} m³)
                </div>
                <div className="export-silt-vol-avg">
                  Avg {Math.round(siltAvgM3).toLocaleString()} m³
                </div>
              </div>
            )}

            {/* Mobile Weather Popover Card (Mobile Phones Only) */}
            {isMobileWeatherOpen && displayWeather && (
              <div
                className="mobile-weather-popover"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 8px)',
                  right: 0,
                  width: 'min(310px, calc(100vw - 16px))',
                  background: 'rgba(8, 14, 28, 0.95)',
                  border: '1px solid rgba(56, 189, 248, 0.4)',
                  borderRadius: 12,
                  padding: '12px 14px',
                  boxShadow: '0 12px 36px rgba(0,0,0,0.7), 0 0 16px rgba(56, 189, 248, 0.2)',
                  backdropFilter: 'blur(16px)',
                  zIndex: 60,
                  color: '#f8fafc',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                {/* Header with Title and Close X */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 16 }}>{getWeatherEmoji(displayWeather)}</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#e0f2fe' }}>{data.baseline_specs.reservoirName} Weather</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: displayWeather.ok ? '#34d399' : '#fbbf24', marginLeft: 4 }}>
                      ● {displayWeather.ok ? (siteId === 'pimpalgaon' && nadiClimate?.ok ? 'NadiTwin live' : 'Open-Meteo live') : 'Offline'}
                    </span>
                  </div>
                  <button
                    onClick={() => setIsMobileWeatherOpen(false)}
                    style={{
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: 6,
                      color: '#94a3b8',
                      cursor: 'pointer',
                      padding: '2px 6px',
                      fontSize: 12,
                      lineHeight: 1
                    }}
                    aria-label="Close weather"
                  >
                    ✕
                  </button>
                </div>

                {/* Temperature & Condition Main Block */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Thermometer size={22} color="#fbbf24" />
                    <span style={{ fontSize: 26, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>
                      {displayWeather.temperatureC !== null ? `${displayWeather.temperatureC.toFixed(1)}°C` : '--°C'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, lineHeight: 1.25 }}>
                    <strong style={{ fontSize: 12, color: '#f1f5f9' }}>
                      {describeWeather(displayWeather.cloudCover, displayWeather.precipitationMm)}
                    </strong>
                    <span style={{ fontSize: 10, color: '#94a3b8' }}>
                      {displayWeather.ok
                        ? rainIntensityFor(displayWeather.precipitationMm) === 'none'
                          ? `${displayWeather.cloudCover}% cloud cover`
                          : `${displayWeather.precipitationMm.toFixed(1)} mm in last 15 min`
                        : 'Telemetry offline'}
                    </span>
                  </div>
                </div>

                {/* Next Hour Forecast */}
                {displayWeather.ok && displayWeather.nextHourForecast && (
                  <div
                    style={{
                      background: 'rgba(14, 165, 233, 0.1)',
                      border: '1px solid rgba(56, 189, 248, 0.2)',
                      borderRadius: 8,
                      padding: '6px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 10,
                      color: '#7dd3fc'
                    }}
                  >
                    {displayWeather.nextHourForecast.amountMm > 0 ? (
                      <Droplets size={14} style={{ flexShrink: 0 }} />
                    ) : displayWeather.nextHourForecast.isDay ? (
                      <CloudSun size={14} style={{ flexShrink: 0 }} />
                    ) : (
                      <CloudMoon size={14} style={{ flexShrink: 0 }} />
                    )}
                    <span>
                      Next hour: {displayWeather.nextHourForecast.amountMm > 0
                        ? `Rain · ${displayWeather.nextHourForecast.amountMm.toFixed(1)} mm (${displayWeather.nextHourForecast.probability}%)`
                        : `${describeForecastSky(displayWeather.nextHourForecast.cloudCover, displayWeather.nextHourForecast.isDay)} · no rain`}
                    </span>
                  </div>
                )}

                {/* Wind & Coordinates Sub-row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, color: '#94a3b8', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 6 }}>
                  {displayWeather.ok && (
                    <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <Wind size={13} color="#7dd3fc" />
                      <strong style={{ color: '#e2e8f0' }}>{displayWeather.windSpeedKmh.toFixed(0)} km/h</strong>
                      <span>from {compassLabel(displayWeather.windDirectionDeg)}</span>
                    </span>
                  )}
                  <span style={{ marginLeft: 'auto', color: '#64748b' }}>
                    {data.origin.lat.toFixed(4)}°N, {data.origin.lon.toFixed(4)}°E
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right-Side Vertical Action Toolbar Dock & Flyout Drawer (RIVER.EYE) */}
        <RightVerticalToolbar
          activeTab={activeRightTab}
          setActiveTab={setActiveRightTab}
          specs={data.baseline_specs}
          dem={data.dem}
          waterLevel={waterLevel}
          setWaterLevel={setWaterLevel}
          submergedAreaHa={liveGlance.areaHa}
          submergedVolumeMCM={liveGlance.volumeMCM}
          liveTelemetry={liveTelemetry ?? undefined}
          sampleMode={sampleMode}
          setSampleMode={setSampleMode}
          sedimentStats={sedimentStats}
          siltSeriesData={siltData}
          waterDepthData={waterDepthData}
          siltMonth={siltMonth}
          setSiltMonth={setSiltMonth}
          siltVisualMode={siltVisualMode}
          setSiltVisualMode={setSiltVisualMode}
          siltVisible={siltVisible}
          setSiltVisible={setSiltVisible}
          siltOpacity={siltOpacity}
          setSiltOpacity={setSiltOpacity}
          siltThicknessMultiplier={siltThicknessMultiplier}
          setSiltThicknessMultiplier={setSiltThicknessMultiplier}
          terrainVisible={terrainVisible}
          setTerrainVisible={setTerrainVisible}
          waterVisible={waterVisible}
          setWaterVisible={setWaterVisible}
          waterOpacity={waterOpacity}
          setWaterOpacity={setWaterOpacity}
          bedVisible={bedVisible}
          setBedVisible={setBedVisible}
          damVisible={damVisible}
          setDamVisible={data.dam_geometry ? setDamVisible : undefined}
          damScaleVisible={damScaleVisible}
          setDamScaleVisible={siteId === 'pimpalgaon' ? setDamScaleVisible : undefined}
          setTreesVisible={siteId !== 'varthur' ? setTreesVisible : undefined}
          osmVisible={osmVisible}
          setOsmVisible={siteId === 'pimpalgaon' ? setOsmVisible : undefined}
          hydroControls={hydroControls}
          kmlTributariesOn={siteId === 'pimpalgaon' ? kmlTributariesVisible : undefined}
          setKmlTributariesOn={siteId === 'pimpalgaon' ? setKmlTributariesVisible : undefined}
          showF30={siteId === 'chapoli'}
          siltAvailable
          sedimentVisible={sedimentVisible}
          setSedimentVisible={setSedimentVisible}
          sedimentOpacity={sedimentOpacity}
          setSedimentOpacity={setSedimentOpacity}
          contoursVisible={contoursVisible}
          setContoursVisible={setContoursVisible}
          wireframe={wireframe}
          setWireframe={setWireframe}
          hillshade={hillshade}
          setHillshade={setHillshade}
          verticalExaggeration={verticalExaggeration}
          setVerticalExaggeration={setVerticalExaggeration}
          lockVerticalExaggeration={false}
          basinExaggeration={siteId === 'pimpalgaon' ? pimpalgaonBasinExaggeration : null}
          setBasinExaggeration={siteId === 'pimpalgaon' ? setPimpalgaonBasinExaggeration : undefined}
          sectionCutX={sectionCutX}
          setSectionCutX={setSectionCutX}
          dtmMode={dtmMode}
          setDtmMode={setDtmMode}
          onSelectViewPreset={handleSelectViewPreset}
          onOpenDamProfile={() => setIsDamProfileOpen(true)}
          onOpenCrossSection={() => setIsCrossSectionOpen(true)}
          onOpenVolumeStats={() => setIsVolumeModalOpen(true)}
          onOpenExport={() => setIsExportModalOpen(true)}
          onOpenImport={() => setIsImportModalOpen(true)}
          treesVisible={treesVisible}
        />
      </div>

      <DepthChartModal
        isOpen={isDepthChartOpen}
        onClose={() => setIsDepthChartOpen(false)}
        data={data}
        waterLevel={waterLevel}
        liveTelemetry={liveTelemetry ?? undefined}
      />

      {/* Dam Elevation Profile & Caliper Modal */}
      <DamElevationProfileModal
        isOpen={isDamProfileOpen}
        onClose={() => setIsDamProfileOpen(false)}
        damGeom={data.dam_geometry}
        waterLevel={waterLevel}
      />

      {/* Cross-Section Modal */}
      <CrossSectionModal
        isOpen={isCrossSectionOpen}
        onClose={() => setIsCrossSectionOpen(false)}
        engine={engine}
        waterLevel={waterLevel}
        sampleMode={sampleMode}
        transectPoints={transectPoints}
        onSelectPreset={handleSelectPreset}
        activePresetName={activePresetName}
        verticalExaggeration={verticalExaggeration}
      />

      {/* Sediment Volume Modal */}
      <SedimentVolumeModal
        isOpen={isVolumeModalOpen}
        onClose={() => setIsVolumeModalOpen(false)}
        siltData={siltData}
        siltMonth={siltMonth}
        onSelectMonth={setSiltMonth}
      />

      {/* Survey Import Modal */}
      <SurveyImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImportSurvey={handleImportSurvey}
        surveys={surveys}
        activeSurveyId={activeSurveyId}
        onSelectSurvey={setActiveSurveyId}
      />

      {isRiverOpen && <PushpawatiRiverView onClose={closeRiver} />}
      {isDamSimOpen && (
        // The back button has its own bar, so it never covers the simulator's controls
        <div role="dialog" aria-label="Dam Simulations" style={{ position: 'fixed', inset: 0, zIndex: 2000, background: '#0b1620', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 14px', color: '#e2e8f0', fontSize: 13, fontWeight: 600 }}>
            <span>Dam Simulations</span>
            <button
              onClick={() => setIsDamSimOpen(false)}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(125, 211, 252, 0.35)', background: '#075985', color: '#e2e8f0', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
            >
              ← Back to Digital Twin
            </button>
          </div>
          <iframe title="Dam Simulations" src="/pimpalgaon-dam-simulator.html" style={{ flex: 1, width: '100%', border: 0, display: 'block' }} />
        </div>
      )}
      {/* Export Report Modal */}
      <ExportReportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        data={data}
        sedimentStats={sedimentStats}
        waterLevel={waterLevel}
        sampleMode={sampleMode}
        siltData={siltData}
        siltMonth={siltMonth}
      />
    </div>
  );
};

export default App;
