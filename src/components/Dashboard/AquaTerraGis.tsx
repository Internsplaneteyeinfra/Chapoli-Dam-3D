import React, { useEffect, useMemo, useState } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  EtCell,
  EtPayload,
  EtVariable,
  cellsToCsv,
  cellsToGeoJson,
  dailySeries,
  etKpis,
  excelUrl,
  hourlySeries,
  monthlySeries,
  pointIds,
  uniqueDates
} from '../../utils/evapotranspiration';
import './aqua-terra-gis.css';

interface AquaTerraGisProps {
  payload: EtPayload;
  cells: EtCell[];
  variable: EtVariable;
  cellsOn: boolean;
  pointsOn: boolean;
  selectedId: string | null;
  tooltip: { x: number; y: number; cell: EtCell } | null;
  loading?: boolean;
  error?: string | null;
  onVariable: (v: EtVariable) => void;
  onCellsOn: (on: boolean) => void;
  onPointsOn: (on: boolean) => void;
  onSelect: (id: string) => void;
  onFlyTo: (id: string) => void;
  zoomedIn?: boolean;
  onToggleZoom: () => void;
  fullValues?: boolean;
  onShowAllValues?: () => void;
  onOpenExcel: () => void;
}

export const AquaTerraGis: React.FC<AquaTerraGisProps> = ({
  payload,
  cells,
  variable,
  cellsOn,
  pointsOn,
  selectedId,
  tooltip,
  loading,
  error,
  onVariable,
  onCellsOn,
  onPointsOn,
  onSelect,
  onFlyTo,
  zoomedIn,
  onToggleZoom,
  fullValues,
  onShowAllValues,
  onOpenExcel
}) => {
  const kpi = etKpis(payload, cells);
  const hist = useMemo(() => {
    const vals = cells.map((c) => (variable === 'WET0' ? c.wet0 : c.et0));
    const bins = [
      { lo: 3.8, hi: 3.86, n: 0, fill: '#2ee6c7' },
      { lo: 3.86, hi: 3.92, n: 0, fill: '#38a0ff' },
      { lo: 3.92, hi: 4.2, n: 0, fill: '#9e7aff' }
    ];
    for (const v of vals) {
      const b = bins.find((x) => v >= x.lo && v < x.hi) ?? bins[bins.length - 1];
      b.n += 1;
    }
    return bins;
  }, [cells, variable]);
  const maxN = Math.max(1, ...hist.map((h) => h.n));
  const [leftOn, setLeftOn] = useState(true);
  const [liveAt, setLiveAt] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setLiveAt(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const liveStamp = liveAt.toLocaleString('en-IN', {
    timeZone: kpi.timezone || 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const picked = selectedId ? cells.find((c) => c.id === selectedId) : null;

  const download = (kind: 'geojson' | 'csv') => {
    const body =
      kind === 'geojson'
        ? JSON.stringify(cellsToGeoJson(cells, variable), null, 2)
        : cellsToCsv(cells);
    const blob = new Blob([body], {
      type: kind === 'geojson' ? 'application/geo+json' : 'text/csv'
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = kind === 'geojson' ? 'aquaterra-et.geojson' : 'aquaterra-et.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="at-gis" aria-label="AquaTerra GIS">
      <aside className={`at-gis-side at-gis-left at-gis-enter${leftOn ? '' : ' is-hid'}`}>
        <div className="at-gis-brand">
          <button
            type="button"
            className="at-gis-mark"
            title={leftOn ? 'Hide layers panel' : 'Show layers panel'}
            onClick={() => setLeftOn((v) => !v)}
          >
            ET
          </button>
          {leftOn ? (
            <div>
              <strong>AquaTerra GIS</strong>
              <span className="at-gis-live">
                <i />
                Live {liveStamp} IST · ET {kpi.today}
              </span>
            </div>
          ) : null}
        </div>
        {leftOn ? (
          <>
            <p className="at-gis-src">{kpi.area}</p>
            {loading ? <div className="at-gis-status">Updating live ET…</div> : null}
            {error ? <div className="at-gis-status">{error}</div> : null}

            <div className="at-gis-tog">
              <button type="button" className={cellsOn ? 'on' : ''} onClick={() => onCellsOn(!cellsOn)}>
                Polygons
              </button>
              <button type="button" className={pointsOn ? 'on' : ''} onClick={() => onPointsOn(!pointsOn)}>
                Points
              </button>
            </div>

            <div className="at-gis-var">
              <button
                type="button"
                className={variable === 'ET0' ? 'on' : ''}
                title="Colour polygons by reference evapotranspiration"
                onClick={() => onVariable('ET0')}
              >
                ET0
              </button>
              <button
                type="button"
                className={variable === 'WET0' ? 'on' : ''}
                title="Colour polygons by open-water evapotranspiration"
                onClick={() => onVariable('WET0')}
              >
                WET0
              </button>
            </div>

            <div className="at-gis-leg">
              <div className="at-gis-sw">
                <i style={{ background: '#2ee6c7' }} />
                <span>
                  <b>Low</b> 3.80–3.86 — cooler / less loss
                </span>
              </div>
              <div className="at-gis-sw">
                <i style={{ background: '#38a0ff' }} />
                <span>
                  <b>Typical</b> 3.86–3.92 — around the lake average
                </span>
              </div>
              <div className="at-gis-sw">
                <i style={{ background: '#9e7aff' }} />
                <span>
                  <b>High</b> 3.92–4.20 — warmer / more loss
                </span>
              </div>
            </div>

            <div className="at-gis-kpi">
              <div>
                <span className="at-gis-k">ET0</span>
                <b>{kpi.avgEt0.toFixed(2)}</b>
              </div>
              <div>
                <span className="at-gis-k">WET0</span>
                <b>{kpi.avgWet0.toFixed(2)}</b>
              </div>
              <div>
                <span className="at-gis-k">Hour</span>
                <b>{kpi.latestHourlyEt0.toFixed(2)}</b>
              </div>
            </div>

            {picked ? (
              <div className="at-gis-pick" key={picked.id}>
                <div className="at-gis-pick-id">{picked.id}</div>
                <div className="at-gis-pick-row">
                  <span>ET0 {picked.et0.toFixed(2)}</span>
                  <span>WET0 {picked.wet0.toFixed(2)}</span>
                </div>
              </div>
            ) : null}

            <button type="button" className="at-gis-excel" onClick={onOpenExcel}>
              Daily / monthly / hourly reports
            </button>
          </>
        ) : null}
      </aside>

      <aside className="at-gis-side at-gis-right at-gis-enter">
        <div className="at-gis-right-head">
          <div>
            <strong>Point table</strong>
            <span>{cells.length} polygons · mm/day</span>
          </div>
          {selectedId ? <em>{selectedId}</em> : null}
        </div>

        <div className="at-gis-hist-card">
          <svg className="at-gis-hist" viewBox="0 0 248 92" preserveAspectRatio="none">
            <line x1="8" y1="70" x2="240" y2="70" stroke="rgba(148,163,184,0.22)" />
            {hist.map((h, i) => {
              const bh = (h.n / maxN) * 58;
              const x = 14 + i * 78;
              return (
                <g key={h.lo}>
                  <rect
                    className="at-gis-bar"
                    x={x}
                    y={70 - bh}
                    width={48}
                    height={bh}
                    rx="5"
                    fill={h.fill}
                    style={{ transformOrigin: `${x + 24}px 70px` }}
                  />
                  <text x={x + 24} y={14} textAnchor="middle" fill="#e2e8f0" fontSize="11" fontWeight="700">
                    {h.n}
                  </text>
                  <text x={x + 24} y={86} textAnchor="middle" fill="#7dd3fc" fontSize="8">
                    {h.lo.toFixed(2)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <p className="at-gis-hint">ID = all values · WET0 = zoom · double-click flies</p>
        <div className="at-gis-table-wrap">
          <table className="at-gis-table">
            <thead>
              <tr>
                <th
                  className={fullValues ? 'on' : ''}
                  title="Show ET0 and WET0 on every pin"
                  onClick={() => onShowAllValues?.()}
                >
                  ID
                </th>
                <th>ET0</th>
                <th
                  className={`at-gis-wet0 ${zoomedIn ? 'on' : ''}`}
                  title={
                    selectedId
                      ? zoomedIn
                        ? `Zoom out from ${selectedId}`
                        : `Zoom in on ${selectedId}`
                      : 'Select a polygon, then click WET0 to zoom'
                  }
                  onClick={() => onToggleZoom()}
                >
                  WET0
                  <i className="at-gis-zoom-ico">
                    {zoomedIn ? <ZoomOut size={11} /> : <ZoomIn size={11} />}
                  </i>
                </th>
              </tr>
            </thead>
            <tbody>
              {cells.map((c) => (
                <tr
                  key={c.id}
                  className={c.id === selectedId ? 'sel' : ''}
                  onClick={() => onSelect(c.id)}
                  onDoubleClick={() => onFlyTo(c.id)}
                >
                  <td>{c.id}</td>
                  <td>{c.et0.toFixed(2)}</td>
                  <td>{c.wet0.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="at-gis-exports">
          <button type="button" onClick={() => download('geojson')}>
            GeoJSON
          </button>
          <button type="button" onClick={() => download('csv')}>
            CSV
          </button>
          <button
            type="button"
            onClick={() => {
              window.open(excelUrl(payload), '_blank', 'noopener');
            }}
          >
            Excel
          </button>
        </div>
      </aside>

      {tooltip && tooltip.cell.id !== selectedId ? (
        <div
          className="at-gis-tip"
          style={{
            left: Math.min(tooltip.x + 14, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 280),
            top: Math.min(tooltip.y + 14, (typeof window !== 'undefined' ? window.innerHeight : 800) - 180)
          }}
        >
          <div className="at-gis-tip-id">Polygon {tooltip.cell.id}</div>
          <div className="at-gis-tip-row">
            <span>Daily ET0</span>
            <b>{tooltip.cell.et0.toFixed(2)} mm/day</b>
          </div>
          <div className="at-gis-tip-row">
            <span>Daily WET0</span>
            <b>{tooltip.cell.wet0.toFixed(2)} mm/day</b>
          </div>
        </div>
      ) : null}
    </div>
  );
};

interface EtExcelStageProps {
  payload: EtPayload;
  selectedId: string | null;
  onSelect?: (id: string | null) => void;
  onClose: () => void;
}

function prettyDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  });
}

export const EtExcelStage: React.FC<EtExcelStageProps> = ({ payload, selectedId, onSelect, onClose }) => {
  const dates = uniqueDates(payload);
  const ids = pointIds(payload);
  const kpi = etKpis(payload, []);
  const [tab, setTab] = useState<'daily' | 'monthly' | 'hourly'>('daily');
  const [date, setDate] = useState(kpi.today);
  useEffect(() => {
    if (date > kpi.today) setDate(kpi.today);
  }, [kpi.today, date]);
  const daily = dailySeries(payload, selectedId);
  const monthly = monthlySeries(payload);
  const hourly = hourlySeries(payload, date, selectedId);
  const seriesA =
    tab === 'daily'
      ? daily.map((r) => ({ x: prettyDate(r.date), y: r.et0, full: prettyDate(r.date) }))
      : tab === 'monthly'
        ? monthly.map((r) => ({
            x: r.short,
            y: r.et0,
            full: r.month,
            waterLossMcm: r.waterLossMcm,
            waterAreaKm2: r.waterAreaKm2,
            days: r.days
          }))
        : hourly.map((r) => ({ x: r.t, y: r.et0, full: `${prettyDate(date)} ${r.t}` }));
  const seriesB =
    tab === 'daily'
      ? daily.map((r) => ({ x: prettyDate(r.date), y: r.wet0 }))
      : tab === 'monthly'
        ? monthly.map((r) => ({ x: r.short, y: r.wet0 }))
        : hourly.map((r) => ({ x: r.t, y: r.wet0 }));
  const unit = tab === 'daily' ? 'mm/day' : tab === 'monthly' ? 'mm/mo' : 'mm';

  return (
    <div className="at-excel at-excel-in" role="dialog" aria-label="Evapotranspiration reports">
      <header className="at-excel-top">
        <div className="at-excel-title">
          <p>
            <i className="at-live-dot" />
            Pimpalgaon Joga · live Open-Meteo
          </p>
          <h2>
            Water leaving the lake
            <em>{tab === 'monthly' ? 'Reservoir monthly' : selectedId ?? 'All points'}</em>
          </h2>
        </div>
        <div className="at-seg" role="tablist">
          <button type="button" className={tab === 'daily' ? 'on' : ''} onClick={() => setTab('daily')}>
            Daily
          </button>
          <button type="button" className={tab === 'monthly' ? 'on' : ''} onClick={() => setTab('monthly')}>
            Monthly
          </button>
          <button type="button" className={tab === 'hourly' ? 'on' : ''} onClick={() => setTab('hourly')}>
            Hourly
          </button>
        </div>
        <span className="grow" />
        <button
          type="button"
          className="at-excel-dl"
          onClick={() => window.open(excelUrl(payload), '_blank', 'noopener')}
        >
          Download Excel
        </button>
        <button type="button" className="at-excel-x" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>

      {tab !== 'monthly' ? (
        <>
          <div className="at-excel-rail">
            <span>Point</span>
            <div className="at-point-strip">
              <button
                type="button"
                className={`at-all${!selectedId ? ' on' : ''}`}
                onClick={() => onSelect?.(null)}
              >
                All
              </button>
              {ids.map((id) => (
                <button
                  key={id}
                  type="button"
                  className={id === selectedId ? 'on' : ''}
                  onClick={() => onSelect?.(id)}
                >
                  {id.replace(/^P0*/, '')}
                </button>
              ))}
            </div>
          </div>
          <div className="at-excel-rail at-day-rail">
            <span>Day</span>
            <div className="at-day-line">
              {dates.map((d) => {
                const label = prettyDate(d);
                const [dayN, mon] = label.split(' ');
                return (
                  <button
                    key={d}
                    type="button"
                    className={d === date ? 'on' : ''}
                    onClick={() => {
                      setDate(d);
                      setTab('hourly');
                    }}
                  >
                    <i />
                    <b>{dayN}</b>
                    <em>{mon}</em>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      ) : null}

      <div className="at-excel-body">
        <LineChart
          key={`${tab}-${selectedId ?? 'all'}-${date}`}
          seriesA={seriesA}
          seriesB={seriesB}
          unit={unit}
          xKind={tab === 'daily' ? 'day' : tab === 'monthly' ? 'month' : 'hour'}
        />
        <div className="at-explain">
          <article>
            <span className="et">ET0</span>
            <p>
              How much water grass would lose from sun and wind. A higher number means a drier, brighter
              day.
            </p>
          </article>
          <article>
            <span className="wet">WET0</span>
            <p>
              The same idea for open lake water. The dam usually loses a little more than grass, so this
              line sits above ET0.
            </p>
          </article>
        </div>
      </div>
    </div>
  );
};

function LineChart({
  seriesA,
  seriesB,
  unit,
  xKind
}: {
  seriesA: {
    x: string;
    y: number;
    full?: string;
    waterLossMcm?: number;
    waterAreaKm2?: number;
    days?: number;
  }[];
  seriesB: { x: string; y: number }[];
  unit: string;
  xKind: 'day' | 'month' | 'hour';
}) {
  const w = 920;
  const h = 420;
  const pad = { l: 58, r: 18, t: 18, b: 42 };
  const last = Math.max(0, seriesA.length - 1);
  const [hover, setHover] = useState<number | null>(last);
  const ys = [...seriesA, ...seriesB].map((p) => p.y);
  const ymin = 0;
  const ymax = Math.max(0.01, ...ys) * 1.12;
  const n = Math.max(seriesA.length, 1);
  const xAt = (i: number) => pad.l + (i / Math.max(1, n - 1)) * (w - pad.l - pad.r);
  const yAt = (v: number) => pad.t + (1 - (v - ymin) / (ymax - ymin)) * (h - pad.t - pad.b);
  const line = (s: { y: number }[]) =>
    s.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${yAt(p.y).toFixed(1)}`).join(' ');
  const area = (s: { y: number }[]) => {
    if (!s.length) return '';
    const top = line(s);
    return `${top} L${xAt(s.length - 1).toFixed(1)},${yAt(0)} L${xAt(0).toFixed(1)},${yAt(0)} Z`;
  };

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * w;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(xAt(i) - x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    setHover(best);
  };

  const i = hover ?? last;
  const a = seriesA[i];
  const b = seriesB[i];
  const avgA = seriesA.length ? seriesA.reduce((s, p) => s + p.y, 0) / seriesA.length : 0;
  const avgB = seriesB.length ? seriesB.reduce((s, p) => s + p.y, 0) / seriesB.length : 0;

  return (
    <div className="at-chart-card">
      <div className="at-chart-main">
        <div className="at-chart-legend">
          <span className="lg et">ET0 grass</span>
          <span className="lg wet">WET0 lake</span>
          <span className="hint">Hover the line</span>
        </div>
        <svg
          className="at-chart"
          viewBox={`0 0 ${w} ${h}`}
          preserveAspectRatio="xMidYMid meet"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(last)}
        >
          <defs>
            <linearGradient id="etFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#5eead4" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#5eead4" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="wetFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#c4b5fd" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#c4b5fd" stopOpacity="0" />
            </linearGradient>
            <filter id="etGlow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="2.4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const v = ymin + t * (ymax - ymin);
            const y = yAt(v);
            return (
              <g key={t}>
                <line x1={pad.l} x2={w - pad.r} y1={y} y2={y} stroke="rgba(148,163,184,0.12)" />
                <text x={pad.l - 10} y={y + 4} textAnchor="end" fill="#64748b" fontSize="11">
                  {v.toFixed(2)}
                </text>
              </g>
            );
          })}
          <text x={14} y={16} fill="#64748b" fontSize="11">
            {unit}
          </text>
          <path className="at-area" d={area(seriesB)} fill="url(#wetFill)" />
          <path className="at-area" d={area(seriesA)} fill="url(#etFill)" />
          <path
            className="at-draw at-draw-wet"
            d={line(seriesB)}
            fill="none"
            stroke="#c4b5fd"
            strokeWidth="2.6"
            strokeDasharray="7 5"
            filter="url(#etGlow)"
          />
          <path
            className="at-draw at-draw-et"
            d={line(seriesA)}
            fill="none"
            stroke="#5eead4"
            strokeWidth="3"
            filter="url(#etGlow)"
          />
          {seriesA.map((p, idx) => (
            <g key={`${p.x}-${idx}`}>
              <circle
                className={i === idx ? 'at-dot on' : 'at-dot'}
                cx={xAt(idx)}
                cy={yAt(p.y)}
                r={i === idx ? 6.5 : 3.2}
                fill="#5eead4"
                stroke={i === idx ? '#0b1220' : 'none'}
                strokeWidth={i === idx ? 2 : 0}
              />
              {seriesB[idx] ? (
                <circle
                  className={i === idx ? 'at-dot on' : 'at-dot'}
                  cx={xAt(idx)}
                  cy={yAt(seriesB[idx].y)}
                  r={i === idx ? 6.5 : 3.2}
                  fill="#c4b5fd"
                  stroke={i === idx ? '#0b1220' : 'none'}
                  strokeWidth={i === idx ? 2 : 0}
                />
              ) : null}
              <text
                x={xAt(idx)}
                y={h - 14}
                textAnchor="middle"
                fill={i === idx ? '#fde68a' : '#64748b'}
                fontSize={n > 18 ? 9 : 11}
              >
                {p.x}
              </text>
            </g>
          ))}
          {a ? (
            <line
              x1={xAt(i)}
              x2={xAt(i)}
              y1={pad.t}
              y2={h - pad.b}
              stroke="rgba(253,230,138,0.45)"
              strokeDasharray="3 5"
            />
          ) : null}
        </svg>
      </div>

      <aside className="at-readout">
        <p className="at-readout-k">
          {xKind === 'hour' ? 'This hour' : xKind === 'month' ? 'This month' : 'This day'}
        </p>
        <h3 key={a?.full ?? a?.x}>{a?.full ?? a?.x ?? '—'}</h3>
        <div className="at-read-val et">
          <span>ET0</span>
          <b key={`et-${i}`}>
            {a ? a.y.toFixed(2) : '—'} <small>{unit}</small>
          </b>
        </div>
        <div className="at-read-val wet">
          <span>WET0</span>
          <b key={`wet-${i}`}>
            {b ? b.y.toFixed(2) : '—'} <small>{unit}</small>
          </b>
        </div>
        {a?.waterLossMcm != null ? (
          <div className="at-read-avg">
            Reservoir evaporation loss
            <div>
              <span>Loss {a.waterLossMcm.toFixed(2)} MCM</span>
              {a.waterAreaKm2 != null ? <span>Area {a.waterAreaKm2.toFixed(2)} km²</span> : null}
            </div>
          </div>
        ) : null}
        <div className="at-read-avg">
          Average on this chart
          <div>
            <span>ET0 {avgA.toFixed(2)}</span>
            <span>WET0 {avgB.toFixed(2)}</span>
          </div>
        </div>
      </aside>
    </div>
  );
}
