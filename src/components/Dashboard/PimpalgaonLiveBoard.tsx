import React, { useEffect, useMemo, useState } from 'react';
import type { ChapoliData, LiveTelemetry } from '../../types/reservoir';
import type { ChainagePayload } from '../../types/chainage';
import type { ReleaseOutlet } from '../../types/osm';
import {
  buildChainageStations,
  decorateReachStation,
  formatChainage,
  kmStations,
  marginKmBands,
  type ChainageStation
} from '../../utils/chainageProfile';
import {
  fetchBasinClimate,
  fetchBasinClimateHistoric,
  fetchHydroSeries,
  fetchNadiHydroSeries,
  fetchNadiTwinReach,
  fmtClock,
  nadiAtIso,
  HYDRO_WINDOWS,
  PIMPALGAON_RIVER,
  type BasinClimate,
  type GlofasReach,
  type HydroPoint
} from '../../utils/basinLive';
import { PimpalgaonChainageCharts } from './PimpalgaonChainageCharts';
import { PimpalgaonHydrograph } from './PimpalgaonHydrograph';

interface Props {
  loading: boolean;
  waterLevel: number;
  liveTelemetry?: LiveTelemetry;
  storageMCM: number;
  data: ChapoliData;
  chainage: ChainagePayload;
  outlets?: ReleaseOutlet[];
  totalQ: number;
  outletQ: Record<string, number>;
  chainageM: number;
  onChainageChange: (m: number) => void;
}

function n(v: number | null | undefined, d = 2): string {
  return v == null || !Number.isFinite(v) ? '—' : v.toFixed(d);
}

