import React, { useEffect, useMemo, useState } from 'react';
import type { ChapoliData, LiveTelemetry } from '../../types/reservoir';
import type { ChainagePayload } from '../../types/chainage';
import type { ReleaseOutlet } from '../../types/osm';
import {
  buildChainageStations,
  decorateReachStation,
  formatChainage,
  kmStations,
  type ChainageStation
} from '../../utils/chainageProfile';
import {
  fetchBasinClimate,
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
  const [climate, setClimate] = useState<BasinClimate | null>(null);
  const [glofas, setGlofas] = useState<GlofasReach | null>(null);
  const [segKm, setSegKm] = useState(-1);
  const [hydroId, setHydroId] = useState('72h');
  const [hydro, setHydro] = useState<HydroPoint[]>([]);
  const [histTime, setHistTime] = useState('11:00');
  const [selHydroT, setSelHydroT] = useState<number | null>(null);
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
      const nadi = await fetchNadiTwinReach({ at: twinAt });
      const wx = nadi.climate ?? (mode === 'live' ? await fetchBasinClimate(lat, lon) : null);
      if (!cancelled) {
        setGlofas(nadi);
        if (wx) setClimate(wx);
      }
    };
    void pull();
    const t = mode === 'live' ? window.setInterval(pull, 60_000) : 0;
    return () => {
      cancelled = true;
      if (t) window.clearInterval(t);
    };
  }, [mode, twinAt, lat, lon]);

  const hydroWin = HYDRO_WINDOWS.find((w) => w.id === hydroId) ?? HYDRO_WINDOWS[0];

  const riverQ = Math.max(0, glofas?.qNow ?? 0);
  const q24 = glofas?.q24 ?? riverQ;
  const q72 = glofas?.q72 ?? riverQ;
  const peak = glofas?.peak72 ?? Math.max(riverQ, q24, q72);

  const stations = useMemo(() => {
    const along = glofas?.qAlong ?? [];
    const chs = glofas?.chainageM ?? [];
    const raw = buildChainageStations(chainage, data, undefined, 0, {}, riverQ);
    const painted = along.length
      ? raw.map((s) => {
          let best = 0;
          let bd = Infinity;
          for (let i = 0; i < chs.length; i++) {
            const d = Math.abs(chs[i] - s.chainage_m);
            if (d < bd) {
              bd = d;
              best = i;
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
              margin_m: Number.isFinite(margin) ? margin : undefined
            },
            waterLevel,
            data.baseline_specs.frl_m,
            Number.isFinite(q24i) ? (q24i as number) : q24,
            Number.isFinite(q72i) ? (q72i as number) : q72,
            Number.isFinite(pki) ? (pki as number) : peak
          );
        })
      : raw.map((s) => decorateReachStation(s, waterLevel, data.baseline_specs.frl_m, q24, q72, peak));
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
    const i1 = Math.max(0, (glofas?.chainageM?.length ?? stations.length) - 1);
    void (async () => {
      const nadiRows = await fetchNadiHydroSeries({
        window: hydroWin,
        at: twinAt,
        i0: 0,
        i1
      });
      const rows =
        nadiRows.length > 0
          ? nadiRows
          : await fetchHydroSeries({
              lat: riverLat,
              lon: riverLon,
              waterLevel: meanStage,
              qNow: q0,
              window: hydroWin,
              asOf: mode === 'historic' ? histDate : undefined,
              bed: meanStage - meanDepth,
              width: here?.width_m
            });
      if (!cancelled) setHydro(rows);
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
    stations.length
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
              <input type="date" value={histDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setHistDate(e.target.value)} />
            </label>
            <label className="nt-hist-lab">
              TIME
              <select value={histTime} onChange={(e) => setHistTime(e.target.value)}>
                {Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`).map((t) => (
                  <option key={t} value={t}>
                    {t} twin hour
                  </option>
                ))}
              </select>
            </label>
            <span className="nt-hist-pill">
              {histDate.replace(/-/g, '/')} {histTime} twin hour
            </span>
            <span className="nt-step">
              STEP 1 h
              <button type="button" onClick={() => setHistTime((t) => `${String((Number(t.slice(0, 2)) + 23) % 24).padStart(2, '0')}:00`)}>−</button>
              <button type="button" onClick={() => setHistTime((t) => `${String((Number(t.slice(0, 2)) + 1) % 24).padStart(2, '0')}:00`)}>+</button>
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
        <b>Mode:</b> {mode === 'live' ? 'LIVE' : 'HISTORIC'} · <b>Twin date:</b> {twinDate} · <b>Twin hour:</b>{' '}
        {mode === 'historic' ? `${histTime} twin hour` : '05:00 twin hour'} · <b>Twin now:</b> {wrdAt ?? clock} ·{' '}
        <b>Last successful fetch:</b> {wrdFetch ? wrdFetch.replace('T', ' ').slice(0, 16) : '—'} · <b>Live / hist window:</b>{' '}
        {hydro.length ? `${new Date(hydro[0].t).toISOString().slice(0, 13)}Z → ${new Date(hydro[hydro.length - 1].t).toISOString().slice(0, 13)}Z` : '—'} ·{' '}
        <b>Forecast horizon:</b> 72 h · <b>Browser clock:</b> {clock}{' '}
        <b className="nt-live-word">{mode === 'live' ? 'LIVE' : 'HISTORIC'}</b>
      </p>
      {mode === 'historic' ? (
        <p className="nt-hist-banner">
          Selected: {histDate} {histTime} twin hour · Coverage: 2021-01-01 → {twinDate} · Stretch: dam → NH61 · Hydro range:{' '}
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
          <Wx label="Q now" value={`${n(riverQ, 2)} m³/s`} />
          <Wx label="Q +24 h" value={`${n(q24, 2)} m³/s`} />
          <Wx label="Q +72 h" value={`${n(q72, 2)} m³/s`} />
        </div>
      ) : null}

      <div className="nt-plots">
        {stations.length > 2 ? (
          <PimpalgaonChainageCharts
            stations={segKm < 0 ? stations : stations.filter((s) => Math.floor(s.chainage_m / 1000) === segKm)}
            waterLevel={waterLevel}
            totalQ={riverQ}
            rainNowMmH={climate?.rainNowMmH ?? 0}
            loading={loading}
            cursorM={chainageM}
            onCursor={onChainageChange}
          />
        ) : (
          <p className="nt-empty">{loading ? 'Reading the 10 m chainage onto the DEM…' : 'Chainage is not loaded yet.'}</p>
        )}
        <PimpalgaonHydrograph
          series={hydro}
          chainageM={chainageM}
          minCh={minCh}
          maxCh={maxCh}
          nStations={stations.length}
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
      {panel === 'margin' ? (
      <div className="lb-table-wrap nt-table-wrap">
        <table className="lb-table nt-table">
          <thead>
            <tr>
              <th>Location</th>
              <th>Chainage</th>
              <th>Width m</th>
              <th>Q now m³/s</th>
              <th>Q +24 h</th>
              <th>Q +72 h</th>
              <th>Peak Q 72 h</th>
              <th>Velocity m/s</th>
              <th>Water depth m</th>
              <th>River stage m</th>
              <th>Danger m</th>
              <th>Margin m</th>
              <th>Zone</th>
              <th>Rain now</th>
              <th>Rain past 24 h</th>
              <th>Rain next 24 h</th>
            </tr>
          </thead>
          <tbody>
            {tableRows.map((s) => (
              <tr
                key={s.chainage_m}
                className={Math.abs(s.chainage_m - chainageM) < 500 ? 'here' : ''}
                onClick={() => onChainageChange(s.chainage_m)}
              >
                <td>{s.inTank ? 'Reservoir' : 'Reach'}</td>
                <td>{(s.chainage_m / 1000).toFixed(3)}</td>
                <td>{n(s.width_m, 1)}</td>
                <td>{n(s.q_m3s, 3)}</td>
                <td>{n(s.q24_m3s, 3)}</td>
                <td>{n(s.q72_m3s, 3)}</td>
                <td>{n(s.peak72_m3s, 3)}</td>
                <td>{n(s.velocity_ms, 3)}</td>
                <td>{n(s.depth_m, 2)}</td>
                <td>{n(s.stage_m, 2)}</td>
                <td>{n(s.danger_m, 2)}</td>
                <td>{n(s.margin_m, 2)}</td>
                <td>
                  <span className={`lb-zone ${(s.zone ?? 'SAFE').toLowerCase()}`}>{s.zone}</span>
                </td>
                <td>{n(climate?.rainNowMmH, 2)}</td>
                <td>{n(climate?.rainPast24Mm, 1)}</td>
                <td>{n(climate?.rainNext24Mm, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      ) : null}

      <footer className="nt-foot-bar">
        CH {formatChainage(here?.chainage_m ?? 0)} · Q {n(here?.q_m3s, 2)} m³/s · stage {n(here?.stage_m, 2)} m · water{' '}
        {waterLevel.toFixed(2)} m MSL · gross {(liveTelemetry?.reportedStorage_MCM ?? storageMCM).toFixed(2)} Mcum
        {liveTelemetry?.livePercent != null ? ` · live ${liveTelemetry.livePercent.toFixed(1)}%` : ''} · {chainage.count} stations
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
