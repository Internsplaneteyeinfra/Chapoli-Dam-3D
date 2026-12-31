import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { KmlRadar } from './KmlRadar';
import * as THREE from 'three';
import { Thermometer, Wind, ArrowUp, Droplets, CloudSun, CloudMoon } from 'lucide-react';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ChapoliData, InspectionResult, DataProvenance, DtmSurfaceMode } from '../../types/reservoir';
import { GeoTransform, damCorridorHalfWidthM, elevationToSceneY, sceneYToElevation, setBasinFieldFromCells, setDownstreamClearField, verticalDatumOf } from '../../utils/coordinates';
import { SedimentAnalysisEngine } from '../../utils/sedimentAnalysis';
import { TerrainMesh } from './TerrainMesh';
import { DEPTH_CLASSES, DRY_FOOTPRINT_COLOR } from '../../utils/depthClasses';
import { DamHeightCheck } from '../Dashboard/DamHeightCheck';
import { WaterSurface } from './WaterSurface';
import { waterYAt } from '../../utils/waterFloor';
import { ContourLines } from './ContourLines';
import { SedimentLayer } from './SedimentLayer';
import { DamEmbankment } from './DamEmbankment';
import { InspectionMarker } from './InspectionMarker';
import { TransectLineVisual } from './TransectLine';
import { SiltLayer } from './SiltLayer';
import { SiltVisualMode, SiltSeriesPayload } from '../../types/silt';
import { PermanentWaterLayer } from './PermanentWaterLayer';
import { WaterDepthPayload, sampleWaterDepth, sampleWaterWetness, carveBedToWaterBottom } from '../../types/waterDepth';
import { sampleBedAt } from '../../utils/chainageProfile';
import { CompassWidget } from './CompassWidget';
import { SectionCap } from './SectionCap';
import { LiveSky } from './LiveSky';
import { WeatherEffects } from './WeatherEffects';
import {
  fetchLiveWeather, solarPosition, skyPaletteFor, describeWeather, describeForecastSky, rainIntensityFor, LiveWeather, compassLabel
} from '../../utils/liveWeather';
import { ScaleBar } from './ScaleBar';
import { createValueStore, useStoreValue, ValueStore } from '../../utils/valueStore';
import { packScreenLabels } from '../../utils/screenLabelPack';
import rawVegetationData from '../../data/vegetation.json';
import { VegetationLayer } from './VegetationLayer';
import { VegetationPayload } from '../../types/vegetation';
import { OsmFeaturesLayer } from './OsmFeaturesLayer';
import { HydroNetworkLayer } from './HydroNetworkLayer';
import { KmlTributaryPipesLayer } from './KmlTributaryPipesLayer';
import type { FlowLine } from '../../utils/streamFlow';
import { KmlLiveWaterLayer } from './KmlLiveWaterLayer';
import type { LiveWaterOverlay } from '../../types/liveWater';
import { SpillwayReleaseLayer } from './SpillwayReleaseLayer';
import { SimulatorDamAnchor, simulatorCrestGap } from './SimulatorDamAnchor';
import { DamLiveDrawLayer } from './DamLiveDrawLayer';
import { DamSimulatorPanel } from '../Dashboard/DamSimulatorPanel';
import { OsmFeaturesPayload } from '../../types/osm';
import { ChainageLayer } from './ChainageLayer';
import type { ChainagePayload } from '../../types/chainage';
import type { GateRuntimeState } from '../../simulator/types';
import type { TributaryNetworkPayload } from '../../types/tributaries';
import { EtPolygonLayer } from './EtPolygonLayer';
import { BankErosionLayer } from './BankErosionLayer';
import type { BankErosionPayload } from '../../utils/bankErosion';
import type { EtCell, EtPayload, EtVariable } from '../../utils/evapotranspiration';

/** Colour of the lake seen from inside it */
const WATER_MURK = new THREE.Color(0x0b4a72);
/** OrbitControls damping: enough to soften the stop, small enough that the camera does not trail the mouse */
const CAMERA_DAMPING = 0.25;
/** Pointer travel (px) beyond which a mouse-up ends a drag rather than making a click */
const DRAG_CLICK_TOLERANCE_PX = 5;
/** Hover picking waits until the pointer has rested this long */
const HOVER_REST_MS = 70;

export interface ReservoirCanvasProps {
  data: ChapoliData;
  waterLevel: number;
  verticalExaggeration: number;
  terrainVisible: boolean;
  waterVisible: boolean;
  waterOpacity: number;
  bedVisible: boolean;
  damVisible?: boolean;
  treesVisible?: boolean;
  sedimentVisible: boolean;
  sedimentOpacity: number;
  contoursVisible: boolean;
  wireframe: boolean;
  hillshade: boolean;
  sampleMode: boolean;
  dtmMode?: DtmSurfaceMode;
  sectionCutX: number | null; // null or clipping distance
  transectPoints: { start: [number, number]; end: [number, number] } | null;
  onPointInspected: (result: InspectionResult | null) => void;
  activeTool: 'inspect' | 'transect' | 'measure' | null;
  onTransectDrawn?: (start: [number, number], end: [number, number]) => void;
  siltData?: SiltSeriesPayload;
  siltVisible?: boolean;
  siltMonth?: string;
  siltVisualMode?: SiltVisualMode;
  siltOpacity?: number;
  siltThicknessMultiplier?: number;
  waterDepthData?: WaterDepthPayload;
  permanentWaterVisible?: boolean;
  permanentWaterOpacity?: number;
  /** Observed level (m MSL) the satellite water surface sits at; independent of the simulation slider */
  permanentWaterLevel?: number;
  permanentWaterDepthScale?: number;
  /** WRD lake area (ha) so 3D water matches filled / empty. */
  permanentWaterAreaHa?: number | null;
  /**
   * Visual-only underwater DTM stretch for sites without satellite carve (e.g. Pimpalgaon).
   * 1 = actual bed mesh; 2/3 = enhanced depth view. Engineering MSL unchanged.
   */
  basinDepthVisualScale?: number;
  /**
   * Underwater-only basin vertical exaggeration (Pimpalgaon excavated bowl).
   * Surrounding FABDEM uses verticalExaggeration only. Chapoli leaves this undefined.
   */
  basinExaggeration?: number | null;
  viewPresetTrigger?: { preset: 'perspective' | 'top' | 'depth' | 'side' | 'reset' | 'section'; timestamp: number } | null;
  navigationRightOffset?: number;
  onWeatherLoaded?: (weather: LiveWeather) => void;
  /** Western Ghats tree layer. Off for sites that do not have that catchment dataset. */
  catchmentTrees?: boolean;
  /** Site-specific trees; replaces the Chapoli catchment trees when given. */
  vegetationData?: VegetationPayload | null;
  /** Display scale for trees (1 = true size). Larger basins use >1 so trees read from the home view. */
  treeScale?: number;
  /** OpenStreetMap buildings, roads, rivers and labels for the site. */
  osmData?: OsmFeaturesPayload | null;
  osmVisible?: boolean;
  /** DEM-derived tributaries (from osmData.tributaries) */
  tributariesVisible?: boolean;
  /** Channel-network KML pipes (Pimpalgaon tributaries) */
  kmlTributaries?: TributaryNetworkPayload | null;
  kmlTributariesVisible?: boolean;
  /** Joining streams of the day being shown */
  streamFlows?: FlowLine[] | null;
  /** Ask the camera to fly to one stream (id) or to all streams (id null); a new `at` is a new request */
  streamFocus?: { id: string | null; at: number } | null;
  /** A stream was clicked in 3D */
  onStreamPick?: (id: string) => void;
  /** Sentinel-2 live-water KML overlay (Pimpalgaon) */
  kmlLiveWater?: LiveWaterOverlay | null;
  kmlLiveWaterVisible?: boolean;
  /** Release outlets, their channels and flow (from osmData.outlets) */
  outletsVisible?: boolean;
  /** Discharge per outlet id, m³/s; 0 stops that release animation */
  outletDischarge?: Record<string, number>;
  /** Calculated spillway-gate discharge used by the nappe layer */
  spillwayDischarge?: Record<string, { q_m3s: number; opening_m: number; openingPct?: number }>;
  /** Keep the dam-view gate panel and the shared spillway flow model in sync. */
  onSpillwayOpeningChange?: (id: string, pct: number) => void;
  /** Called when Dam view is selected — parent can enable outlet release demo flow */
  onDamFocus?: () => void;
  etPayload?: EtPayload | null;
  etVisible?: boolean;
  etPolygonsVisible?: boolean;
  etPointsVisible?: boolean;
  etVariable?: EtVariable;
  etSelectedId?: string | null;
  etFocusAt?: number | null;
  etFocusZoom?: 'in' | 'out';
  etFullValues?: boolean;
  onEtCellPick?: (cell: EtCell, clientX: number, clientY: number) => void;
  bankErosionPayload?: BankErosionPayload | null;
  bankErosionVisible?: boolean;
  /** Site-specific HUD placement only (does not change the 3D scene). */
  hudLayout?: 'default' | 'pimpalgaon';
  /** Fires once after the first WebGL frame for this scene mount. */
  onSceneReady?: () => void;
  /** True while the landing video is up — keep the basin overview, fly to chainage after it lifts. */
  introHold?: boolean;
  /** Stop drawing while another full-screen view is open */
  paused?: boolean;
  /** Survey chainage pins (10 m) in WGS84, converted to local metres. */
  chainageData?: ChainagePayload | null;
  /** Live station on the 10 m chainage; camera follows along the river. */
  followChainageM?: number | null;
  followChainageLabel?: string | null;
  /** Usable water that can still be released (Mcum), shown as a slab against the dam. */
  liveDrawMcm?: number | null;
  liveDrawToFillMcm?: number | null;
  /** WRD live storage percent for the dam-wall scale. */
  liveFillPercent?: number | null;
  liveDepthM?: number | null;
  liveDepthSource?: string;
  liveObservedAt?: string;
  damScaleVisible?: boolean;
  liveMddlM?: number | null;
  liveFrlM?: number | null;
}

// Home view shown on load, by Perspective and by Reset: elevated from the west,
// looking east over the dam into the basin (framed for the default 4x exaggeration)
const HOME_CAMERA_POSITION = new THREE.Vector3(-1180, 730, -190);
const HOME_CAMERA_TARGET = new THREE.Vector3(-30, 110, 30);

// Furthest mouse zoom-out (about twice the home view distance, still framing the basin)
const MAX_ZOOM_OUT_DISTANCE = 2600;

/**
 * Pimpalgaon: hinge the 30× basin at FRL (full capacity). Today's water sits on the
 * storage-curve level, so empty live storage shows as the dry rim down from FRL.
 * Chapoli leaves null (no excavated-basin transform).
 */
function waterRefOf(data: ChapoliData): number | null {
  if ((data.dem.minElevation ?? 0) <= 400) return null;
  return data.baseline_specs.frl_m;
}

function framedHome(
  data: ChapoliData,
  exaggeration: number,
  waterRef: number | null = null,
  basinExaggeration: number | null = null
): { position: THREE.Vector3; target: THREE.Vector3; maxDistance: number } | null {
  const datum = verticalDatumOf(data.dem);
  const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
  const y = elevationToSceneY(data.baseline_specs.frl_m, exaggeration, datum, waterRef, bx);
  const deepest = data.baseline_specs.deepestBedLevel_m ?? data.dem.minElevation;
  const bedY = elevationToSceneY(deepest, exaggeration, datum, waterRef, bx);
  const span = Math.max(
    data.dem.bounds.right - data.dem.bounds.left,
    data.dem.bounds.top - data.dem.bounds.bottom
  );
  // Front-oblique: whole reservoir + dam, basin visible under the water plane
  const depthSpan = Math.max(60, y - bedY);
  return {
    position: new THREE.Vector3(
      -span * 0.62,
      y + Math.max(span * 0.18, depthSpan * 1.1),
      span * 0.28
    ),
    target: new THREE.Vector3(0, (y + bedY) * 0.4, 0),
    maxDistance: Math.max(span * 3.0, depthSpan * 10)
  };
}

/** Top-down whole-basin view shown right after the landing video. */
function basinOverviewPose(home: { target: THREE.Vector3; maxDistance: number }): {
  position: THREE.Vector3;
  target: THREE.Vector3;
} {
  return {
    // Keep a little breathing room around the full shoreline in the wide dashboard viewport.
    position: new THREE.Vector3(0, home.target.y + home.maxDistance * 0.49, home.maxDistance * 0.01),
    target: home.target.clone()
  };
}

/** Low, wide basin view used as the Pimpalgaon landing destination. */
function pimpalgaonLandingPose(home: { target: THREE.Vector3; maxDistance: number }): {
  position: THREE.Vector3;
  target: THREE.Vector3;
} {
  const span = home.maxDistance / 3.2;
  return {
    position: new THREE.Vector3(
      -span * 0.42,
      home.target.y + Math.max(30, span * 0.08),
      span * 0.28
    ),
    target: home.target.clone()
  };
}
// Live sky refresh from Open-Meteo
const LIVE_SKY_REFRESH_MS = 15 * 60 * 1000;