function hourAmpm(hhmm: string): string {
  const h = Number(hhmm.slice(0, 2));
  const m = /^\d{2}:\d{2}/.test(hhmm) ? hhmm.slice(3, 5) : '00';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${h >= 12 ? 'PM' : 'AM'}`;
}

function shiftHalfHour(hhmm: string, dir: -1 | 1): string {
  const h = Number(hhmm.slice(0, 2));
  const m = /^\d{2}:\d{2}/.test(hhmm) ? Number(hhmm.slice(3, 5)) : 0;
  const t = (h * 60 + m + dir * 30 + 24 * 60) % (24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export const PimpalgaonLiveBoard: React.FC<Props> = ({
  loading,
  waterLevel,
  liveTelemetry,
  storageMCM,
  data,
  chainage,
  outlets,
  totalQ,
  outletQ,
  chainageM,
  onChainageChange
}) => {
  const [mode, setMode] = useState<'live' | 'historic'>('live');
  const [histDate, setHistDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [clock, setClock] = useState(fmtClock());
  const [liveReach, setLiveReach] = useState<GlofasReach | null>(null);
  const [histReach, setHistReach] = useState<GlofasReach | null>(null);
  const [liveWx, setLiveWx] = useState<BasinClimate | null>(null);
  const [histWx, setHistWx] = useState<BasinClimate | null>(null);
  const [liveHydro, setLiveHydro] = useState<HydroPoint[]>([]);
  const [histHydro, setHistHydro] = useState<HydroPoint[]>([]);
  const [segKm, setSegKm] = useState(-1);
  const [hydroId, setHydroId] = useState('72h');
  const [histTime, setHistTime] = useState('11:00');
  const [selHydroT, setSelHydroT] = useState<number | null>(null);
  const glofas = mode === 'historic' ? histReach : liveReach;
  const climate = mode === 'historic' ? histWx : liveWx;
  const hydro = mode === 'historic' ? histHydro : liveHydro;
  const lat = data.origin.lat;
  const lon = data.origin.lon;
  const riverLat = PIMPALGAON_RIVER.lat;
  const riverLon = PIMPALGAON_RIVER.lon;
  const step = chainage.step_m || 10;
  const minCh = chainage.points[0]?.chainage_m ?? 0;
  const maxCh = chainage.points[chainage.points.length - 1]?.chainage_m ?? 0;

  useEffect(() => {
    const t = window.setInterval(() => setClock(fmtClock()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const twinAt = mode === 'historic' ? nadiAtIso(histDate, histTime) : undefined;

  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      const nadi = await fetchNadiTwinReach();
      const wx = nadi.climate ?? (await fetchBasinClimate(lat, lon));
      if (cancelled) return;
      if (nadi.ok) setLiveReach(nadi);
      setLiveWx(wx);
    };
    void pull();
    const t = window.setInterval(pull, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [lat, lon]);

  useEffect(() => {
    if (mode !== 'historic') return;
    let cancelled = false;
    const at = nadiAtIso(histDate, histTime);
    const pull = async () => {
      const nadi = await fetchNadiTwinReach({ at });
      const wx =
        nadi.climate ?? (await fetchBasinClimateHistoric(lat, lon, histDate, Number(histTime.slice(0, 2))));
      if (cancelled) return;
      if (nadi.ok) setHistReach(nadi);
      setHistWx(wx);
    };
    void pull();
    return () => {
      cancelled = true;
    };
  }, [mode, histDate, histTime, lat, lon]);

  const hydroWin = HYDRO_WINDOWS.find((w) => w.id === hydroId) ?? HYDRO_WINDOWS[0];

  const riverQ = Math.max(0, glofas?.qNow ?? 0);
  const q24 = glofas?.q24 ?? riverQ;
  const q72 = glofas?.q72 ?? riverQ;
  const peak = glofas?.peak72 ?? Math.max(riverQ, q24, q72);

  const stations = useMemo(() => {
    const along = glofas?.qAlong ?? [];
    const chs = glofas?.chainageM ?? [];
    const poolLevel = glofas?.stageAlong?.[0] ?? waterLevel;
    const raw = buildChainageStations(chainage, data, undefined, 0, {}, riverQ);
    const painted = along.length
      ? raw.map((s, i) => {
          let best = chs.length === raw.length ? Math.min(i, chs.length - 1) : 0;
          if (chs.length !== raw.length) {
            let bd = Infinity;
            for (let k = 0; k < chs.length; k++) {
              const d = Math.abs(chs[k] - s.chainage_m);
              if (d < bd) {
                bd = d;
                best = k;
              }
            }
          }
          const q24i = glofas?.q24Along?.[best];
          const q72i = glofas?.q72Along?.[best];
          const pki = glofas?.peakAlong?.[best];
          const stage = glofas?.stageAlong?.[best];
          const depth = glofas?.depthAlong?.[best];
          const danger = glofas?.dangerAlong?.[best];
          const width = glofas?.widthAlong?.[best];
          const vel = glofas?.velAlong?.[best];
          const margin = glofas?.marginAlong?.[best];
          return decorateReachStation(
            {
              ...s,
              q_m3s: along[best] ?? s.q_m3s,
              stage_m: Number.isFinite(stage) ? stage : undefined,
              depth_m: Number.isFinite(depth) ? depth : undefined,
              danger_m: Number.isFinite(danger) ? danger : undefined,
              bed_m:
                Number.isFinite(stage) && Number.isFinite(depth)
                  ? (stage as number) - (depth as number)
                  : s.bed_m,
              width_m: Number.isFinite(width) ? width : s.width_m,
              velocity_ms: Number.isFinite(vel) ? vel : undefined,
              margin_m: Number.isFinite(margin) ? margin : undefined,
              rain_now_mmh: glofas?.rainAlong?.[best],
              q24_lo: glofas?.q24p10Along?.[best],
              q24_hi: glofas?.q24p90Along?.[best],
              q72_lo: glofas?.q72p10Along?.[best],
              q72_hi: glofas?.q72p90Along?.[best]
            },
            poolLevel,
            data.baseline_specs.frl_m,
            Number.isFinite(q24i) ? (q24i as number) : q24,
            Number.isFinite(q72i) ? (q72i as number) : q72,
            Number.isFinite(pki) ? (pki as number) : peak
          );
        })
      : raw.map((s) => decorateReachStation(s, poolLevel, data.baseline_specs.frl_m, q24, q72, peak));
    return painted;
  }, [chainage, data, glofas, riverQ, waterLevel, q24, q72, peak]);

  const tableRows = useMemo(() => {
    const km = kmStations(stations);
    if (segKm < 0) return km;
    return km.filter((s) => Math.floor(s.chainage_m / 1000) === segKm);
  }, [stations, segKm]);

  const here = useMemo(() => {
    let best = stations[0];
    let bd = Infinity;
    for (const s of stations) {
      const d = Math.abs(s.chainage_m - chainageM);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }, [stations, chainageM]);

  useEffect(() => {
    let cancelled = false;
    const q0 = Math.max(0, glofas?.qNow ?? 0);
    const liveStages = stations.map((s) => s.stage_m).filter((v): v is number => v != null);
    const liveDepths = stations.map((s) => s.depth_m).filter((v): v is number => v != null);
    const meanStage = liveStages.length
      ? liveStages.reduce((a, b) => a + b, 0) / liveStages.length
      : waterLevel;
    const meanDepth = liveDepths.length
      ? liveDepths.reduce((a, b) => a + b, 0) / liveDepths.length
      : 8;
    const chs = glofas?.chainageM ?? [];
    const idxAt = (m: number) => {
      if (!chs.length) return 0;
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < chs.length; i++) {
        const d = Math.abs(chs[i] - m);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return best;
    };
    const band0 = (segKm >= 0 ? segKm : Math.floor(chainageM / 1000)) * 1000;
    const band1 = band0 + 999;
    const i0 = chs.length ? idxAt(band0) : 0;
    const i1 = chs.length ? idxAt(Math.min(band1, maxCh)) : Math.max(0, (chs.length || stations.length) - 1);
    void (async () => {
      const nadiRows = await fetchNadiHydroSeries({
        window: hydroWin,
        at: twinAt,
        i0,
        i1: Math.max(i0, i1)
      });
      const rows =
        nadiRows.length > 0
          ? nadiRows
          : mode === 'historic'
            ? []
            : await fetchHydroSeries({
              lat: riverLat,
              lon: riverLon,
              waterLevel: meanStage,
              qNow: q0,
              window: hydroWin,
              asOf: undefined,
              bed: meanStage - meanDepth,
              width: here?.width_m
            });
      if (cancelled || rows.length === 0) return;
      if (mode === 'historic') setHistHydro(rows);
      else setLiveHydro(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    riverLat,
    riverLon,
    waterLevel,
    totalQ,
    glofas?.qNow,
    hydroWin,
    mode,
    histDate,
    here?.width_m,
    glofas?.stageAlong,
    glofas?.depthAlong,
    twinAt,
    glofas?.chainageM?.length,
    stations.length,
    segKm,
    chainageM,
    maxCh
  ]);

  const wrdAt = liveTelemetry?.lastObservation;
  const wrdFetch = liveTelemetry?.fetchTimestamp;

  const exportCsv = (all: boolean) => {
    const rows = all ? stations.filter((_, i) => i % 1 === 0) : tableRows;
    const head = [
      'Location',
      'Chainage',
      'Width_m',
      'Q_now',
      'Q_24h',
      'Q_72h',
      'Peak_72h',
      'Velocity_ms',
      'Water_depth_m',
      'River_stage_m',
      'Danger_m',
      'Margin_m',
      'Zone',
      'Rain_now',
      'Rain_24h',
      'Rain_next_24h'
    ];
    const body = rows.map((s) =>
      [
        s.inTank ? 'Reservoir' : 'Reach',
        (s.chainage_m / 1000).toFixed(3),
        n(s.width_m, 1),
        n(s.q_m3s, 3),
        n(s.q24_m3s, 3),
        n(s.q72_m3s, 3),
        n(s.peak72_m3s, 3),
        n(s.velocity_ms, 3),
        n(s.depth_m, 2),
        n(s.stage_m, 2),
        n(s.danger_m, 2),
        n(s.margin_m, 2),
        s.zone ?? '',
        n(climate?.rainNowMmH, 2),
        n(climate?.rainPast24Mm, 2),
        n(climate?.rainNext24Mm, 2)
      ].join(',')
    );
    const blob = new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pimpalgaon-chainage-${mode}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const kmOptions = Math.ceil(maxCh / 1000);
  const [panel, setPanel] = useState<'charts' | 'streams' | 'margin'>('charts');
  const marginBands = useMemo(() => marginKmBands(stations), [stations]);
  const twinDate = mode === 'historic' ? histDate : new Date().toISOString().slice(0, 10);

  return (
    <div className="nt-board">
      <div className="nt-toolbar">
        <button type="button" className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>
          LIVE
        </button>
        <button type="button" className={mode === 'historic' ? 'on' : ''} onClick={() => setMode('historic')}>
          HISTORIC
        </button>
        {mode === 'historic' ? (
          <>
            <label className="nt-hist-lab">
              DATE
              <span className="nt-date-wrap">
                <input type="date" value={histDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setHistDate(e.target.value)} />
              </span>
            </label>
            <label className="nt-hist-lab">
              TIME
              <select value={histTime} onChange={(e) => setHistTime(e.target.value)}>
                {Array.from({ length: 48 }, (_, i) => {
                  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
                  return (
                    <option key={t} value={t}>
                      {hourAmpm(t)}
                    </option>
                  );
                })}
              </select>
            </label>
            <span className="nt-hist-pill">
              {histDate.replace(/-/g, '/')} {hourAmpm(histTime)}
            </span>
            <span className="nt-step">
              STEP 30 min
              <button type="button" onClick={() => setHistTime((t) => shiftHalfHour(t, -1))}>−</button>
              <button type="button" onClick={() => setHistTime((t) => shiftHalfHour(t, 1))}>+</button>
            </span>
          </>
        ) : null}
        <select value={segKm} onChange={(e) => setSegKm(Number(e.target.value))}>
          <option value={-1}>All locations (dam → NH61)</option>
          {Array.from({ length: kmOptions }, (_, i) => (
            <option key={i} value={i}>
              {i}+000 – {i + 1}+000
            </option>
          ))}
        </select>
        <select defaultValue="custom" aria-label="Custom chainage">
          <option value="custom">CH {formatChainage(chainageM)} (custom)</option>
        </select>
        <span className="nt-ch-pill">CH {formatChainage(chainageM)}</span>
        <span className="nt-step">
          <button type="button" onClick={() => onChainageChange(Math.max(minCh, chainageM - step))}>−</button>
          <button type="button" onClick={() => onChainageChange(Math.min(maxCh, chainageM + step))}>+</button>
        </span>
        <button type="button" className={panel === 'streams' ? 'on' : ''} onClick={() => setPanel(panel === 'streams' ? 'charts' : 'streams')}>
          Joining Streams
        </button>
        <button type="button" className={panel === 'margin' ? 'on' : ''} onClick={() => setPanel(panel === 'margin' ? 'charts' : 'margin')}>
          Margin Board
        </button>
      </div>

      <p className="nt-meta">
        <b>Coverage:</b> 2021-01-01 – {twinDate} · <b>Stretch:</b> dam → NH61 · <b>Hydro range:</b> {hydroWin.label}
        <span className="nt-clock">{clock}</span>
      </p>
      <p className="nt-meta nt-meta-2">
        <b>Mode:</b> {mode === 'live' ? 'LIVE' : 'HISTORIC'} · <b>Date:</b> {twinDate}
        {mode === 'historic' ? (
          <>
            {' '}
            · <b>Hour:</b> {hourAmpm(histTime)}
          </>
        ) : null}{' '}
        · <b>Now:</b> {mode === 'historic' ? `${histDate} ${hourAmpm(histTime)}` : wrdAt ?? clock} ·{' '}
        <b>Last successful fetch:</b> {wrdFetch ? wrdFetch.replace('T', ' ').slice(0, 16) : '—'} · <b>Live / hist window:</b>{' '}
        {hydro.length ? `${new Date(hydro[0].t).toISOString().slice(0, 13)}Z → ${new Date(hydro[hydro.length - 1].t).toISOString().slice(0, 13)}Z` : '—'} ·{' '}
        <b>Forecast horizon:</b> 72 h · <b>Browser clock:</b> {clock}{' '}
        <b className="nt-live-word">{mode === 'live' ? 'LIVE' : 'HISTORIC'}</b>
      </p>
      {mode === 'historic' ? (
        <p className="nt-hist-banner">
          Selected: {histDate} {hourAmpm(histTime)} · Coverage: 2021-01-01 → {twinDate} · Stretch: dam → NH61 · Hydro range:{' '}
          {hydroWin.label}
        </p>
      ) : null}

      {panel === 'streams' ? (
        <div className="nt-wx">
          <Wx label="Rain now" value={`${n(climate?.rainNowMmH, 1)} mm/h`} />
          <Wx label="Rain past 24 h" value={`${n(climate?.rainPast24Mm, 1)} mm`} />
          <Wx label="Rain next 24 h" value={`${n(climate?.rainNext24Mm, 1)} mm`} />
          <Wx label="Temp" value={climate?.temperatureC == null ? '—' : `${climate.temperatureC.toFixed(1)} °C`} />
          <Wx label="Humidity" value={climate?.humidityPct == null ? '—' : `${climate.humidityPct.toFixed(0)} %`} />
          <Wx label="Wind" value={`${n(climate?.windKmh, 1)} km/h`} />
          <Wx
            label="Q now"
            value={
              glofas?.qOutlet != null && glofas?.qUp != null
                ? `${n(glofas.qUp, 1)} → ${n(glofas.qOutlet, 1)} m³/s`
                : `${n(riverQ, 2)} m³/s`
            }
          />
          <Wx label="Q +24 h" value={`${n(q24, 2)} m³/s`} />
          <Wx label="Q +72 h" value={`${n(q72, 2)} m³/s`} />
        </div>
      ) : null}

      {panel === 'margin' ? (
        <div className="nt-margin-board">
          <p className="nt-margin-head">
            Margin board — every 1 km of chainage · SAFE ≥ 1.7 m · WATCH &lt; 1.7 m · WARNING &lt; 0.7 m · DANGER ≤ 0
          </p>
          <div className="nt-margin-grid">
            {marginBands.map((b) => {
              const s = b.weak;
              const here = Math.abs(s.chainage_m - chainageM) < 500;
              return (
                <button
                  key={b.km0}
                  type="button"
                  className={`nt-margin-card zone-${b.zone.toLowerCase()}${here ? ' here' : ''}`}
                  onClick={() => onChainageChange(s.chainage_m)}
                >
                  <div className="nt-margin-km">
                    {b.km0.toFixed(1)}–{b.km1.toFixed(1)} km{b.last ? ' (end)' : ''}
                  </div>
                  <div className="nt-margin-zone">{b.zone}</div>
                  <div className="nt-margin-plus">
                    {b.margin_m >= 0 ? '+' : ''}
                    {b.margin_m.toFixed(2)} m
                  </div>
                  <p>
                    Q {n(s.q_m3s, 1)} m³/s · stage {n(s.stage_m, 2)} m · depth {n(s.depth_m, 2)} m
                  </p>
                  <p>
                    Danger level {n(s.danger_m, 2)} m
                    {s.bank_m != null ? ` (bank ${n(s.bank_m - (s.danger_m ?? 0), 1)} m)` : ''}
                  </p>
                  <p>
                    72 h peak: Q {n(s.peak72_m3s, 1)} · stage {n(s.stage_m, 2)} m
                  </p>
                  <p>
                    Rain: now {n(climate?.rainNowMmH, 1)} mm/h · past 24 h {n(climate?.rainPast24Mm, 1)} · next 24 h{' '}
                    {n(climate?.rainNext24Mm, 1)} mm
                  </p>
                  <p className="nt-margin-weak">
                    weakest point at {(s.chainage_m / 1000).toFixed(3)} km of {b.count} chainages
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
      <div className="nt-plots">
        {stations.length > 2 ? (
          <PimpalgaonChainageCharts
            stations={segKm < 0 ? stations : stations.filter((s) => Math.floor(s.chainage_m / 1000) === segKm)}
            waterLevel={glofas?.stageAlong?.[0] ?? waterLevel}
            totalQ={riverQ}
            rainNowMmH={climate?.rainNowMmH ?? 0}
            loading={loading}
            cursorM={chainageM}
            onCursor={onChainageChange}
            clockLabel={mode === 'historic' ? `${histDate} ${hourAmpm(histTime)}` : 'LIVE'}
          />
        ) : (
          <p className="nt-empty">{loading ? 'Reading the 10 m chainage onto the DEM…' : 'Chainage is not loaded yet.'}</p>
        )}
        <PimpalgaonHydrograph
          series={hydro}
          chainageM={chainageM}
          minCh={(segKm >= 0 ? segKm : Math.floor(chainageM / 1000)) * 1000}
          maxCh={(segKm >= 0 ? segKm : Math.floor(chainageM / 1000)) * 1000 + 1000}
          nStations={100}
          watch_m={
            (stations.reduce((a, s) => a + (s.watch_m ?? 0), 0) / Math.max(1, stations.filter((s) => s.watch_m != null).length) ||
              waterLevel + 2)
          }
          warning_m={
            stations.reduce((a, s) => a + (s.warn_m ?? 0), 0) / Math.max(1, stations.filter((s) => s.warn_m != null).length) ||
            waterLevel + 3
          }
          danger_m={
            stations.reduce((a, s) => a + (s.danger_m ?? 0), 0) /
              Math.max(1, stations.filter((s) => s.danger_m != null).length) || waterLevel + 4
          }
          window={hydroWin}
          windows={HYDRO_WINDOWS}
          onWindow={setHydroId}
          selectedT={selHydroT}
          onSelectT={setSelHydroT}
          asOfT={mode === 'historic' && twinAt ? Date.parse(twinAt) : undefined}
        />
      </div>
      )}

      <footer className="nt-foot-bar">
        CH {formatChainage(here?.chainage_m ?? 0)} · Q {n(here?.q_m3s, 2)} m³/s · stage {n(here?.stage_m, 2)} m
        {mode === 'live' ? (
          <>
            {' '}
            · water {waterLevel.toFixed(2)} m MSL · gross {(liveTelemetry?.reportedStorage_MCM ?? storageMCM).toFixed(2)} Mcum
            {liveTelemetry?.livePercent != null ? ` · live ${liveTelemetry.livePercent.toFixed(1)}%` : ''}
          </>
        ) : (
          <> · {histDate} {hourAmpm(histTime)}</>
        )}{' '}
        · {chainage.count} stations
        <button type="button" className="nt-xls" onClick={() => exportCsv(true)}>
          Excel · all locations
        </button>
      </footer>
    </div>
  );
};

const Wx: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div>
    <span>{label}</span>
    <strong>{value}</strong>
  </div>
);