export const ReservoirCanvas: React.FC<ReservoirCanvasProps> = ({
  data,
  waterLevel,
  verticalExaggeration,
  terrainVisible,
  waterVisible,
  waterOpacity,
  bedVisible,
  damVisible = true,
  treesVisible = true,
  sedimentVisible,
  sedimentOpacity,
  contoursVisible,
  wireframe,
  hillshade,
  sampleMode,
  dtmMode = 'bathymetric',
  sectionCutX,
  transectPoints,
  onPointInspected,
  activeTool,
  onTransectDrawn,
  siltData,
  siltVisible = true,
  siltMonth = 'sep',
  siltVisualMode = 'classification',
  siltOpacity = 0.85,
  siltThicknessMultiplier = 1.0,
  waterDepthData,
  permanentWaterVisible = true,
  permanentWaterOpacity = 0.88,
  permanentWaterLevel = 38.25,
  permanentWaterDepthScale = 3,
  permanentWaterAreaHa = null,
  basinDepthVisualScale = 1,
  basinExaggeration = null,
  viewPresetTrigger,
  navigationRightOffset = 70,
  hudLayout = 'default',
  onSceneReady,
  introHold = false,
  paused = false,
  onWeatherLoaded,
  catchmentTrees = true,
  vegetationData = null,
  treeScale = 1,
  osmData = null,
  chainageData = null,
  followChainageM = null,
  followChainageLabel = null,
  liveDrawMcm = null,
  liveDrawToFillMcm = null,
  liveFillPercent = null,
  liveDepthM = null,
  liveDepthSource = '',
  liveObservedAt = '',
  damScaleVisible = true,
  liveMddlM = null,
  liveFrlM = null,
  osmVisible = true,
  tributariesVisible = true,
  kmlTributaries = null,
  kmlTributariesVisible = true,
  streamFlows = null,
  streamFocus = null,
  onStreamPick,
  kmlLiveWater = null,
  kmlLiveWaterVisible = true,
  outletsVisible = true,
  outletDischarge,
  spillwayDischarge,
  onSpillwayOpeningChange,
  onDamFocus,
  etPayload = null,
  etVisible = false,
  etPolygonsVisible = true,
  etPointsVisible = true,
  etVariable = 'ET0',
  etSelectedId = null,
  etFocusAt = null,
  etFocusZoom = 'in',
  etFullValues = false,
  onEtCellPick,
  bankErosionPayload = null,
  bankErosionVisible = false
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);

  const terrainRef = useRef<TerrainMesh | null>(null);
  const vegetationRef = useRef<VegetationLayer | null>(null);
  const osmRef = useRef<OsmFeaturesLayer | null>(null);
  const chainageRef = useRef<ChainageLayer | null>(null);
  const chainageFollowRef = useRef<{ cam: THREE.Vector3; tgt: THREE.Vector3 } | null>(null);
  /** View presets (Side Profile, Top Plan, …) must not be glued back to 0+130. */
  const viewCamLockRef = useRef(false);
  const lastFollowCamMRef = useRef<number | null>(followChainageM ?? null);
  const followChainageMRef = useRef(followChainageM);
  followChainageMRef.current = followChainageM;
  const followChainageLabelRef = useRef(followChainageLabel);
  followChainageLabelRef.current = followChainageLabel;
  const introHoldRef = useRef(introHold);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  introHoldRef.current = introHold;
  const introDoneRef = useRef(hudLayout !== 'pimpalgaon');
  const hydroRef = useRef<HydroNetworkLayer | null>(null);
  const kmlTribRef = useRef<KmlTributaryPipesLayer | null>(null);
  const streamFlowsRef = useRef(streamFlows);
  streamFlowsRef.current = streamFlows;
  const kmlLiveWaterRef = useRef<KmlLiveWaterLayer | null>(null);
  const etLayerRef = useRef<EtPolygonLayer | null>(null);
  const bankErosionRef = useRef<BankErosionLayer | null>(null);
  const spillwayRef = useRef<SpillwayReleaseLayer | null>(null);
  const outletDischargeRef = useRef(outletDischarge);
  outletDischargeRef.current = outletDischarge;
  const spillwayDischargeRef = useRef(spillwayDischarge);
  spillwayDischargeRef.current = spillwayDischarge;
  const damVisibleRef = useRef(damVisible);
  damVisibleRef.current = damVisible;
  const waterRef = useRef<WaterSurface | null>(null);
  const damRef = useRef<DamEmbankment | null>(null);
  const simulatorDamRef = useRef<SimulatorDamAnchor | null>(null);
  const contoursRef = useRef<ContourLines | null>(null);
  const sedimentRef = useRef<SedimentLayer | null>(null);
  const siltRef = useRef<SiltLayer | null>(null);
  const permanentWaterRef = useRef<PermanentWaterLayer | null>(null);
  const liveDrawRef = useRef<DamLiveDrawLayer | null>(null);
  const damScaleVisibleRef = useRef(damScaleVisible);
  useEffect(() => { damScaleVisibleRef.current = damScaleVisible; }, [damScaleVisible]);
  const sectionCapRef = useRef<SectionCap | null>(null);
  const skyRef = useRef<LiveSky | null>(null);
  const weatherFxRef = useRef<WeatherEffects | null>(null);
  const [liveWeather, setLiveWeather] = useState<LiveWeather | null>(null);
  const nextHourEta = liveWeather?.nextHourForecast
    ? liveWeather.nextHourForecast.minutesUntil < 60
      ? `${liveWeather.nextHourForecast.minutesUntil}m`
      : `${Math.floor(liveWeather.nextHourForecast.minutesUntil / 60)}h${liveWeather.nextHourForecast.minutesUntil % 60 ? ` ${liveWeather.nextHourForecast.minutesUntil % 60}m` : ''}`
    : null;
  const sectionCutRef = useRef<number | null>(sectionCutX);
  sectionCutRef.current = sectionCutX;
  const markerRef = useRef<InspectionMarker | null>(null);
  const transectVisualRef = useRef<TransectLineVisual | null>(null);

  const engineRef = useRef<SedimentAnalysisEngine>(new SedimentAnalysisEngine(data));
  const geoRef = useRef<GeoTransform>(new GeoTransform(data.origin));

  const [activePreset, setActivePreset] = useState<'perspective' | 'top' | 'depth' | 'side' | 'dam'>(
    hudLayout === 'pimpalgaon' ? 'top' : 'perspective'
  );
  const activePresetRef = useRef(activePreset);
  activePresetRef.current = activePreset;
  const setDamViewRef = useRef<() => void>(() => {});
  const [damViewMode, setDamViewMode] = useState<'front' | 'upstream' | 'downstream' | 'side' | 'top' | 'orbit'>('downstream');
  const [simStates, setSimStates] = useState<GateRuntimeState[]>([]);
  const [simTotalQ, setSimTotalQ] = useState(0);
  const [simGate, setSimGate] = useState(0);
  const [simSlider, setSimSlider] = useState(0); // gates start closed
  const simHudPushRef = useRef<(s: GateRuntimeState[], q: number) => void>(() => {});
  const simHudSigRef = useRef('');
  simHudPushRef.current = (s, q) => {
    // re-render the gate panel only when an opening or discharge actually changed
    const sig = s.map((g) => `${g.currentOpening_pct.toFixed(1)}:${g.discharge_m3s.toFixed(2)}`).join('|') + `|${q.toFixed(2)}`;
    if (sig === simHudSigRef.current) return;
    simHudSigRef.current = sig;
    setSimStates(s);
    setSimTotalQ(q);
  };
  const onSceneReadyRef = useRef(onSceneReady);
  onSceneReadyRef.current = onSceneReady;
  // Depth / Transparent so the exaggerated underwater DTM reads clearly (Chapoli keeps Normal)
  const [waterMode, setWaterMode] = useState<'normal' | 'transparent' | 'depth' | 'cutaway'>(
    waterDepthData ? 'normal' : 'depth'
  );
  const [orbiting, setOrbiting] = useState(false);
  const stopOrbitRef = useRef<() => void>(() => {});
  // Camera HUD values live outside React state so camera motion re-renders only the compass and
  // scale bar, never this whole component
  const cameraDistanceStore = useMemo(() => createValueStore(1400), []);
  const cameraRotationStore = useMemo(() => createValueStore(0), []);
  const [hoverInfo, setHoverInfo] = useState<{ x: number; y: number; text: string; color?: string } | null>(null);
  const pointerBusyRef = useRef(false);

  // Smooth cinematic camera transition state
  const cameraTransitionRef = useRef<{
    isTransitioning: boolean;
    startTime: number;
    duration: number;
    startPos: THREE.Vector3;
    targetPos: THREE.Vector3;
    startLookAt: THREE.Vector3;
    targetLookAt: THREE.Vector3;
  } | null>(null);

  // Cross-section interactive click-to-draw state
  const transectClickState = useRef<{ firstPoint: [number, number] | null }>({ firstPoint: null });

  // Initialize Scene, Camera, Renderer, Controls
  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // 1. Scene with atmospheric horizon
    const scene = new THREE.Scene();
    // Light haze in the sky's horizon colour (updated by the live sky) so distant terrain stays bright
    scene.background = new THREE.Color(0xbfe0f4);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    // Basin span in metres; large basins (several km) get thinner haze, a longer view and wider shadows
    const span = Math.max(data.dem.bounds.right - data.dem.bounds.left, data.dem.bounds.top - data.dem.bounds.bottom);
    const largeBasin = span > 5000;
    scene.fog = new THREE.FogExp2(0xbfe0f4, home ? (largeBasin ? 0.33 / span : 0.00007) : 0.00011);
    sceneRef.current = scene;
    const airFog = scene.fog;
    const airDensity = (airFog as THREE.FogExp2).density;
    const airBackground = scene.background;
    const waterFog = new THREE.FogExp2(WATER_MURK.getHex(), 0.001);

    const sky = new LiveSky();
    scene.add(sky.mesh);
    skyRef.current = sky;

    const weatherFx = new WeatherEffects();
    scene.add(weatherFx.group);
    weatherFxRef.current = weatherFx;
    let lastElapsed = 0;

    // 2. Camera: Elevated three-quarter perspective framing reservoir, surrounding hills and earthen dam
    const camFar = home
      ? Math.max(largeBasin ? span * 4 : 18000, home.maxDistance * 3)
      : (largeBasin ? span * 4 : 18000);
    const camera = new THREE.PerspectiveCamera(40, width / height, largeBasin ? 3 : 1, camFar);
    const overview = hudLayout === 'pimpalgaon' && home ? basinOverviewPose(home) : null;
    camera.position.copy(overview ? overview.position : home ? home.position : HOME_CAMERA_POSITION);
    camera.lookAt(overview ? overview.target : home ? home.target : HOME_CAMERA_TARGET);
    cameraRef.current = camera;

    // 3. Renderer with local clipping enabled for Section Cuts
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, largeBasin ? 1.25 : 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The sun and the scene are (almost) static: redraw shadows twice a second, not every frame
    renderer.shadowMap.autoUpdate = false;
    renderer.localClippingEnabled = true;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // 4. OrbitControls centered on reservoir basin
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    // Damping only smooths the stop: at 0.25 the camera settles ~0.25 s after release at 60 fps
    // (the previous 0.05 carried a flick on for 1.5 s / several hundred metres).
    controls.dampingFactor = CAMERA_DAMPING;
    controls.maxPolarAngle = hudLayout === 'pimpalgaon'
      ? Math.PI - 0.08 // Allow an underwater orbit while preserving a small margin from straight down
      : Math.PI / 2 - 0.16;
    controls.maxDistance = home ? home.maxDistance : MAX_ZOOM_OUT_DISTANCE;
    if (largeBasin) {
      controls.rotateSpeed = 0.62;
      controls.zoomSpeed = 0.7;
      controls.panSpeed = 0.55;
      controls.minDistance = hudLayout === 'pimpalgaon' ? 25 : 120;
      controls.screenSpacePanning = false;
    } else {
      controls.rotateSpeed = 0.7;
      controls.zoomSpeed = 0.85;
      controls.panSpeed = 0.7;
      controls.minDistance = 50;
    }
    controls.addEventListener('start', () => {
      pointerBusyRef.current = true;
      chainageFollowRef.current = null;
      if (controls.autoRotate) {
        controls.autoRotate = false;
        stopOrbitRef.current();
      }
    });
    controls.addEventListener('end', () => {
      pointerBusyRef.current = false;
    });
    controls.target.copy(overview ? overview.target : home ? home.target : HOME_CAMERA_TARGET);
    controlsRef.current = controls;

    // 5. Lighting: Sun + Sky Hemisphere + Soft Ambient.
    // Fixed and bright on purpose: the map stays well lit whatever the live sky shows (incl. night).
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
    scene.add(ambientLight);

    const hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x3f5f3a, 0.9);
    scene.add(hemiLight);

    // Slightly softer key light so triangle edges do not catch as bright wire-like strokes
    const dirLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
    dirLight.position.set(750, 1300, 650);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 2048;
    dirLight.shadow.mapSize.height = 2048;
    dirLight.shadow.camera.near = 100;
    dirLight.shadow.camera.far = 4000;
    const d = largeBasin ? span * 0.6 : 1200;
    if (largeBasin) {
      dirLight.position.set(span * 0.5, span * 0.9, span * 0.45);
      dirLight.shadow.camera.far = span * 3;
      dirLight.shadow.mapSize.set(2048, 2048);
    }
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
    scene.add(dirLight);

    // 6. Build Layers — hills scale + underwater bed stretch (unlocked dual controls).
    const waterRefLevel = waterRefOf(data);
    const basinEx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    // The underwater stretch applies inside the reservoir mask only: the valley below the dam,
    // the river and the dam's downstream face keep the landscape scale.
    setBasinFieldFromCells(data.cells, data.dem.width, data.dem.height);
    // Pull the DEM's leftover embankment bulge below the dam down to foundation level (display only)
    setDownstreamClearField(
      data.dam_geometry?.centreline_local,
      data.dam_geometry?.foundationProfile,
      data.dam_geometry?.topOfDam_m,
      hudLayout === 'pimpalgaon' ? simulatorCrestGap(osmData?.outlets, data.dam_geometry?.centreline_local) : null
    );
    const terrain = new TerrainMesh(data, {
      verticalExaggeration,
      wireframe,
      hillshade,
      dtmMode,
      underwaterDepthScale: 1,
      underwaterRefLevel: waterLevel,
      waterRefLevel,
      basinExaggeration: basinEx,
      damCrestGap: simulatorCrestGap(osmData?.outlets, data.dam_geometry?.centreline_local)
    });
    scene.add(terrain.group);
    terrainRef.current = terrain;

    const water = new WaterSurface(data, {
      waterLevel,
      verticalExaggeration,
      opacity: waterOpacity,
      visible: waterVisible,
      waterRefLevel,
      basinExaggeration: basinEx
    });
    scene.add(water.group);
    waterRef.current = water;

    const dam = new DamEmbankment(data, {
      verticalExaggeration,
      visible: damVisible,
      waterRefLevel,
      basinExaggeration: basinEx,
      crestGap: simulatorCrestGap(osmData?.outlets, data.dam_geometry?.centreline_local)
    }, engineRef.current);
    scene.add(dam.group);
    damRef.current = dam;
    if (hudLayout === 'pimpalgaon' && data.dam_geometry) {
      const liveDraw = new DamLiveDrawLayer(data, {
        waterLevel,
        mddl_m: liveMddlM ?? data.baseline_specs.mddl_m,
        frl_m: liveFrlM ?? data.baseline_specs.frl_m,
        liveMcm: liveDrawMcm ?? 0,
        toFillMcm: liveDrawToFillMcm ?? 0,
        livePercent: liveFillPercent,
        depthM: liveDepthM,
        depthSource: liveDepthSource,
        observedAt: liveObservedAt,
        deepestBed_m: data.baseline_specs.deepestBedLevel_m ?? data.baseline_specs.mddl_m,
        verticalExaggeration,
        waterRefLevel,
        basinExaggeration: basinEx
      });
      scene.add(liveDraw.group);
      liveDrawRef.current = liveDraw;
    }
    const spillwayFx = new SpillwayReleaseLayer(dam.getSpillwayBays());
    scene.add(spillwayFx.group);
    spillwayRef.current = spillwayFx;
    if (spillwayDischargeRef.current) spillwayFx.setDischarges(spillwayDischargeRef.current);

    const simDam = new SimulatorDamAnchor();
    scene.add(simDam.group);
    simulatorDamRef.current = simDam;
    if (import.meta.env.DEV) {
      // dev-only handles for performance measurement scripts (stripped from production builds)
      (window as unknown as { __twinDebug?: unknown }).__twinDebug = { camera, controls, renderer, simDam, scene, get vegetation() { return vegetationRef.current; } };
    }
    let simHudAt = 0;
    simDam.onFrame = (s, q) => {
      const now = performance.now();
      if (now - simHudAt < 120) return;
      simHudAt = now;
      simHudPushRef.current(s, q);
    };
    if (data.dam_geometry && (data.dem.minElevation ?? 0) > 400) {
      dam.setAssumedSpillwayFurnitureVisible(false);
      void simDam
        .load(data, verticalExaggeration, waterRefLevel, basinEx, osmData?.outlets)
        .then(() => {
          simDam.setVisible(damVisibleRef.current);
          if (activePresetRef.current === 'dam') setDamViewRef.current();
        })
        .catch((err) => {
          console.warn('[simulator dam] GLB load failed', err);
          dam.setAssumedSpillwayFurnitureVisible(true);
        });
    }

    const contours = new ContourLines(data, {
      verticalExaggeration,
      visible: contoursVisible,
      majorInterval: 5
    });
    scene.add(contours.group);
    contoursRef.current = contours;

    const sediment = new SedimentLayer(data, {
      verticalExaggeration,
      sampleMode,
      visible: sedimentVisible,
      opacity: sedimentOpacity
    }, engineRef.current);
    scene.add(sediment.group);
    sedimentRef.current = sediment;

    if (siltData) {
      const silt = new SiltLayer(data, siltData, {
        visible: siltVisible,
        activeMonth: siltMonth,
        visualMode: siltVisualMode,
        opacity: siltOpacity,
        verticalExaggeration,
        thicknessMultiplier: siltThicknessMultiplier,
        depthScale: permanentWaterDepthScale,
        waterRefLevel,
        basinExaggeration: basinEx
      });
      scene.add(silt.group);
      siltRef.current = silt;
    }

    const baselineWaterLevel = data.live_telemetry?.reportedLevel_m ?? data.baseline_specs?.frl_m ?? 38.25;

    if (waterDepthData) {
      const permanentWater = new PermanentWaterLayer(waterDepthData, {
        visible: permanentWaterVisible,
        waterLevel: permanentWaterLevel,
        baselineLevel: baselineWaterLevel,
        depthScale: permanentWaterDepthScale,
        verticalExaggeration,
        opacity: permanentWaterOpacity,
        verticalDatum: verticalDatumOf(data.dem),
        waterRefLevel,
        basinExaggeration: basinEx,
        floodTerrain: hudLayout === 'pimpalgaon' ? data : null,
        targetAreaHa: hudLayout === 'pimpalgaon' ? permanentWaterAreaHa : null
      });
      permanentWater.setBodyVisible(false);
      scene.add(permanentWater.group);
      permanentWaterRef.current = permanentWater;
    }

    const sectionCap = new SectionCap();
    scene.add(sectionCap.group);
    sectionCapRef.current = sectionCap;

    // 6H. Western Ghats Trees & Natural Forest Vegetation
    let vegetation: VegetationLayer | null = null;
    const treePayload = vegetationData ?? (catchmentTrees ? (rawVegetationData as unknown) as VegetationPayload : null);
    if (treePayload) {
      vegetation = new VegetationLayer(treePayload, {
        visible: treesVisible,
        verticalExaggeration,
        scaleMultiplier: treeScale,
        verticalDatum: verticalDatumOf(data.dem),
        waterRefLevel,
        basinExaggeration: basinEx,
        damCentreline: data.dam_geometry?.centreline_local,
        damHalfWidth_m: data.dam_geometry ? damCorridorHalfWidthM(data.dam_geometry) : undefined
      });
      scene.add(vegetation.group);
      vegetationRef.current = vegetation;
      void vegetation.whenReady().then(() => {
        console.info('[vegetation] Professional tree GLBs ready');
      });
    }

    // OpenStreetMap buildings (GLB kit), asphalt roads, rivers, secondary dams and place labels
    let osm: OsmFeaturesLayer | null = null;
    if (osmData) {
      osm = new OsmFeaturesLayer(osmData, {
        verticalExaggeration,
        verticalDatum: verticalDatumOf(data.dem),
        visible: osmVisible,
        waterRefLevel,
        basinExaggeration: basinEx,
        // No OSM stream ribbons over the basin — they are overlays, not survey geometry
        waterwaysVisible: waterRefOf(data) == null
      });
      const dg = data.dam_geometry;
      if (dg && hudLayout !== 'pimpalgaon') {
        const mx = (dg.northAbutmentLocal[0] + dg.southAbutmentLocal[0]) / 2;
        const mz = (dg.northAbutmentLocal[1] + dg.southAbutmentLocal[1]) / 2;
        osm.addLabel(dg.name, mx, mz, dg.topOfDam_m, 'feature');
      }
      scene.add(osm.group);
      osmRef.current = osm;
      void osm.whenReady().then(() => {
        console.info('[osm] Professional building GLBs ready');
      });
    }

    if (chainageData?.points?.length) {
      const chainage = new ChainageLayer(chainageData, {
        verticalExaggeration,
        verticalDatum: verticalDatumOf(data.dem),
        waterRefLevel,
        waterLevel,
        basinExaggeration: basinEx
      });
      chainage.drape(
        (x, z) => terrain.sampleVisualSurfaceElevation(x, z) ?? terrain.sampleSurfaceElevation(x, z),
        data.live_telemetry?.reportedLevel_m ?? data.baseline_specs.frl_m
      );
      scene.add(chainage.group);
      chainageRef.current = chainage;
      const m0 = followChainageMRef.current;
      if (m0 != null) {
        chainage.setCursor(m0, followChainageLabelRef.current);
        if (!introHoldRef.current) {
          const pose = chainage.cameraPose(m0);
          if (pose) chainageFollowRef.current = pose;
        }
      }
    }

    // Tributaries (MERIT Hydro) and water-release outlets with their downstream channels
    let hydro: HydroNetworkLayer | null = null;
    if (osmData && ((osmData.tributaries?.length ?? 0) > 0 || (osmData.outlets?.length ?? 0) > 0)) {
      hydro = new HydroNetworkLayer(osmData.tributaries ?? [], osmData.outlets ?? [], {
        verticalExaggeration,
        verticalDatum: verticalDatumOf(data.dem),
        tributariesVisible,
        outletsVisible,
        waterRefLevel,
        basinExaggeration: basinEx
      });
      for (const [id, q] of Object.entries(outletDischargeRef.current ?? {})) hydro.setDischarge(id, q);
      scene.add(hydro.group);
      hydroRef.current = hydro;
    }

    let kmlTrib: KmlTributaryPipesLayer | null = null;
    if (kmlTributaries?.segments?.length) {
      kmlTrib = new KmlTributaryPipesLayer(kmlTributaries, terrain, {
        verticalExaggeration,
        verticalDatum: verticalDatumOf(data.dem),
        waterRefLevel,
        basinExaggeration: basinEx,
        visible: kmlTributariesVisible
      });
      kmlTrib.setFlows(streamFlowsRef.current, waterLevel);
      scene.add(kmlTrib.group);
      kmlTribRef.current = kmlTrib;
    }

    let kmlLive: KmlLiveWaterLayer | null = null;
    if (kmlLiveWater?.imageUrl) {
      kmlLive = new KmlLiveWaterLayer(kmlLiveWater, {
        waterLevel,
        verticalExaggeration,
        verticalDatum: verticalDatumOf(data.dem),
        waterRefLevel,
        basinExaggeration: basinEx,
        visible: kmlLiveWaterVisible,
        opacity: 0.88
      });
      scene.add(kmlLive.group);
      kmlLiveWaterRef.current = kmlLive;
      if (permanentWaterRef.current) kmlLive.alignToLiveWater(permanentWaterRef.current);
    }

    const marker = new InspectionMarker();
    scene.add(marker.group);
    markerRef.current = marker;

    const transectVisual = new TransectLineVisual();
    scene.add(transectVisual.group);
    transectVisualRef.current = transectVisual;

    const etLayer = new EtPolygonLayer(data);
    scene.add(etLayer.group);
    etLayerRef.current = etLayer;

    const bankErosion = new BankErosionLayer(data, (x, z) => terrainRef.current?.sceneYAt(x, z) ?? null);
    scene.add(bankErosion.group);
    bankErosionRef.current = bankErosion;

    // 7. Animation Loop
    const clock = new THREE.Clock();
    let animId: number;
    let framesDrawn = 0;
    // Shaders are compiled in the background first, so the first frame does not freeze the page
    let shaders: { materials: Set<THREE.Material>; since: number } | 'waiting' | 'ready' = 'waiting';
    // Done when every program has linked. A material replaced meanwhile has none and counts as done,
    // which three's own compileAsync cannot cope with. Never waits more than 6 s.
    const shadersReady = () => {
      if (shaders === 'ready') return true;
      if (shaders === 'waiting') {
        shaders = { materials: renderer.compile(scene, camera), since: performance.now() };
        return false;
      }
      const linked = [...shaders.materials].every(
        (material) => (renderer.properties.get(material) as { currentProgram?: { isReady(): boolean } }).currentProgram?.isReady() ?? true
      );
      if (linked || performance.now() - shaders.since > 6000) shaders = 'ready';
      return shaders === 'ready';
    };
    let hudAt = 0;
    let shadowAt = -Infinity;
    let occludersAt = -Infinity;
    let scaleOccluders: { x: number; y: number; w: number; h: number }[] = [];
    let hudDist = -1;
    let hudRot = 0;
    let labelPackFrame = 0;
    let geometryScanAt = 0;
    const checkedGeometries = new WeakSet<THREE.BufferGeometry>();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      if (pausedRef.current) return; // a full-screen view is covering this scene

      if (cameraTransitionRef.current?.isTransitioning) {
        const { startTime, duration, startPos, targetPos, startLookAt, targetLookAt } = cameraTransitionRef.current;
        const elapsed = performance.now() - startTime;
        const t = Math.min(1, elapsed / duration);
        // Smooth cubic ease-in-out curve
        const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

        camera.position.lerpVectors(startPos, targetPos, ease);
        controls.target.lerpVectors(startLookAt, targetLookAt, ease);
        controls.update();

        if (t >= 1) {
          cameraTransitionRef.current.isTransitioning = false;
        }
      } else if (chainageFollowRef.current && !viewCamLockRef.current) {
        camera.position.lerp(chainageFollowRef.current.cam, 0.14);
        controls.target.lerp(chainageFollowRef.current.tgt, 0.14);
        controls.update();
      } else {
        // pass the frame time so the 360 orbit turns at the same speed at any frame rate
        controls.update(controls.autoRotate ? Math.min(0.1, clock.getElapsedTime() - lastElapsed) : null);
      }
      const underCam = terrainRef.current?.sceneYAt(camera.position.x, camera.position.z);
      const underTgt = terrainRef.current?.sceneYAt(controls.target.x, controls.target.z);
      const minY = terrainRef.current?.minSceneY() ?? 0;
      const groundClearance = hudLayout === 'pimpalgaon' ? 2 : 36;
      const floorY = (underCam != null || underTgt != null)
        ? Math.max(minY, underCam ?? minY, underTgt ?? minY) + groundClearance
        : minY + 80;
      if (camera.position.y < floorY) camera.position.y = floorY;
      if (controls.target.y < floorY) controls.target.y = floorY;

      // Below the surface the whole view is water: blue murk all round, no sky or clouds
      const lakeY = waterYAt(
        [waterRef.current?.group, permanentWaterRef.current?.group, kmlLiveWaterRef.current?.group],
        camera.position.x,
        camera.position.z
      );
      const under = lakeY != null && camera.position.y < lakeY;
      // A day's streams are looked at from far off: thin the haze with distance so the ground under them stays visible
      (airFog as THREE.FogExp2).density = streamFlowsRef.current
        ? airDensity * Math.min(1, (span * 0.8) / Math.max(1, camera.position.distanceTo(controls.target)))
        : airDensity;
      scene.fog = under ? waterFog : airFog;
      if (under) waterFog.color.copy(WATER_MURK);
      scene.background = under ? WATER_MURK : airBackground;
      sky.mesh.visible = !under;
      weatherFx.group.visible = !under;

      sky.update(camera, clock.elapsedTime);
      weatherFx.update(clock.elapsedTime - lastElapsed);
      hydroRef.current?.animate(clock.elapsedTime - lastElapsed);
      kmlTribRef.current?.animate(clock.elapsedTime, camera);
      hydroRef.current?.updateLabels(camera);
      if ((labelPackFrame++ & 1) === 0) {
        const packed = [
          ...(osmRef.current?.collectSprites().map((sprite) => ({ sprite, priority: 4 })) ?? []),
          ...(chainageRef.current?.collectLabelSprites().map((sprite) => ({ sprite, priority: 7 })) ?? []),
          ...(damRef.current?.collectSprites()
            .filter((sprite) => sprite.userData.component === 'dam_name')
            .map((sprite) => ({ sprite, priority: 10 })) ?? []),
          ...(hydroRef.current?.collectSprites().map((sprite) => ({ sprite, priority: 5 })) ?? []),
          ...(etLayerRef.current
            ?.collectSprites()
            .filter((sprite) => !sprite.userData.etFull)
            .map((sprite) => ({
              sprite,
              priority: sprite.scale.y > 0.038 ? 8 : 6
            })) ?? [])
        ];
        if (packed.length) {
          packScreenLabels(camera, renderer.domElement.clientWidth, renderer.domElement.clientHeight, packed, 10);
        }
      }
      const frameDt = clock.elapsedTime - lastElapsed;
      spillwayRef.current?.animate(frameDt);
      const scaleCanvas = renderer.domElement;
      // Measuring the HUD panels forces a page layout, so do it 4x per second rather than every frame
      if (performance.now() - occludersAt > 250) {
        occludersAt = performance.now();
        const scaleRect = scaleCanvas.getBoundingClientRect();
        scaleOccluders = [];
        document
          .querySelectorAll('.hud-glass, .bottom-control-dock, .right-toolbar-root, .silt-timeline, .reservoir-inspector-panel')
          .forEach((node) => {
            const rect = (node as HTMLElement).getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) return;
            scaleOccluders.push({
              x: rect.left - scaleRect.left,
              y: rect.top - scaleRect.top,
              w: rect.width,
              h: rect.height
            });
          });
      }
      try {
        liveDrawRef.current?.updateScaleLabels(
          camera,
          scaleCanvas.clientWidth,
          scaleCanvas.clientHeight,
          [
            ...(damRef.current?.collectSprites() ?? []),
            ...(hydroRef.current?.collectSprites() ?? []),
            ...(osmRef.current?.collectSprites() ?? []),
            ...(chainageRef.current?.collectLabelSprites() ?? [])
          ],
          scaleOccluders,
          damScaleVisibleRef.current
        );
      } catch (err) {
        console.error('Scale update failed', err);
      }
      simulatorDamRef.current?.tick(frameDt);
      lastElapsed = clock.elapsedTime;
      water.animate(clock);
      permanentWaterRef.current?.animate(clock);
      kmlLiveWaterRef.current?.animate(clock.elapsedTime);
      marker.animate(clock);

      // Trees: detailed GLBs near the camera, low-poly proxies beyond (re-bucketed only on movement)
      vegetationRef.current?.updateLod(camera);

      // Compass / scale bar: hand the camera to React at most 10x per second and only on change,
      // instead of re-rendering this whole component every frame
      const nowMs = performance.now();
      if (nowMs - hudAt > 100) {
        const dist = camera.position.distanceTo(controls.target);
        const rot = controls.getAzimuthalAngle();
        if (Math.abs(dist - hudDist) > hudDist * 0.002 || Math.abs(rot - hudRot) > 0.002) {
          hudDist = dist;
          hudRot = rot;
          cameraDistanceStore.set(dist);
          cameraRotationStore.set(rot);
        }
        hudAt = nowMs;
      }

      // A few external GLB/geo assets can contain non-finite vertices. Three.js
      // reports a NaN bounding sphere on every draw; repair each newly-added
      // geometry once before it reaches the renderer.
      const scanNow = performance.now();
      if (scanNow - geometryScanAt > 500) {
        geometryScanAt = scanNow;
        scene.traverse((object) => {
          const renderable = object as THREE.Object3D & { geometry?: THREE.BufferGeometry };
          const geometry = renderable.geometry;
          if (!geometry?.isBufferGeometry || checkedGeometries.has(geometry)) return;
          checkedGeometries.add(geometry);
          const position = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
          if (!position) return;
          let repaired = false;
          for (let i = 0; i < position.array.length; i++) {
            if (!Number.isFinite(position.array[i])) {
              position.array[i] = 0;
              repaired = true;
            }
          }
          if (repaired || (geometry.boundingSphere && !Number.isFinite(geometry.boundingSphere.radius))) {
            position.needsUpdate = repaired;
            geometry.boundingBox = null;
            geometry.boundingSphere = null;
          }
        });
      }
      if (scanNow - shadowAt > 500) {
        shadowAt = scanNow;
        renderer.shadowMap.needsUpdate = true;
      }
      if (!shadersReady()) return;
      renderer.render(scene, camera);
      // A few frames in, the layers have settled and the loader can go
      if (framesDrawn < 3 && ++framesDrawn === 3) onSceneReadyRef.current?.();
    };
    animate();

    // 8. Resize Handler
    const handleResize = () => {
      if (!containerRef.current || !renderer || !camera) return;
      const w = containerRef.current.clientWidth;
      const h = containerRef.current.clientHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (!w || !h) return;
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      resizeObserver.disconnect();
      controls.dispose();
      terrain.dispose();
      water.dispose();
      dam.dispose();
      contours.dispose();
      sediment.dispose();
      siltRef.current?.dispose();
      permanentWaterRef.current?.dispose();
      liveDrawRef.current?.dispose();
      liveDrawRef.current = null;
      vegetation?.dispose();
      osm?.dispose();
      chainageRef.current?.dispose();
      chainageRef.current = null;
      hydro?.dispose();
      kmlTrib?.dispose();
      kmlLive?.dispose();
      kmlLiveWaterRef.current = null;
      spillwayFx.dispose();
      simDam.dispose();
      vegetationRef.current = null;
      osmRef.current = null;
      hydroRef.current = null;
      kmlTribRef.current = null;
      spillwayRef.current = null;
      simulatorDamRef.current = null;
      sectionCap.dispose();
      sky.dispose();
      weatherFx.dispose();
      marker.dispose();
      transectVisual.dispose();
      etLayer.dispose();
      etLayerRef.current = null;
      bankErosion.dispose();
      bankErosionRef.current = null;
      renderer.dispose();
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [data, siltData, waterDepthData, vegetationData, osmData, chainageData, kmlTributaries, kmlLiveWater]);

  // Handle Layer Updates
  useEffect(() => {
    terrainRef.current?.updateExaggeration(verticalExaggeration);
    waterRef.current?.updateExaggeration(verticalExaggeration);
    damRef.current?.updateExaggeration(verticalExaggeration);
    contoursRef.current?.updateExaggeration(verticalExaggeration);
    sedimentRef.current?.updateExaggeration(verticalExaggeration);
    siltRef.current?.updateExaggeration(verticalExaggeration);
    permanentWaterRef.current?.updateExaggeration(verticalExaggeration);
    vegetationRef.current?.setVerticalExaggeration(verticalExaggeration);
    osmRef.current?.setVerticalExaggeration(verticalExaggeration);
    chainageRef.current?.setVerticalExaggeration(verticalExaggeration);
    hydroRef.current?.setVerticalExaggeration(verticalExaggeration);
    kmlTribRef.current?.setVerticalExaggeration(verticalExaggeration);
    kmlLiveWaterRef.current?.setVerticalExaggeration(verticalExaggeration);
    if (permanentWaterRef.current && kmlLiveWaterRef.current) {
      kmlLiveWaterRef.current.alignToLiveWater(permanentWaterRef.current);
    }
    const wr = waterRefOf(data);
    const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    simulatorDamRef.current?.place(data, verticalExaggeration, wr, bx, osmData?.outlets);
  }, [verticalExaggeration, data, waterLevel, basinExaggeration, osmData]);

  useEffect(() => {
    const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    const wr = waterRefOf(data);
    terrainRef.current?.setBasinExaggeration(bx);
    waterRef.current?.setBasinExaggeration(bx);
    damRef.current?.setBasinExaggeration(bx);
    siltRef.current?.setBasinExaggeration?.(bx);
    permanentWaterRef.current?.setSceneTransform({
      verticalExaggeration,
      waterRefLevel: wr,
      basinExaggeration: bx
    });
    osmRef.current?.setBasinExaggeration(bx);
    chainageRef.current?.setBasinExaggeration(bx);
    hydroRef.current?.setBasinExaggeration(bx);
    kmlTribRef.current?.setBasinExaggeration(bx);
    etLayerRef.current?.setSceneTransform({
      verticalExaggeration,
      waterRefLevel: wr,
      basinExaggeration: bx,
      waterLevelM: waterLevel,
      terrain: terrainRef.current
    });
    kmlLiveWaterRef.current?.setBasinExaggeration(bx);
    if (permanentWaterRef.current && kmlLiveWaterRef.current) {
      kmlLiveWaterRef.current.alignToLiveWater(permanentWaterRef.current);
    }
    vegetationRef.current?.setBasinExaggeration(bx);
    simulatorDamRef.current?.place(data, verticalExaggeration, wr, bx, osmData?.outlets);
    if (controlsRef.current) {
      const home = framedHome(data, verticalExaggeration, wr, bx);
      if (home) controlsRef.current.maxDistance = home.maxDistance;
    }
  }, [basinExaggeration, data, verticalExaggeration, waterLevel, osmData]);

  useEffect(() => {
    const layer = chainageRef.current;
    if (!layer || followChainageM == null) return;
    layer.setCursor(followChainageM, followChainageLabel);
    if (introHold || !introDoneRef.current) return;
    const mChanged = lastFollowCamMRef.current !== followChainageM;
    lastFollowCamMRef.current = followChainageM;
    if (viewCamLockRef.current && !mChanged) return;
    if (mChanged) viewCamLockRef.current = false;
    const pose = layer.cameraPose(followChainageM);
    if (pose) {
      chainageFollowRef.current = pose;
      if (cameraTransitionRef.current) cameraTransitionRef.current.isTransitioning = false;
      if (controlsRef.current) controlsRef.current.autoRotate = false;
    }
  }, [followChainageM, followChainageLabel, introHold]);

  useEffect(() => {
    hydroRef.current?.setTributariesVisible(tributariesVisible);
  }, [tributariesVisible]);

  useEffect(() => {
    const wr = waterRefOf(data);
    const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    const layer = etLayerRef.current;
    if (!layer) return;
    layer.setSceneTransform({
      verticalExaggeration,
      waterRefLevel: wr,
      basinExaggeration: bx,
      waterLevelM: waterLevel,
      terrain: terrainRef.current
    });
    layer.setPayload(etPayload ?? null);
    layer.setVariable(etVariable);
    layer.setSelected(etSelectedId ?? null);
    layer.setFullValues(etFullValues);
    layer.setCellsVisible(etVisible);
    layer.setPolygonsVisible(etPolygonsVisible);
    layer.setPointsVisible(etPointsVisible);
  }, [etPayload, etVisible, etPolygonsVisible, etPointsVisible, etVariable, etSelectedId, etFullValues, verticalExaggeration, basinExaggeration, data, waterLevel]);

  useEffect(() => {
    const layer = bankErosionRef.current;
    if (!layer) return;
    layer.setSceneTransform({
      verticalExaggeration,
      waterRefLevel: waterRefOf(data),
      basinExaggeration: basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null,
      waterLevelM: waterLevel
    });
    layer.setPayload(bankErosionPayload ?? null);
    layer.setVisible(bankErosionVisible && !!bankErosionPayload);
  }, [bankErosionPayload, bankErosionVisible, verticalExaggeration, basinExaggeration, data, waterLevel]);

  useEffect(() => {
    kmlTribRef.current?.setVisible(kmlTributariesVisible);
  }, [kmlTributariesVisible]);

  useEffect(() => {
    kmlTribRef.current?.setFlows(streamFlows, waterLevel);
  }, [streamFlows, waterLevel]);

  useEffect(() => {
    kmlLiveWaterRef.current?.setVisible(kmlLiveWaterVisible);
    kmlLiveWaterRef.current?.setOpacity(siltVisible ? 0.32 : 0.88);
  }, [kmlLiveWaterVisible, siltVisible]);

  useEffect(() => {
    hydroRef.current?.setOutletsVisible(outletsVisible);
  }, [outletsVisible]);

  useEffect(() => {
    const hydro = hydroRef.current;
    const spillQ = Object.values(spillwayDischarge ?? {}).reduce((s, g) => s + g.q_m3s, 0);
    const riverId = osmData?.outlets?.find((o) => o.kind === 'river_outlet')?.id;
    const applied = new Set<string>();
    for (const [id, q] of Object.entries(outletDischarge ?? {})) {
      const extra = id === riverId ? spillQ : 0;
      hydro?.setDischarge(id, q + extra);
      applied.add(id);
    }
    if (hydro && riverId && !applied.has(riverId)) hydro.setDischarge(riverId, spillQ);
    spillwayRef.current?.setDischarges(spillwayDischarge ?? {});
    simulatorDamRef.current?.setHydraulicOverrides(spillwayDischarge ?? {});
    const dam = damRef.current;
    if (dam && spillwayDischarge) {
      for (const bay of dam.getSpillwayBays()) {
        const opening = spillwayDischarge[bay.id]?.opening_m ?? 0;
        const pct = bay.travel_m > 0 ? (opening / bay.travel_m) * 100 : 0;
        dam.setGateOpeningPct(bay.id, pct);
      }
    }
  }, [outletDischarge, spillwayDischarge, osmData]);

  const cutaway = waterMode === 'cutaway' && !waterDepthData;
  useEffect(() => {
    vegetationRef.current?.setVisible(treesVisible && !cutaway);
  }, [treesVisible, cutaway, vegetationData]);

  useEffect(() => {
    osmRef.current?.setVisible(osmVisible && !cutaway);
  }, [osmVisible, cutaway, osmData]);

  useEffect(() => {
    permanentWaterRef.current?.setVisible(permanentWaterVisible);
    permanentWaterRef.current?.setOpacity(permanentWaterOpacity);
    // Shade the (carved) bed as water while the satellite water is shown
    terrainRef.current?.setBedWaterTint(
      waterDepthData && permanentWaterVisible
        ? (x, z) => {
            if (hudLayout === 'pimpalgaon') {
              const s = sampleBedAt(data, x, z);
              if (
                s.e != null &&
                s.e < permanentWaterLevel &&
                (s.inTank || sampleWaterWetness(waterDepthData, x, z) > 0)
              ) {
                return 1;
              }
            }
            return sampleWaterWetness(waterDepthData, x, z);
          }
        : null
    );
  }, [permanentWaterVisible, permanentWaterOpacity, waterDepthData, hudLayout, data, permanentWaterLevel]);

  useEffect(() => {
    siltRef.current?.setVisible(siltVisible);
  }, [siltVisible]);

  useEffect(() => {
    siltRef.current?.setActiveMonth(siltMonth);
  }, [siltMonth]);

  useEffect(() => {
    siltRef.current?.setVisualMode(siltVisualMode);
  }, [siltVisualMode]);

  useEffect(() => {
    siltRef.current?.setOpacity(siltOpacity);
  }, [siltOpacity]);

  useEffect(() => {
    siltRef.current?.setThicknessMultiplier(siltThicknessMultiplier);
  }, [siltThicknessMultiplier]);

  useEffect(() => {
    damRef.current?.setVisible(damVisible);
    simulatorDamRef.current?.setVisible(damVisible);
  }, [damVisible]);

  useEffect(() => {
    // Move only the water plane. Terrain / dam stay on a fixed hinge so WRD level
    // changes are visible in 3D and do not rebuild the whole basin.
    waterRef.current?.setWaterLevel(waterLevel);
    liveDrawRef.current?.setState({
      waterLevel,
      liveMcm: liveDrawMcm ?? 0,
      toFillMcm: liveDrawToFillMcm ?? 0,
      livePercent: liveFillPercent,
      depthM: liveDepthM,
      depthSource: liveDepthSource,
      observedAt: liveObservedAt,
      mddl_m: liveMddlM ?? data.baseline_specs.mddl_m,
      frl_m: liveFrlM ?? data.baseline_specs.frl_m,
      deepestBed_m: data.baseline_specs.deepestBedLevel_m ?? data.baseline_specs.mddl_m,
      verticalExaggeration,
      waterRefLevel: waterRefOf(data),
      basinExaggeration: basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null
    });
    const wr = waterRefOf(data);
    chainageRef.current?.setWaterLevel(waterLevel, wr);
  }, [
    waterLevel,
    data,
    liveDrawMcm,
    liveDrawToFillMcm,
    liveFillPercent,
    liveDepthM,
    liveDepthSource,
    liveObservedAt,
    liveMddlM,
    liveFrlM,
    verticalExaggeration,
    basinExaggeration
  ]);

  // Basin Depth view (sites without the satellite water-depth layer): see-through water and the
  // bed coloured by each vertex's own depth below the current water level.
  const waterModesAvailable = !waterDepthData;
  const basinDepthMode = waterModesAvailable && (waterMode === 'depth' || waterMode === 'cutaway');
  useEffect(() => {
    setWaterMode(waterDepthData ? 'normal' : 'depth');
  }, [data, waterDepthData]);
  useEffect(() => {
    damRef.current?.setHeightMarkersVisible(activePreset === 'dam');
  }, [activePreset, data, verticalExaggeration]);
  const [depthLegendMax, setDepthLegendMax] = useState(0);
  useEffect(() => {
    terrainRef.current?.setDepthColoring(basinDepthMode ? waterLevel : null);
    terrainRef.current?.setTerrainSeeThrough(cutaway);
    waterRef.current?.setViewMode(!waterModesAvailable || waterMode === 'normal' ? 'normal'
      : waterMode === 'transparent' ? 'transparent' : waterMode === 'depth' ? 'basin' : 'hidden');
    setDepthLegendMax(basinDepthMode ? terrainRef.current?.depthColorRangeM() ?? 0 : 0);
  }, [basinDepthMode, cutaway, waterMode, waterModesAvailable, waterLevel, data]);

  useEffect(() => {
    permanentWaterRef.current?.setWaterLevel(permanentWaterLevel);
    kmlLiveWaterRef.current?.setWaterLevel(permanentWaterLevel);
    if (permanentWaterRef.current && kmlLiveWaterRef.current) {
      kmlLiveWaterRef.current.alignToLiveWater(permanentWaterRef.current);
    }
  }, [permanentWaterLevel]);

  useEffect(() => {
    permanentWaterRef.current?.setTargetAreaHa(
      hudLayout === 'pimpalgaon' ? permanentWaterAreaHa : null
    );
    if (permanentWaterRef.current && kmlLiveWaterRef.current) {
      kmlLiveWaterRef.current.alignToLiveWater(permanentWaterRef.current);
    }
  }, [permanentWaterAreaHa, hudLayout]);

  useEffect(() => {
    permanentWaterRef.current?.setDepthScale(permanentWaterDepthScale);
    siltRef.current?.setDepthScale(permanentWaterDepthScale);
  }, [permanentWaterDepthScale]);

  // Visual-only underwater DTM stretch (Pimpalgaon / non-satellite sites): move bed mesh vertices
  // downward while leaving JSON/engineering elevations and point inspection on actual MSL.
  useEffect(() => {
    if (waterDepthData) return;
    const ref = waterLevel;
    terrainRef.current?.setUnderwaterDepthScale(basinDepthVisualScale, ref);
    const visualBed =
      basinDepthVisualScale > 1
        ? (x: number, z: number, baseElev: number) => {
            if (baseElev >= ref) return baseElev;
            return ref - basinDepthVisualScale * (ref - baseElev);
          }
        : null;
    siltRef.current?.setBedElevationFn(visualBed);
    damRef.current?.setVisualGround(
      basinDepthVisualScale > 1
        ? (x, z) => terrainRef.current?.sampleVisualSurfaceElevation(x, z) ?? null
        : null
    );
  }, [basinDepthVisualScale, waterLevel, waterDepthData, data, verticalExaggeration]);

  // Lower the reservoir bed to the satellite water bottom (Chapoli).
  // Pimpalgaon keeps the hybrid basin-exaggeration bed — satellite depth paints the water body only.
  useEffect(() => {
    const baseline = data.live_telemetry?.reportedLevel_m ?? data.baseline_specs?.frl_m ?? 38.25;
    const useSatelliteCarve = !!waterDepthData && (basinExaggeration == null);
    const carve = useSatelliteCarve
      ? (x: number, z: number, baseElev: number) =>
          carveBedToWaterBottom(waterDepthData!, x, z, baseElev, baseline, permanentWaterDepthScale)
      : null;
    terrainRef.current?.setBedCarve(carve);
    // Cap deposits at the operating water surface so they stay under the lake plane
    siltRef.current?.setCapLevel(permanentWaterLevel ?? baseline);
    if (useSatelliteCarve) siltRef.current?.setBedElevationFn(carve);
  }, [waterDepthData, data, permanentWaterDepthScale, permanentWaterLevel, basinExaggeration]);

  // Satellite cell walls read as hanging bars in the 30× basin — keep them off.
  useEffect(() => {
    permanentWaterRef.current?.setBodyVisible(false);
  }, [siltVisible, waterDepthData, permanentWaterVisible, hudLayout]);

  useEffect(() => {
    waterRef.current?.setVisible(waterVisible);
    waterRef.current?.setOpacity(waterOpacity);
  }, [waterVisible, waterOpacity]);

  useEffect(() => {
    terrainRef.current?.setTerrainVisible(true);
    terrainRef.current?.setBedVisible(bedVisible);
    terrainRef.current?.setWireframe(wireframe);
    terrainRef.current?.setHillshade(hillshade);
  }, [terrainVisible, bedVisible, wireframe, hillshade]);

  useEffect(() => {
    terrainRef.current?.setDtmMode(dtmMode);
  }, [dtmMode]);

  useEffect(() => {
    contoursRef.current?.setVisible(contoursVisible);
  }, [contoursVisible]);

  useEffect(() => {
    sedimentRef.current?.setVisible(sedimentVisible);
    sedimentRef.current?.setOpacity(sedimentOpacity);
    sedimentRef.current?.setSampleMode(sampleMode);
  }, [sedimentVisible, sedimentOpacity, sampleMode]);

  // Live sky: current weather (Open-Meteo) + real sun position for the reservoir location.
  // Weather refreshes every 15 min; the sun position is recomputed every minute.
  useEffect(() => {
    const [lon, lat] = geoRef.current.localToWGS84(HOME_CAMERA_TARGET.x, HOME_CAMERA_TARGET.z);
    let weather: LiveWeather | null = null;
    let cancelled = false;

    const applySky = () => {
      if (!weather || !skyRef.current || !sceneRef.current) return;
      const palette = skyPaletteFor(weather, solarPosition(new Date(), lat, lon));
      skyRef.current.apply(palette, solarPosition(new Date(), lat, lon));
      const horizon = new THREE.Color().setRGB(...palette.horizon);
      (sceneRef.current.background as THREE.Color).copy(horizon);
      (sceneRef.current.fog as THREE.FogExp2).color.copy(horizon);
    };
    const refresh = async () => {
      const w = await fetchLiveWeather(lat, lon);
      if (cancelled) return;
      weather = w;
      setLiveWeather(w);
      onWeatherLoaded?.(w);
      weatherFxRef.current?.setWeather(w);
      const drift = weatherFxRef.current?.windVector;
      if (drift) skyRef.current?.setWind(drift.x, drift.y);
      applySky();
    };

    refresh();
    const weatherTimer = window.setInterval(refresh, LIVE_SKY_REFRESH_MS);
    const sunTimer = window.setInterval(applySky, 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(weatherTimer);
      clearInterval(sunTimer);
    };
  }, [data]);

  // Where raindrops land: the satellite water surface when shown, otherwise the (carved) ground
  useEffect(() => {
    const fx = weatherFxRef.current;
    const terrain = terrainRef.current;
    if (!fx || !terrain) return;
    fx.setSurface((x, z) => {
      const datum = verticalDatumOf(data.dem);
      const wr = waterRefOf(data);
      const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
      if (waterDepthData && permanentWaterVisible && sampleWaterDepth(waterDepthData, x, z) !== null) {
        return { y: elevationToSceneY(permanentWaterLevel, verticalExaggeration, datum, wr, bx), water: true };
      }
      const elev = terrain.sampleVisualSurfaceElevation(x, z) ?? terrain.sampleSurfaceElevation(x, z);
      return elev === null ? null : { y: elevationToSceneY(elev, verticalExaggeration, datum, wr, bx), water: false };
    });
  }, [waterDepthData, permanentWaterVisible, permanentWaterLevel, permanentWaterDepthScale,
      basinDepthVisualScale, basinExaggeration, waterLevel, verticalExaggeration, dtmMode]);

  // Filled cross-section face (earth / silt band / water) on the clipping plane.
  // Declared after the layer effects so it samples their updated state.
  useEffect(() => {
    const cap = sectionCapRef.current;
    if (!cap || !terrainRef.current) return;
    if (sectionCutX === null) {
      cap.clear();
      return;
    }
    const wr = waterRefOf(data);
    cap.build({
      cutX: sectionCutX,
      verticalExaggeration,
      terrain: terrainRef.current,
      silt: siltRef.current,
      waterDepthData,
      waterVisible: permanentWaterVisible || (!waterDepthData && waterVisible),
      waterLevel: waterDepthData ? permanentWaterLevel : waterLevel,
      verticalDatum: verticalDatumOf(data.dem),
      waterRefLevel: wr,
      basinExaggeration: basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null
    });
  }, [sectionCutX, verticalExaggeration, siltVisible, siltMonth, siltVisualMode, siltThicknessMultiplier,
      permanentWaterVisible, permanentWaterLevel, permanentWaterDepthScale, waterDepthData, dtmMode,
      basinDepthVisualScale, basinExaggeration, waterLevel, waterVisible]);

  // Section cut clipping plane
  useEffect(() => {
    if (!rendererRef.current) return;
    if (sectionCutX !== null) {
      const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), -sectionCutX);
      rendererRef.current.clippingPlanes = [plane];
    } else {
      rendererRef.current.clippingPlanes = [];
    }
  }, [sectionCutX]);

  // Update Transect Visual Line when transect points change
  useEffect(() => {
    if (!transectVisualRef.current) return;
    if (transectPoints) {
      const { elevation: elevStart } = engineRef.current.getPresentBedElevation(transectPoints.start[0], transectPoints.start[1]);
      const { elevation: elevEnd } = engineRef.current.getPresentBedElevation(transectPoints.end[0], transectPoints.end[1]);
      transectVisualRef.current.setPoints(
        transectPoints.start,
        transectPoints.end,
        elevStart ?? 35,
        elevEnd ?? 35,
        verticalExaggeration,
        verticalDatumOf(data.dem)
      );
    } else {
      transectVisualRef.current.hide();
    }
  }, [transectPoints, verticalExaggeration]);

  // Satellite water plane is bbox-sized; only count hits on its non-transparent water pixels
  const pointerDownAtRef = useRef<{ x: number; y: number } | null>(null);
  const pickRoots = useCallback((): THREE.Object3D[] => {
    const roots: THREE.Object3D[] = [];
    if (terrainRef.current) roots.push(terrainRef.current.group);
    if (waterRef.current) roots.push(waterRef.current.group);
    if (damRef.current) roots.push(damRef.current.group);
    if (simulatorDamRef.current) roots.push(simulatorDamRef.current.group);
    if (siltRef.current) roots.push(siltRef.current.group);
    if (permanentWaterRef.current) roots.push(permanentWaterRef.current.group);
    return roots;
  }, []);

  const isPickable = useCallback((hit: THREE.Intersection) => {
    const ud = hit.object.userData;
    if (ud?.isPermanentWater) {
      return !!waterDepthData && !!permanentWaterRef.current?.group.visible
        && sampleWaterDepth(waterDepthData, hit.point.x, hit.point.z) !== null;
    }
    return ud?.isTerrain || ud?.isWater || ud?.isDam || ud?.isSiltLayer;
  }, [waterDepthData]);

  // Click Raycaster: Point Inspection & Interactive Transect Drawing
  const handleCanvasClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current || !cameraRef.current || !sceneRef.current) return;
    // A click that ends a camera drag is not a pick: skip the raycast (and the inspector) for it
    const down = pointerDownAtRef.current;
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > DRAG_CLICK_TOLERANCE_PX) return;
    const rect = containerRef.current.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, cameraRef.current);

    // With a day's streams on show, a click on one flies to it, as clicking it on the map does
    if (streamFlowsRef.current) {
      const stream = kmlTribRef.current?.pick(raycaster);
      if (stream) {
        // The choice goes to the app, which shows its figures and sends it back here to fly to
        onStreamPick?.(stream.id);
        return;
      }
    }

    if (etVisible && etLayerRef.current) {
      const etCell = etLayerRef.current.pick(raycaster);
      if (etCell) {
        onEtCellPick?.(etCell, event.clientX, event.clientY);
        return;
      }
    }

    // Intersect with terrain, water surface, dam structure, or silt layer
    const roots = pickRoots();
    const intersects = intersectVisible(raycaster, roots.length ? roots : sceneRef.current.children);
    const bedHit = cutaway ? intersects.find((hit) => hit.object.userData?.surface === 'bed') : undefined;
    const validHit = bedHit ?? (siltVisible
      ? intersects.find(hit => hit.object.userData?.isSiltLayer) || intersects.find(isPickable)
      : intersects.find(isPickable));

    if (validHit) {
      const hitPt = validHit.point;
      const localX = hitPt.x;
      const localZ = hitPt.z;

      // Preserve the actual clicked surface elevation for dam geometry while
      // continuing through the same coordinate-based inspection pipeline.
      const clickedDam = Boolean(validHit.object.userData?.isDam);
      // Pimpalgaon: clicking the dam (earthfill or gated section) opens the gate operations view
      if (
        hudLayout === 'pimpalgaon' &&
        clickedDam &&
        validHit.object.userData?.component !== 'downstream_toe_ground' &&
        activeTool !== 'transect' &&
        activeTool !== 'measure' &&
        activePresetRef.current !== 'dam' &&
        simulatorDamRef.current?.getFrame()
      ) {
        setDamViewRef.current();
        return;
      }
      const datum = verticalDatumOf(data.dem);
      const clickedSurfaceElevation = sceneYToElevation(
        hitPt.y,
        verticalExaggeration,
        datum,
        waterRefOf(data),
        basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null
      );

      // Handle Transect Drawing tool
      if (activeTool === 'transect') {
        if (!transectClickState.current.firstPoint) {
          transectClickState.current.firstPoint = [localX, localZ];
          // Temporarily show beacon A
          markerRef.current?.setPosition(localX, hitPt.y, localZ, null, verticalExaggeration);
        } else {
          const ptA = transectClickState.current.firstPoint;
          const ptB: [number, number] = [localX, localZ];
          transectClickState.current.firstPoint = null;
          markerRef.current?.hide();
          onTransectDrawn?.(ptA, ptB);
        }
        return;
      }

      // Point Inspection Tool & Measurement
      const [easting, northing] = geoRef.current.localToUTM(localX, localZ);
      const [lon, lat] = geoRef.current.localToWGS84(localX, localZ);
      const { elevation: presBedElev, isValid } = engineRef.current.getPresentBedElevation(localX, localZ);
      const inTank = engineRef.current.isInsideTank(localX, localZ);
      const origBedElev = isValid && presBedElev !== null ? engineRef.current.getOriginalBedElevation(localX, localZ, sampleMode) : null;

      const isSubmerged = inTank && isValid && presBedElev !== null && presBedElev < waterLevel;

      // Sites built from open DEMs record where each cell's elevation comes from
      const c0 = data.cells[0];
      const cellCol = Math.round((localX - c0.localX) / data.dem.dx);
      const cellRow = Math.round((localZ - c0.localZ) / data.dem.dy);
      const cellProv = cellCol >= 0 && cellCol < data.dem.width && cellRow >= 0 && cellRow < data.dem.height
        ? data.cells[cellRow * data.dem.width + cellCol]?.provenance
        : undefined;
      const CELL_NOTES: Partial<Record<DataProvenance, string>> = {
        MODELLED: 'Modelled bed under the historic water surface; scaled to gross storage at FRL',
        DERIVED: 'Ground on the bank between historic and present water lines',
        INTERPOLATED: 'Shore band interpolated between the bank and the bed',
        OBSERVED: 'Bare-earth terrain'
      };
      const waterDepth = isSubmerged && presBedElev !== null
        ? Math.round((waterLevel - presBedElev) * 100) / 100 
        : 0;

      let sedimentThickness: number | null = null;
      let provenance: DataProvenance = isValid ? 'OBSERVED' : 'UNAVAILABLE';
      let qualityNote = isValid ? 'Valid survey elevation sample' : 'Outside survey bounds / NoData cell';

      // Sentinel-2 Silt Classification & Volume sampling
      let siltClass: 'Low' | 'Moderate' | 'High' | 'Very High' | undefined = undefined;
      let siltClassColor: string | undefined = undefined;
      let siltTextureU: number | undefined = undefined;
      let siltTextureV: number | undefined = undefined;
      let siltVolumeScore: number | undefined = undefined;
      let siltThicknessM: number | undefined = undefined;
      let siltMonthName: string | undefined = undefined;

      if (siltData && inTank) {
        const monthRecord = siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth];
        siltMonthName = monthRecord.name;
        const bbox = siltData.bbox.local;
        if (localX >= bbox.minX && localX <= bbox.maxX && localZ >= bbox.minZ && localZ <= bbox.maxZ) {
          const u = (localX - bbox.minX) / bbox.width;
          const v = (localZ - bbox.minZ) / bbox.depth;
          const hitUv = validHit.object.userData?.isSiltLayer ? validHit.uv : undefined;
          const textureU = hitUv ? hitUv.x : u;
          const textureV = hitUv ? 1 - hitUv.y : v;
          siltTextureU = textureU;
          siltTextureV = textureV;
          const col = Math.min(monthRecord.gridDimensions.width - 1, Math.max(0, Math.floor(u * monthRecord.gridDimensions.width)));
          const row = Math.min(monthRecord.gridDimensions.height - 1, Math.max(0, Math.floor(v * monthRecord.gridDimensions.height)));
          const raster = monthRecord.classificationPixelGrid;
          const pixelCol = raster ? Math.min(raster.width - 1, Math.max(0, Math.floor(textureU * raster.width))) : col;
          const pixelRow = raster ? Math.min(raster.height - 1, Math.max(0, Math.floor(textureV * raster.height))) : row;
          const pixelClass = raster ? Number(raster.values[pixelRow * raster.width + pixelCol]) : undefined;
          const classVal = pixelClass ?? monthRecord.classGrid[row]?.[col] ?? 0;
          const thickVal = monthRecord.thicknessGrid[row]?.[col] ?? 0;

          if (classVal > 0) {
            const classMap: Record<number, { name: 'Low' | 'Moderate' | 'High' | 'Very High'; color: string }> = {
              1: { name: 'Low', color: '#22c55e' },
              2: { name: 'Moderate', color: '#eab308' },
              3: { name: 'High', color: '#f97316' },
              4: { name: 'Very High', color: '#ef4444' }
            };
            siltClass = classMap[classVal]?.name;
            siltClassColor = classMap[classVal]?.color;
            siltVolumeScore = Math.round(thickVal * 100 * 100) / 100;
            siltThicknessM = Math.round(thickVal * 100) / 100;
          }
        }
      }

      // Sample the updated raster by location, regardless of which overlapping 3D
      // surface won the raycast (terrain, carved bed, or permanent-water mesh).
      const satelliteDepth = waterDepthData
        ? sampleWaterDepth(waterDepthData, localX, localZ)
        : null;

      if (siltVisible && siltClass) {
        sedimentThickness = siltThicknessM ?? null;
        provenance = siltData?.provenance ?? 'OBSERVED';
        qualityNote = siltData?.provider
          ? `${siltData.provider} Sentinel-2 silt (${siltMonthName}): ${siltClass} class, ${siltVolumeScore?.toFixed(1)} m³/100m² pixel volume score (relative index, 1 m assumed layer)`
          : `Observed Sentinel-2 Silt (${siltMonthName}): ${siltClass} Class, ${siltVolumeScore?.toFixed(1)} m³/100m² pixel volume score`;
      } else if (satelliteDepth !== null && waterDepthData) {
        provenance = 'OBSERVED';
        qualityNote = '';
      } else if (!isSubmerged) {
        // Point is on dry ground above current waterline or outside reservoir
        sedimentThickness = null;
        if (cellProv) provenance = cellProv;
        qualityNote = (inTank
          ? 'Dry shoreline ground above current water level (no underwater sediment deposit)'
          : 'Dry surrounding terrain outside reservoir boundary') + (cellProv ? ` · ${CELL_NOTES[cellProv] ?? cellProv}` : '');
      } else if (sampleMode && origBedElev !== null && presBedElev !== null && origBedElev < presBedElev) {
        sedimentThickness = Math.round((presBedElev - origBedElev) * 100) / 100;
        provenance = 'SIMULATED';
        qualityNote = 'Simulated sedimentation deposit against modeled pre-impoundment thalweg';
      } else if (cellProv) {
        sedimentThickness = null;
        provenance = cellProv;
        qualityNote = CELL_NOTES[cellProv] ?? cellProv;
      } else {
        sedimentThickness = null;
        provenance = 'OBSERVED';
        qualityNote = 'Survey Bathymetry DTM Bed Level';
      }

      // Update 3D Marker: only draw vertical caliper if submerged with sediment thickness and silt is ON
      const markerElev = clickedDam || validHit.object.userData?.isSiltLayer
        ? clickedSurfaceElevation
        : (presBedElev ?? (verticalDatumOf(data.dem) === 0 ? 34 : data.baseline_specs.frl_m));
      markerRef.current?.setPosition(
        localX,
        elevationToSceneY(
          markerElev,
          verticalExaggeration,
          verticalDatumOf(data.dem),
          waterRefOf(data),
          basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null
        ),
        localZ,
        isSubmerged && sedimentThickness !== null && siltVisible ? origBedElev : null,
        verticalExaggeration
      );

      const inspection: InspectionResult = {
        x: localX,
        z: localZ,
        easting: Math.round(easting * 10) / 10,
        northing: Math.round(northing * 10) / 10,
        lon: Number(lon.toFixed(6)),
        lat: Number(lat.toFixed(6)),
        elevation: clickedDam ? Math.round(clickedSurfaceElevation * 100) / 100 : presBedElev,
        waterLevel,
        waterDepth: satelliteDepth !== null ? Math.round(satelliteDepth * 100) / 100 : waterDepth,
        waterDepthSource: satelliteDepth !== null ? 'satellite-relative' : 'level-to-bed',
        originalBedElev: isSubmerged ? origBedElev : null,
        sedimentThickness,
        inTank,
        provenance,
        qualityNote,
        siltClass,
        siltClassColor,
        siltTextureU,
        siltTextureV,
        siltVolumeScore,
        siltVolumeM3: siltThicknessM !== undefined && siltData
          ? Math.round(siltThicknessM * (siltData.bbox.local.width / (siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth]).gridDimensions.width) * (siltData.bbox.local.depth / (siltData.months[siltMonth] || siltData.months[siltData.activeDefaultMonth]).gridDimensions.height) * 100) / 100
          : undefined,
        siltThicknessM,
        siltMonthName
      };

      onPointInspected(inspection);
    }
  }, [activeTool, waterLevel, verticalExaggeration, sampleMode, siltVisible, onPointInspected, onTransectDrawn, siltData, siltMonth, isPickable, waterDepthData, cutaway, pickRoots, hudLayout, etVisible, onEtCellPick]);

  // Hover Raycaster for Quick Tooltip
  const pickHover = useCallback((clientX: number, clientY: number) => {
    if (pointerBusyRef.current) return;
    if (!containerRef.current || !cameraRef.current || !sceneRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, cameraRef.current);

    const stream = kmlTribRef.current?.pick(raycaster);
    if (stream) {
      kmlTribRef.current?.setHovered(stream.id);
      const [lon, lat] = geoRef.current.localToWGS84(stream.point.x, stream.point.z);
      setHoverInfo({
        x: clientX - rect.left,
        y: clientY - rect.top,
        color: '#38bdf8',
        text: stream.info ?? `${stream.id} · order ${stream.order} · ${(stream.lengthM / 1000).toFixed(2)} km · ${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`
      });
      return;
    }
    kmlTribRef.current?.setHovered(null);

    const erosion = bankErosionRef.current?.pick(raycaster);
    if (erosion) {
      const c = erosion.category;
      setHoverInfo({
        x: clientX - rect.left,
        y: clientY - rect.top,
        color: c.color,
        text: `${c.name} · ${c.erosion_years_range} erosion yrs · ${c.area_ha.toFixed(2)} ha (${c.percent.toFixed(1)}%) | ${erosion.lat.toFixed(4)}°N, ${erosion.lon.toFixed(4)}°E`
      });
      return;
    }

    const roots = pickRoots();
    const intersects = intersectVisible(raycaster, roots.length ? roots : sceneRef.current.children);
    const validHit = intersects.find(isPickable);

    if (validHit) {
      const localX = validHit.point.x;
      const localZ = validHit.point.z;
      const [lon, lat] = geoRef.current.localToWGS84(localX, localZ);

      let tooltipText = '';
      if (validHit.object.userData?.isDam && hudLayout === 'pimpalgaon' && data.dam_geometry) {
        const dg = data.dam_geometry;
        tooltipText = `${dg.name} | Crest ${dg.topOfDam_m.toFixed(2)} m | ${activePresetRef.current === 'dam' ? 'Gate controls open' : 'Click for gate operations'}`;
      } else if (validHit.object.userData?.isDam) {
        const isCrest = validHit.object.userData?.component === 'crest';
        tooltipText = `Chapoli Dam Embankment | Elev: ${isCrest ? '41.00m (Crest Road)' : (validHit.point.y / verticalExaggeration).toFixed(1) + 'm (Slope)'} | 760m Axis`;
      } else if (validHit.object.userData?.isPermanentWater && waterDepthData) {
        const depthM = sampleWaterDepth(waterDepthData, localX, localZ);
        tooltipText = `Depth: ${depthM !== null ? depthM.toFixed(1) + ' m' : '—'} | ${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`;
      } else if (validHit.object.userData?.isSiltLayer) {
        tooltipText = `Sentinel-2 Silt Layer (${siltMonth.toUpperCase()}) | ${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E`;
      } else {
        const { elevation } = engineRef.current.getPresentBedElevation(localX, localZ);
        tooltipText = `${lat.toFixed(4)}°N, ${lon.toFixed(4)}°E | Elev: ${elevation !== null ? elevation.toFixed(1) + 'm' : 'NoData'}`;
      }

      setHoverInfo({
        x: clientX - rect.left,
        y: clientY - rect.top,
        text: tooltipText
      });
    } else {
      setHoverInfo(null);
    }
  }, [isPickable, waterDepthData, siltMonth, verticalExaggeration, pickRoots, hudLayout, data]);

  // Hover tooltip: picking costs a raycast against the terrain mesh, so it runs once the pointer
  // has rested for HOVER_REST_MS rather than on every mouse move, and never during a camera drag.
  const hoverTimerRef = useRef<number | null>(null);
  const handleMouseMove = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    if (pointerBusyRef.current) {
      setHoverInfo(null);
      kmlTribRef.current?.setHovered(null);
      return;
    }
    const { clientX, clientY } = event;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      pickHover(clientX, clientY);
    }, HOVER_REST_MS);
  }, [pickHover]);

  // Smooth View Preset Transitions
  const smoothTransitionTo = useCallback((targetPos: THREE.Vector3, targetLookAt: THREE.Vector3, duration = 1000) => {
    if (!cameraRef.current || !controlsRef.current) return;
    viewCamLockRef.current = true;
    chainageFollowRef.current = null;
    cameraTransitionRef.current = {
      isTransitioning: true,
      startTime: performance.now(),
      duration,
      startPos: cameraRef.current.position.clone(),
      targetPos,
      startLookAt: controlsRef.current.target.clone(),
      targetLookAt
    };
  }, []);

  /** Glide to a stream (or all of them), seen from the south so north stays up as on the map */
  const flyToStream = useCallback((id: string | null) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const box = kmlTribRef.current?.focus(id);
    if (!camera || !controls || !box) return false;
    controls.autoRotate = false;
    camera.up.set(0, 1, 0);
    const centre = box.getCenter(new THREE.Vector3());
    const radius = box.getSize(new THREE.Vector3()).length() / 2;
    // The whole network sits a little high, clear of the stream and layer bars at the bottom
    if (!id) centre.z += radius * 0.14;
    const fit = radius / Math.sin((camera.fov * Math.PI) / 360) / Math.min(1, camera.aspect);
    const distance = Math.min(controls.maxDistance * 0.95, Math.max(450, fit * (id ? 1.05 : 0.95)));
    const from = new THREE.Vector3(0, id ? 0.8 : 0.93, id ? 0.6 : 0.37).normalize().multiplyScalar(distance);
    smoothTransitionTo(centre.clone().add(from), centre, 1800);
    window.setTimeout(() => {
      viewCamLockRef.current = false;
    }, 1900);
    return true;
  }, [smoothTransitionTo]);


  // Fly to the asked stream as soon as the day's streams are drawn
  const flownFor = useRef(0);
  useEffect(() => {
    if (!streamFocus) {
      kmlTribRef.current?.focus(null);
      return;
    }
    if (flownFor.current === streamFocus.at || !streamFlows) return;
    if (flyToStream(streamFocus.id)) flownFor.current = streamFocus.at;
  }, [streamFocus, streamFlows, flyToStream]);

  useEffect(() => {
    if (!etVisible || !etSelectedId || !etFocusAt) return;
    const layer = etLayerRef.current;
    if (!layer) return;
    let look = layer.worldPosition(etSelectedId);
    if (!look) return;
    let cam: THREE.Vector3;
    if (etFocusZoom === 'out') {
      const overview = layer.overviewPose();
      if (overview) {
        cam = overview.cam;
        look = overview.look;
      } else {
        cam = new THREE.Vector3(look.x, look.y + 920, look.z + 40);
      }
    } else {
      cam = new THREE.Vector3(look.x, look.y + 620, look.z + 28);
    }
    chainageFollowRef.current = null;
    viewCamLockRef.current = true;
    smoothTransitionTo(cam, look, 780);
    const snap = window.setTimeout(() => {
      if (cameraRef.current && controlsRef.current) {
        cameraRef.current.position.copy(cam);
        controlsRef.current.target.copy(look);
        controlsRef.current.update();
      }
    }, 800);
    const unlock = window.setTimeout(() => {
      viewCamLockRef.current = false;
    }, 900);
    return () => {
      window.clearTimeout(snap);
      window.clearTimeout(unlock);
    };
  }, [etFocusAt, etSelectedId, etVisible, etFocusZoom, smoothTransitionTo]);

  useEffect(() => {
    if (hudLayout !== 'pimpalgaon') {
      introDoneRef.current = true;
      return;
    }
    if (introHold) return;
    if (introDoneRef.current) return;

    const holdMs = 1200;
    const flyMs = 3200;
    const hold = window.setTimeout(() => {
      const home = framedHome(
        data,
        verticalExaggeration,
        waterRefOf(data),
        basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null
      );
      if (!home) {
        introDoneRef.current = true;
        return;
      }
      setActivePreset('perspective');
      const pose = pimpalgaonLandingPose(home);
      smoothTransitionTo(pose.position, pose.target, flyMs);
      window.setTimeout(() => {
        introDoneRef.current = true;
        // Preserve the landing view until the user selects a different chainage.
        viewCamLockRef.current = true;
        chainageFollowRef.current = null;
        if (controlsRef.current) controlsRef.current.autoRotate = false;
      }, flyMs + 50);
    }, holdMs);
    return () => window.clearTimeout(hold);
  }, [introHold, hudLayout, smoothTransitionTo, data, verticalExaggeration, basinExaggeration]);

  const setTopView = useCallback(() => {
    // A near-vertical camera needs north as its screen-up axis; world Y is parallel to the view.
    cameraRef.current?.up.set(0, 0, -1);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    if (!home) {
      smoothTransitionTo(new THREE.Vector3(-80, 1400, -9.8), new THREE.Vector3(-80, 32, -10), 1000);
    } else {
      const overview = basinOverviewPose(home);
      smoothTransitionTo(overview.position, overview.target, 1000);
    }
    setActivePreset('top');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration]);

  const setSideView = useCallback(() => {
    cameraRef.current?.up.set(0, 1, 0);
    const dg = data.dam_geometry;
    if (hudLayout === 'pimpalgaon' && dg) {
      const cl = dg.centreline_local;
      const [nx, nz] = cl?.[0] ?? dg.northAbutmentLocal;
      const [sx, sz] = cl?.[cl.length - 1] ?? dg.southAbutmentLocal;
      let mx = (nx + sx) / 2;
      let mz = (nz + sz) / 2;
      if (cl && cl.length >= 3) {
        mx = cl[Math.floor(cl.length / 2)][0];
        mz = cl[Math.floor(cl.length / 2)][1];
      }
      const chord = Math.hypot(sx - nx, sz - nz) || 1;
      const ax = (sx - nx) / chord;
      const az = (sz - nz) / chord;
      let ux = -az;
      let uz = ax;
      if (ux * -mx + uz * -mz < 0) {
        ux = -ux;
        uz = -uz;
      }
      const dx = -ux;
      const dz = -uz;
      const datum = verticalDatumOf(data.dem);
      const wr = waterRefOf(data);
      const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
      const crestY = elevationToSceneY(dg.topOfDam_m, verticalExaggeration, datum, wr, bx);
      const footing = dg.foundationLevel_m ?? dg.topOfDam_m - dg.structuralHeight_m;
      const fy =
        (crestY + elevationToSceneY(footing, verticalExaggeration, datum, wr, bx, 0)) / 2;
      // Downstream of the dam, dam in the foreground, looking up the lake.
      smoothTransitionTo(
        new THREE.Vector3(
          mx + dx * 780 + ax * 140,
          fy + 310,
          mz + dz * 780 + az * 140
        ),
        new THREE.Vector3(mx + ux * 2100, fy + 24, mz + uz * 2100),
        1200
      );
      setActivePreset('side');
      return;
    }
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    if (!home) {
      smoothTransitionTo(new THREE.Vector3(-1050, 200, 0), new THREE.Vector3(-80, 35, 0), 1000);
    } else {
      const span = home.maxDistance / 2.6;
      smoothTransitionTo(new THREE.Vector3(-span * 0.95, home.target.y + span * 0.12, 0), home.target.clone(), 1000);
    }
    setActivePreset('side');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration, hudLayout]);

  /** Full 360° orbit helper (also used by dam inspection). */
  const stopOrbit = useCallback(() => {
    if (controlsRef.current) controlsRef.current.autoRotate = false;
    setOrbiting(false);
  }, []);
  stopOrbitRef.current = () => setOrbiting(false);

  /** Frame helpers for authentic embankment inspection (scene VE preserved). */
  const damFrame = useCallback(() => {
    const dg = data.dam_geometry;
    if (!dg) return null;
    const cl = dg.centreline_local;
    const [nx, nz] = cl?.[0] ?? dg.northAbutmentLocal;
    const [sx, sz] = cl?.[cl.length - 1] ?? dg.southAbutmentLocal;
    let mx = (nx + sx) / 2;
    let mz = (nz + sz) / 2;
    if (cl && cl.length >= 3) {
      const mid = cl[Math.floor(cl.length / 2)];
      mx = mid[0];
      mz = mid[1];
    }
    const len =
      (dg.centreline_chainage_m && dg.centreline_chainage_m.length
        ? dg.centreline_chainage_m[dg.centreline_chainage_m.length - 1]
        : Math.hypot(sx - nx, sz - nz)) || 1;
    // Chord tangent for camera axes (stable framing even if centreline wiggles)
    const ax = (sx - nx) / (Math.hypot(sx - nx, sz - nz) || 1);
    const az = (sz - nz) / (Math.hypot(sx - nx, sz - nz) || 1);
    // Unit normal: first toward reservoir origin, then flip for downstream
    let ux = -az;
    let uz = ax;
    if (ux * (0 - mx) + uz * (0 - mz) < 0) { ux = -ux; uz = -uz; }
    const dx = -ux;
    const dz = -uz;
    const datum = verticalDatumOf(data.dem);
    const wr = waterRefOf(data);
    const bx = basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null;
    const crestY = elevationToSceneY(dg.topOfDam_m, verticalExaggeration, datum, wr, bx);
    const footing = dg.foundationLevel_m ?? dg.topOfDam_m - dg.structuralHeight_m;
    const footY = elevationToSceneY(footing, verticalExaggeration, datum, wr, bx, 0);
    const fy = (crestY + footY) / 2;
    // ASSUMED slopes × OBSERVED height → expected base half-width for framing thickness
    const baseHalf =
      dg.crestWidth_m / 2 +
      Math.max(dg.upstreamSlope, dg.downstreamSlope) * dg.structuralHeight_m;
    return { mx, mz, len, ax, az, ux, uz, dx, dz, crestY, footY, fy, baseHalf, dg };
  }, [data, verticalExaggeration, waterLevel, basinExaggeration]);

  const setDamInspectionView = useCallback((mode: 'front' | 'upstream' | 'downstream' | 'side' | 'top' | 'orbit') => {
    cameraRef.current?.up.set(0, 1, 0);
    const sim = simulatorDamRef.current?.getFrame();
    if (sim && hudLayout === 'pimpalgaon') {
      // Far enough back for the whole structure; farther still on a tall, narrow screen
      const aspect = cameraRef.current?.aspect ?? 1.6;
      const dist = Math.max(220, sim.scale * 95) * 1.7 * Math.max(1, 1.5 / aspect);
      const { x, z, crestY, dx, dz, ax, az } = sim;
      const fy = crestY - 18;
      const tgt = new THREE.Vector3(x + dx * 12, fy + 6, z + dz * 12);
      let cam: THREE.Vector3;
      switch (mode) {
        case 'front':
        case 'downstream':
          cam = new THREE.Vector3(x + dx * dist, fy + dist * 0.28, z + dz * dist);
          break;
        case 'upstream':
          cam = new THREE.Vector3(x - dx * dist * 0.85, fy + dist * 0.32, z - dz * dist * 0.85);
          break;
        case 'side':
          cam = new THREE.Vector3(x + ax * dist * 0.7 + dx * dist * 0.25, fy + dist * 0.12, z + az * dist * 0.7 + dz * dist * 0.25);
          break;
        case 'top':
          cam = new THREE.Vector3(x + dx * 20, crestY + dist * 0.85, z + dz * 20);
          break;
        default:
          cam = new THREE.Vector3(x + dx * dist * 0.7 + ax * dist * 0.35, fy + dist * 0.34, z + dz * dist * 0.7 + az * dist * 0.35);
          break;
      }
      smoothTransitionTo(cam, tgt, 1100);
      setDamViewMode(mode);
      setActivePreset('dam');
      if (mode === 'orbit') {
        setOrbiting(true);
        window.setTimeout(() => {
          if (controlsRef.current && !cameraTransitionRef.current?.isTransitioning) {
            controlsRef.current.autoRotateSpeed = 1.6;
            controlsRef.current.autoRotate = true;
          }
        }, 1150);
      } else {
        stopOrbit();
      }
      return;
    }
    const f = damFrame();
    if (!f) return;
    const { mx, mz, len, ax, az, ux, uz, dx, dz, crestY, fy, baseHalf } = f;
    // Elevated three-quarter aerial: broad spillway + reservoir + Pushpavati + canal head
    const dist = Math.max(1200, len * 0.65, baseHalf * 12);
    let cam: THREE.Vector3;
    const tgt = new THREE.Vector3(
      mx + dx * baseHalf * 0.55 + ux * 30,
      fy + (crestY - fy) * 0.15,
      mz + dz * baseHalf * 0.55 + uz * 30
    );
    switch (mode) {
      case 'front':
        cam = new THREE.Vector3(mx + dx * dist * 0.95, fy + dist * 0.32, mz + dz * dist * 0.95);
        break;
      case 'upstream':
        cam = new THREE.Vector3(mx + ux * dist * 0.9, fy + dist * 0.3, mz + uz * dist * 0.9);
        break;
      case 'downstream':
        cam = new THREE.Vector3(
          mx + dx * dist * 0.78 + ax * dist * 0.32,
          fy + dist * 0.46,
          mz + dz * dist * 0.78 + az * dist * 0.32
        );
        break;
      case 'side': // profile showing crest width and both slopes
        cam = new THREE.Vector3(
          mx + ax * dist * 0.42 + dx * dist * 0.22,
          fy + dist * 0.16,
          mz + az * dist * 0.42 + dz * dist * 0.22
        );
        break;
      case 'top':
        cam = new THREE.Vector3(mx + dx * dist * 0.08, crestY + dist * 0.72, mz + dz * dist * 0.08);
        break;
      case 'orbit':
      default:
        cam = new THREE.Vector3(
          mx + dx * dist * 0.7 + ax * dist * 0.3,
          fy + dist * 0.34,
          mz + dz * dist * 0.7 + az * dist * 0.3
        );
        break;
    }
    smoothTransitionTo(cam, tgt, 1100);
    setDamViewMode(mode);
    setActivePreset('dam');
    damRef.current?.setHeightMarkersVisible(true);
    if (mode === 'orbit') {
      setOrbiting(true);
      window.setTimeout(() => {
        if (controlsRef.current && !cameraTransitionRef.current?.isTransitioning) {
          controlsRef.current.autoRotateSpeed = 1.6;
          controlsRef.current.autoRotate = true;
        }
      }, 1150);
    } else {
      stopOrbit();
    }
  }, [damFrame, smoothTransitionTo, stopOrbit, hudLayout]);

  /** Default Dam view: canal-head simulator dam + gate panel. */
  const setDamView = useCallback(() => {
    onDamFocus?.();
    setDamInspectionView('downstream');
  }, [setDamInspectionView, onDamFocus]);
  setDamViewRef.current = setDamView;

  const toggle360 = useCallback(() => {
    const controls = controlsRef.current;
    const camera = cameraRef.current;
    if (!controls || !camera) return;
    if (orbiting) { stopOrbit(); return; }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const c of data.cells) {
      if (!c.inTank) continue;
      minX = Math.min(minX, c.localX); maxX = Math.max(maxX, c.localX);
      minZ = Math.min(minZ, c.localZ); maxZ = Math.max(maxZ, c.localZ);
    }
    const dg = data.dam_geometry;
    if (dg) {
      for (const [x, z] of [dg.northAbutmentLocal, dg.southAbutmentLocal]) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
    }
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX, maxZ - minZ);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    const ty = home?.target.y ?? (data.baseline_specs.frl_m - verticalDatumOf(data.dem)) * verticalExaggeration;
    const az = Math.atan2(camera.position.x - cx, camera.position.z - cz);
    const dist = Math.min(span * 0.95, controls.maxDistance * 0.95);
    smoothTransitionTo(
      new THREE.Vector3(cx + Math.sin(az) * dist * 0.88, ty + dist * 0.42, cz + Math.cos(az) * dist * 0.88),
      new THREE.Vector3(cx, ty, cz),
      1000
    );
    setOrbiting(true);
    setActivePreset('perspective');
    window.setTimeout(() => {
      if (controlsRef.current && !cameraTransitionRef.current?.isTransitioning) {
        controlsRef.current.autoRotateSpeed = 1.4; // one turn in ~43 s
        controlsRef.current.autoRotate = true;
      }
    }, 1050);
  }, [orbiting, stopOrbit, data, verticalExaggeration, basinExaggeration, smoothTransitionTo]);

  const setPerspectiveView = useCallback(() => {
    cameraRef.current?.up.set(0, 1, 0);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    smoothTransitionTo(
      home ? home.position.clone() : HOME_CAMERA_POSITION.clone(),
      home ? home.target.clone() : HOME_CAMERA_TARGET.clone(),
      1000
    );
    setActivePreset('perspective');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration]);

  const setLowObliqueView = useCallback(() => {
    cameraRef.current?.up.set(0, 1, 0);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    if (!home) {
      smoothTransitionTo(new THREE.Vector3(-540, 160, -380), new THREE.Vector3(-200, 25, 40), 1000);
    } else {
      // Low oblique cutaway: look across the excavated bowl from shoreline to deepest bed
      const span = home.maxDistance / 3.2;
      smoothTransitionTo(
        new THREE.Vector3(-span * 0.42, home.target.y + Math.max(30, span * 0.08), span * 0.28),
        home.target.clone(),
        1000
      );
    }
    setActivePreset('depth');
    if (!waterDepthData) setWaterMode('cutaway');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration, waterDepthData]);

  const setSectionView = useCallback(() => {
    cameraRef.current?.up.set(0, 1, 0);
    const cut = sectionCutRef.current ?? 0;
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    if (!home) {
      smoothTransitionTo(new THREE.Vector3(cut - 1250, 330, 60), new THREE.Vector3(cut, 40, 0), 1000);
    } else {
      const span = home.maxDistance / 2.6;
      smoothTransitionTo(
        new THREE.Vector3(cut - span * 0.85, home.target.y + span * 0.16, span * 0.04),
        new THREE.Vector3(cut, home.target.y, 0),
        1000
      );
    }
    setActivePreset('side');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration]);

  const resetNorth = useCallback(() => {
    cameraRef.current?.up.set(0, 1, 0);
    const home = framedHome(data, verticalExaggeration, waterRefOf(data), basinExaggeration != null && basinExaggeration > 1 ? basinExaggeration : null);
    smoothTransitionTo(
      home ? home.position.clone() : HOME_CAMERA_POSITION.clone(),
      home ? home.target.clone() : HOME_CAMERA_TARGET.clone(),
      1000
    );
    setActivePreset('perspective');
  }, [smoothTransitionTo, data, verticalExaggeration, basinExaggeration]);

  const zoomIn = useCallback(() => {
    if (!cameraRef.current || !controlsRef.current) return;
    const cam = cameraRef.current;
    const tgt = controlsRef.current.target;
    const dir = new THREE.Vector3().subVectors(tgt, cam.position).normalize();
    const dist = cam.position.distanceTo(tgt);
    const newPos = cam.position.clone().addScaledVector(dir, Math.min(dist * 0.3, 400));
    smoothTransitionTo(newPos, tgt.clone(), 350);
  }, [smoothTransitionTo]);

  const zoomOut = useCallback(() => {
    if (!cameraRef.current || !controlsRef.current) return;
    const cam = cameraRef.current;
    const tgt = controlsRef.current.target;
    const dir = new THREE.Vector3().subVectors(cam.position, tgt).normalize();
    const dist = cam.position.distanceTo(tgt);
    const newPos = cam.position.clone().addScaledVector(dir, Math.min(dist * 0.4, 600));
    smoothTransitionTo(newPos, tgt.clone(), 350);
  }, [smoothTransitionTo]);

  const zoomFit = useCallback(() => {
    setPerspectiveView();
  }, [setPerspectiveView]);

  // Handle external view preset triggers from toolbar
  useEffect(() => {
    if (!viewPresetTrigger) return;
    switch (viewPresetTrigger.preset) {
      case 'perspective':
        setPerspectiveView();
        break;
      case 'top':
        setTopView();
        break;
      case 'depth':
        setLowObliqueView();
        break;
      case 'side':
        setSideView();
        break;
      case 'reset':
        resetNorth();
        break;
      case 'section':
        setSectionView();
        break;
    }
  }, [viewPresetTrigger, setPerspectiveView, setTopView, setLowObliqueView, setSideView, resetNorth, setSectionView]);

  // Pimpalgaon dam view: the gate panel sits on the right (where the drawer opens), so the
  // compass / zoom stack moves left of it. Hidden while a right-hand drawer is open.
  const damPanelOnRight = activePreset === 'dam' && hudLayout === 'pimpalgaon' && simStates.length > 0 && navigationRightOffset <= 100;
  // On narrower screens the gate panel sits at the bottom instead, so the stack stays put
  const navRight = damPanelOnRight && window.innerWidth > 1100 ? 420 : navigationRightOffset;
  const [heightCheckOpen, setHeightCheckOpen] = useState(() => window.innerWidth >= 1500 && window.innerHeight >= 800);

  return (
    <div
      ref={containerRef}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        cursor: activeTool === 'inspect' ? 'crosshair' : activeTool === 'transect' ? 'copy' : 'default'
      }}
      onPointerDown={(e) => { pointerDownAtRef.current = { x: e.clientX, y: e.clientY }; }}
      onClick={handleCanvasClick}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
        setHoverInfo(null);
        kmlTribRef.current?.setHovered(null);
      }}
    >
      {hudLayout === 'pimpalgaon' && !(etVisible && window.innerWidth <= 900) && (
        <KmlRadar
          className="kml-radar-host"
          // Narrow screens stack the layer button and the toggle bar higher
          // The ET point table stands on the right: the radar sits beside it
          style={{ position: 'absolute', right: etVisible ? 'calc(min(292px, 28vw) + 68px)' : navRight + 44, bottom: window.innerWidth > 900 ? 128 : 164, width: 236, zIndex: 15 }}
          getView={() => {
            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return null;
            const [lon, lat] = geoRef.current.localToWGS84(controls.target.x, controls.target.z);
            const [camLon, camLat] = geoRef.current.localToWGS84(camera.position.x, camera.position.z);
            // No level without a real bulletin behind it
            return { lon, lat, camLon, camLat, level: liveObservedAt ? waterLevel : NaN };
          }}
        />
      )}

      {/* 3D Navigation Controls Stack (Compass + Zoom) */}
      <div
        className={`scene-navigation-controls${navigationRightOffset > 100 ? ' drawer-open' : ''}`}
        style={{
          position: 'absolute',
          top: 20,
          right: navRight,
          transition: 'right 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          zIndex: 45
        }}
      >
        <LiveCompass store={cameraRotationStore} onResetNorth={resetNorth} />

        {/* Zoom Controls */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            width: 38,
            background: 'rgba(8, 14, 28, 0.90)',
            borderRadius: 8,
            border: '1px solid rgba(56, 189, 248, 0.25)',
            overflow: 'hidden',
            backdropFilter: 'blur(10px)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.5)'
          }}
        >
          <button
            onClick={(e) => { e.stopPropagation(); zoomIn(); }}
            title="Zoom In"
            style={{
              width: 38,
              height: 32,
              background: 'transparent',
              border: 'none',
              color: '#f8fafc',
              fontSize: 16,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderBottom: '1px solid rgba(255,255,255,0.08)'
            }}
          >
            +
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); zoomOut(); }}
            title="Zoom Out"
            style={{
              width: 38,
              height: 32,
              background: 'transparent',
              border: 'none',
              color: '#f8fafc',
              fontSize: 16,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderBottom: '1px solid rgba(255,255,255,0.08)'
            }}
          >
            −
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); zoomFit(); }}
            title="Fit Entire Reservoir to View"
            style={{
              width: 38,
              height: 32,
              background: 'transparent',
              border: 'none',
              color: 'var(--accent-cyan)',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            ⛶
          </button>
        </div>
      </div>

      {/* Dynamic Metric Scale Bar */}
      <LiveScaleBar store={cameraDistanceStore} />

      {/* Live sky and rain forecast chip (Open-Meteo model) */}
      {liveWeather && (
        <div
          className={hudLayout === 'pimpalgaon' ? 'weather-chip hud-glass' : 'weather-chip'}
          style={{
            position: 'absolute',
            zIndex: 40,
            background: 'rgba(8, 14, 28, 0.85)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: 8,
            padding: '6px 12px',
            fontSize: 11,
            color: 'var(--text-secondary)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            gap: 10
          }}
          title={`Weather at ${data.baseline_specs.reservoirName}`}
        >
          <Thermometer size={18} color="#fbbf24" />
          <span style={{ fontSize: 25, fontWeight: 700, color: '#f8fafc', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>
            {liveWeather.temperatureC !== null ? `${liveWeather.temperatureC.toFixed(1)}°C` : '--°C'}
          </span>
          <span className="weather-details" style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3, minWidth: 0 }}>
            <strong style={{ color: '#e2e8f0' }}>{describeWeather(liveWeather.cloudCover, liveWeather.precipitationMm)}</strong>
            <span>
              <span style={{ color: liveWeather.ok ? '#34d399' : '#fbbf24' }}>●</span>{' '}
              {liveWeather.ok
                ? rainIntensityFor(liveWeather.precipitationMm) === 'none'
                  ? `${liveWeather.cloudCover}% cloud`
                  : `${liveWeather.precipitationMm.toFixed(1)} mm in last 15 min`
                : 'Offline'}
            </span>
            {liveWeather.ok && nextHourEta && liveWeather.nextHourForecast && (
              <span className="weather-next-hour" title={`Next hourly forecast; precipitation probability ${liveWeather.nextHourForecast.probability}%`}>
                {liveWeather.nextHourForecast.amountMm > 0
                  ? <Droplets size={13} />
                  : liveWeather.nextHourForecast.isDay ? <CloudSun size={13} /> : <CloudMoon size={13} />}
                <span>
                  Next hour ({nextHourEta}): {liveWeather.nextHourForecast.amountMm > 0
                    ? `Rain · ${liveWeather.nextHourForecast.amountMm.toFixed(1)} mm (${liveWeather.nextHourForecast.probability}%)`
                    : `${describeForecastSky(liveWeather.nextHourForecast.cloudCover, liveWeather.nextHourForecast.isDay)} · no rain`}
                </span>
              </span>
            )}
          </span>
          {liveWeather.ok && (
            <span
              style={{ display: 'flex', alignItems: 'center', gap: 6, borderLeft: '1px solid rgba(255,255,255,0.12)', paddingLeft: 10 }}
              title={`Wind from ${compassLabel(liveWeather.windDirectionDeg)} (${Math.round(liveWeather.windDirectionDeg)}°); arrow shows where it blows, north up`}
            >
              <Wind size={16} color="#7dd3fc" />
              <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}>
                <strong style={{ color: '#e2e8f0' }}>{liveWeather.windSpeedKmh.toFixed(0)} km/h</strong>
                <span style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                  <ArrowUp size={11} style={{ transform: `rotate(${liveWeather.windDirectionDeg + 180}deg)` }} />
                  from {compassLabel(liveWeather.windDirectionDeg)}
                </span>
              </span>
            </span>
          )}
        </div>
      )}

      {basinDepthMode && depthLegendMax > 0 && (
        <div
          className="depth-legend-panel"
          style={{
            position: 'absolute',
            right: hudLayout === 'pimpalgaon' ? 24 : 84,
            bottom: hudLayout === 'pimpalgaon' ? 88 : 92,
            zIndex: 40,
            width: 250,
            background: 'rgba(8, 14, 28, 0.9)', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: 8,
            padding: '8px 10px', fontSize: 10, color: '#e2e8f0', backdropFilter: 'blur(10px)'
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 5 }}>
            Depth classes below {waterLevel.toFixed(2)} m ({(waterLevel * 3.28084).toFixed(1)} ft)
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 10, rowGap: 2 }}>
            {DEPTH_CLASSES.filter((c) => c.min < depthLegendMax).map((c) => (
              <div key={c.label} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 14, height: 9, background: c.color, border: '1px solid rgba(255,255,255,0.35)', flexShrink: 0 }} />
                <span>{c.label}</span>
              </div>
            ))}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span style={{ width: 14, height: 9, background: DRY_FOOTPRINT_COLOR, flexShrink: 0 }} />
              <span>Dry footprint</span>
            </div>
          </div>
          <div style={{ fontSize: 9, color: '#94a3b8', marginTop: 5 }}>
            Max depth {depthLegendMax.toFixed(1)} m ({(depthLegendMax * 3.28084).toFixed(0)} ft). Click the bed to inspect.
          </div>
        </div>
      )}

      {activePreset === 'dam' && data.dam_geometry ? (
        <div
          className="dam-height-panel"
          style={{
            position: 'absolute',
            left: hudLayout === 'pimpalgaon' ? 16 : 440,
            bottom: hudLayout === 'pimpalgaon' ? 96 : 92,
            zIndex: 41,
            width: hudLayout === 'pimpalgaon' ? 340 : 460,
            maxWidth: hudLayout === 'pimpalgaon' ? 'min(340px, calc(100vw - 32px))' : 'calc(100% - 40px)',
            background: 'rgba(8, 14, 28, 0.92)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: 10,
            padding: hudLayout === 'pimpalgaon' ? '8px 10px' : '10px 12px',
            backdropFilter: 'blur(10px)',
            display: 'flex',
            flexDirection: 'column',
            gap: hudLayout === 'pimpalgaon' ? 6 : 8
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
            {([
              ['front', 'Front elev.'],
              ['upstream', 'Upstream'],
              ['downstream', 'Downstream'],
              ['side', 'Side'],
              ['top', 'Top'],
              ['orbit', '360° dam']
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={(e) => { e.stopPropagation(); setDamInspectionView(id); }}
                title={`Inspect dam — ${label}`}
                style={{
                  padding: '2px 7px', fontSize: 10, fontWeight: 600, borderRadius: 4, border: 'none', cursor: 'pointer',
                  background: damViewMode === id ? 'rgba(56, 189, 248, 0.28)' : 'transparent',
                  color: damViewMode === id ? '#fff' : 'var(--text-secondary)'
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {data.dam_geometry.heightSections?.length ? (
            <>
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setHeightCheckOpen(!heightCheckOpen); }}
                aria-expanded={heightCheckOpen}
                style={{ alignSelf: 'flex-start', padding: '2px 7px', fontSize: 10, fontWeight: 600, borderRadius: 4, border: '1px solid rgba(125, 211, 252, 0.35)', background: 'transparent', color: '#e2e8f0', cursor: 'pointer' }}
              >
                {heightCheckOpen ? 'Hide height check' : 'Show height check'}
              </button>
              {heightCheckOpen ? <DamHeightCheck dam={data.dam_geometry} compact /> : null}
            </>
          ) : null}
          {hudLayout !== 'pimpalgaon' && (
            <div style={{ fontSize: 9.5, color: 'var(--text-muted)', lineHeight: 1.35 }}>
              Axis OSM way 1302226048 · crest width / slopes ASSUMED · spillway DERIVED left bank
              {data.dam_geometry.officialReference
                ? ` · catalogue pin ${data.dam_geometry.officialReference.lat.toFixed(4)}°N, ${data.dam_geometry.officialReference.lon.toFixed(4)}°E is inside the pool (not used for alignment)`
                : ''}
            </div>
          )}
        </div>
      ) : null}

      {damPanelOnRight ? (
        <div
          className="dam-sim-panel-right"
          style={{
            position: 'absolute',
            top: 110,
            right: 64,
            maxHeight: 'calc(100% - 130px)',
            overflowY: 'auto',
            zIndex: 46,
            pointerEvents: 'auto'
          }}
        >
          <DamSimulatorPanel
            states={simStates}
            totalQ={simTotalQ}
            selected={simGate}
            slider={simSlider}
            onSelect={(i) => {
              setSimGate(i);
              setSimSlider(Math.round(simStates[i]?.currentOpening_pct ?? 0));
            }}
            onSlider={(pct) => {
              setSimSlider(pct);
              const gate = simStates[simGate];
              if (gate) {
                simulatorDamRef.current?.setTarget(simGate, pct);
                onSpillwayOpeningChange?.(`spillway_gate_${simGate + 1}`, pct);
              }
            }}
          />
        </div>
      ) : null}

      {/* Viewport Presets Control HUD — below logo + site selector */}
      <div
        className={`view-preset-controls${hudLayout === 'pimpalgaon' ? ' hud-glass' : ''}`}
        style={{
          position: 'absolute',
          top: hudLayout === 'pimpalgaon' ? 168 : 168,
          left: hudLayout === 'pimpalgaon' ? 16 : 20,
          display: 'flex',
          flexWrap: hudLayout === 'pimpalgaon' ? 'wrap' : undefined,
          gap: 4,
          zIndex: 40,
          maxWidth: hudLayout === 'pimpalgaon' ? 'min(520px, calc(100vw - 200px))' : undefined,
          background: 'rgba(8, 14, 28, 0.90)',
          padding: '4px 6px',
          borderRadius: 8,
          border: '1px solid rgba(56, 189, 248, 0.25)',
          backdropFilter: 'blur(12px)',
          boxShadow: '0 4px 18px rgba(0, 0, 0, 0.5)'
        }}
      >
        {[
          { id: 'perspective' as const, label: 'Perspective', action: setPerspectiveView, title: '3D Natural Oblique Perspective View' },
          { id: 'top' as const, label: 'Top Plan', action: setTopView, title: 'Orthogonal Top Plan View (Checking KML Boundary)' },
          { id: 'depth' as const, label: 'Basin Depth', action: setLowObliqueView, title: 'Low Oblique View (Inspecting Basin Depth)' },
          { id: 'side' as const, label: 'Side Profile', action: setSideView, title: 'Side Profile View (Dam Embankment)' },
          ...(data.dam_geometry
            ? [{ id: 'dam' as const, label: 'Dam', action: setDamView, title: 'Inspect the dam and operate its spillway gates' }]
            : [])
        ].map((preset) => {
          const isActive = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              className={isActive ? 'is-active' : undefined}
              aria-pressed={isActive}
              onClick={(e) => { e.stopPropagation(); stopOrbit(); preset.action(); }}
              title={preset.title}
              style={{
                padding: '4px 10px',
                fontSize: 11,
                fontWeight: 600,
                borderRadius: 5,
                border: 'none',
                background: isActive ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' : 'transparent',
                color: isActive ? '#ffffff' : 'var(--text-secondary)',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
            >
              {preset.label}
            </button>
          );
        })}
        <button
          onClick={(e) => { e.stopPropagation(); resetNorth(); }}
          style={{
            padding: '4px 8px',
            fontSize: 11,
            fontWeight: 600,
            borderRadius: 5,
            border: 'none',
            background: 'transparent',
            color: 'var(--accent-cyan)',
            cursor: 'pointer'
          }}
          title="Reset Camera to Default Perspective and True North"
        >
          Reset
        </button>
        {hudLayout !== 'pimpalgaon' && waterModesAvailable && (
          <>
            <button
              onClick={(e) => { e.stopPropagation(); toggle360(); }}
              title="Full 360° orbit around the reservoir and dam (drag or scroll to stop)"
              style={{
                padding: '4px 10px', fontSize: 11, fontWeight: 700, borderRadius: 5, border: 'none', cursor: 'pointer',
                background: orbiting ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' : 'transparent',
                color: orbiting ? '#ffffff' : 'var(--accent-cyan)'
              }}
            >
              360°
            </button>
            <span style={{ width: 1, alignSelf: 'stretch', background: 'rgba(56, 189, 248, 0.25)', margin: '2px 4px' }} />
            <span style={{ fontSize: 10, color: 'var(--text-muted)', alignSelf: 'center', marginRight: 2 }}>Water</span>
            {([
              ['normal', 'Normal', 'Realistic water surface'],
              ['transparent', 'Transparent', 'See-through water over the natural reservoir bed'],
              ['depth', 'Depth', 'Bed coloured by depth classes under a faint water film'],
              ['cutaway', 'Cutaway', 'No water and see-through hills: the whole basin from any side']
            ] as const).map(([mode, label, title]) => (
              <button
                key={mode}
                onClick={(e) => { e.stopPropagation(); setWaterMode(mode); }}
                title={title}
                style={{
                  padding: '4px 9px', fontSize: 11, fontWeight: 600, borderRadius: 5, border: 'none', cursor: 'pointer',
                  background: waterMode === mode ? 'rgba(56, 189, 248, 0.25)' : 'transparent',
                  color: waterMode === mode ? '#ffffff' : 'var(--text-secondary)'
                }}
              >
                {label}
              </button>
            ))}
          </>
        )}
      </div>

      {/* Hover Floating Tooltip */}
      {hoverInfo && (
        <div
          style={{
            position: 'absolute',
            left: hoverInfo.x + 15,
            top: hudLayout === 'pimpalgaon' && hoverInfo.y < 130
              ? hoverInfo.y + 22
              : hoverInfo.y - 10,
            background: 'rgba(6, 11, 23, 0.92)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            borderRadius: 5,
            padding: '4px 8px',
            fontSize: 11,
            fontFamily: 'var(--font-mono)',
            color: '#e2e8f0',
            pointerEvents: 'none',
            zIndex: 60,
            boxShadow: '0 4px 12px rgba(0,0,0,0.6)',
            display: 'flex',
            alignItems: 'center',
            gap: 6
          }}
        >
          {hoverInfo.color ? (
            <span
              style={{
                width: 12,
                height: 12,
                borderRadius: 3,
                background: hoverInfo.color,
                border: '1px solid rgba(255,255,255,0.6)',
                flexShrink: 0
              }}
            />
          ) : null}
          {hoverInfo.text}
        </div>
      )}
    </div>
  );
};

/** Compass that subscribes to the camera azimuth store (re-renders on its own). */
const LiveCompass: React.FC<{ store: ValueStore<number>; onResetNorth: () => void }> = ({ store, onResetNorth }) => (
  <CompassWidget rotationY={useStoreValue(store)} onResetNorth={onResetNorth} />
);

/** Scale bar that subscribes to the camera distance store (re-renders on its own). */
const LiveScaleBar: React.FC<{ store: ValueStore<number> }> = ({ store }) => (
  <ScaleBar cameraDistance={useStoreValue(store)} />
);

/** Raycast only meshes that are actually drawn: hidden layers (silt, permanent water, ...) are skipped. */
function intersectVisible(raycaster: THREE.Raycaster, roots: THREE.Object3D[]): THREE.Intersection[] {
  const meshes: THREE.Object3D[] = [];
  for (const root of roots) {
    root.traverseVisible((o) => {
      if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints) meshes.push(o);
    });
  }
  return raycaster.intersectObjects(meshes, false);
}
