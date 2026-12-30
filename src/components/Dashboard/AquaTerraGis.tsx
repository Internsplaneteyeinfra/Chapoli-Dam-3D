import React, { useEffect, useMemo, useState } from 'react';
import { X, ZoomIn, ZoomOut } from 'lucide-react';
import {
  EtCell,
  EtPayload,
  EtVariable,
  cellsToCsv,
  cellsToGeoJson,
  dailySeries,
  etClasses,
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
  const classes = useMemo(() => etClasses(cells, variable), [cells, variable]);
  const colourOf = new Map(classes.map((k) => [k.value, k.colour]));
  const maxN = Math.max(1, ...classes.map((k) => k.count));
  const step = 232 / Math.max(1, classes.length);
  const barWidth = Math.min(48, step * 0.7);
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

            <div className="at-gis-leg" style={{ maxHeight: 132, overflowY: 'auto', flexShrink: 0 }}>
              {classes.map((k) => (
                <div className="at-gis-sw" key={k.value}>
                  <i style={{ background: k.colour, width: 14, flex: 'none' }} />
                  <span>
                    <b>{k.value}</b> mm/day · {k.change >= 0 ? '+' : '−'}
                    {Math.abs(k.change).toFixed(1)}% from average · {k.count}
                  </span>
                </div>
              ))}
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
            {classes.map((k, i) => {
              const bh = (k.count / maxN) * 48;
              const middle = 8 + step * (i + 0.5);
              return (
                <g key={k.value}>
                  <rect
                    className="at-gis-bar"
                    x={middle - barWidth / 2}
                    y={70 - bh}
                    width={barWidth}
                    height={bh}
                    rx="4"
                    fill={k.colour}
                    style={{ transformOrigin: `${middle}px 70px` }}
                  />
                  {classes.length <= 8 ? (
                    <>
                      <text x={middle} y={14} textAnchor="middle" fill="#e2e8f0" fontSize="11" fontWeight="700">
                        {k.count}
                      </text>
                      <text x={middle} y={86} textAnchor="middle" fill="#7dd3fc" fontSize="8">
                        {k.value}
                      </text>
                    </>
                  ) : null}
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
                  <td>
                    <i
                      style={{
                        display: 'inline-block', width: 9, height: 9, borderRadius: 2, marginRight: 6,
                        background: colourOf.get((variable === 'WET0' ? c.wet0 : c.et0).toFixed(2))
                      }}
                    />
                    {c.id}
                  </td>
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
  const series =
    tab === 'daily'
      ? daily.map((r) => ({ x: prettyDate(r.date), y: r.wet0, full: prettyDate(r.date), ahead: r.date > kpi.today }))
      : hourlySeries(payload, date, selectedId).map((r) => ({
          x: r.t, y: r.wet0, full: `${prettyDate(date)} ${r.t}`, ahead: date > kpi.today
        }));
  // Opens on today, not on the last forecast day
  const startAt = tab === 'daily' ? daily.findIndex((r) => r.date === kpi.today) : -1;

  return (
    <div className="at-excel at-excel-in" role="dialog" aria-label="Evaporation reports">
      <header className="at-excel-top">
        <div className="at-excel-title">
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
        {tab === 'monthly' ? (
          <MonthlyLoss months={monthlySeries(payload)} thisMonth={kpi.today} />
        ) : (
          <LineChart
            key={`${tab}-${selectedId ?? 'all'}-${date}`}
            series={series}
            startAt={startAt}
            unit={tab === 'daily' ? 'mm/day' : 'mm'}
            xKind={tab === 'daily' ? 'day' : 'hour'}
          />
        )}
        <div className="at-explain" style={{ gridTemplateColumns: '1fr' }}>
          <article>
            <span className="wet">WET0</span>
            <p>
              How much water the open lake would lose from sun and wind. A higher number means a drier,
              brighter day.
            </p>
          </article>
        </div>
      </div>
    </div>
  );
};

/** Water lost from the reservoir by evaporation, month by month */
function MonthlyLoss({ months, thisMonth }: { months: ReturnType<typeof monthlySeries>; thisMonth: string }) {
  // Opens on the month that holds today
  const now = new Date(`${thisMonth}T00:00:00Z`);
  const nowAt = months.findIndex(
    (m) => m.month.startsWith(now.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })) && m.month.includes(thisMonth.slice(0, 4))
  );
  const [picked, setPicked] = useState<number | null>(null);
  const at = picked ?? (nowAt >= 0 ? nowAt : months.length - 1);
  const month = months[at];
  const most = Math.max(0.001, ...months.map((m) => m.waterLossMcm ?? 0));
  const known = months.filter((m) => m.waterLossMcm != null);
  const total = known.reduce((sum, m) => sum + (m.waterLossMcm ?? 0), 0);
  const show = (v: number | undefined, unit: string) => (v == null ? '—' : `${v.toFixed(2)} ${unit}`);

  if (!month) return <div className="at-chart-card"><div className="at-chart-main" style={{ padding: 18 }}>No monthly figures yet.</div></div>;
  return (
    <div className="at-chart-card">
      <div className="at-chart-main" style={{ padding: 18, gap: 12 }}>
        <div className="at-chart-legend">
          <span className="lg et">Evaporation loss from the reservoir (MCM)</span>
          <span className="hint">Select a month</span>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'stretch', gap: 8, overflowX: 'auto' }}>
          {months.map((m, i) => (
            <button
              key={m.month}
              type="button"
              onClick={() => setPicked(i)}
              aria-pressed={i === at}
              style={{
                flex: '1 1 0', minWidth: 46, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
                background: i === at ? 'rgba(94,234,212,0.08)' : 'transparent', border: 0, borderRadius: 10,
                padding: '6px 2px', cursor: 'pointer', color: i === at ? '#fde68a' : '#cbd5e1', font: 'inherit'
              }}
            >
              <b style={{ fontSize: 12 }}>{m.waterLossMcm == null ? '—' : m.waterLossMcm.toFixed(2)}</b>
              <span style={{ flex: 1, width: '100%', minHeight: 0, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                <span
                  style={{
                    width: '62%', maxWidth: 46, borderRadius: '6px 6px 0 0',
                    height: `${((m.waterLossMcm ?? 0) / most) * 100}%`,
                    background: i === at ? '#5eead4' : 'rgba(94,234,212,0.45)'
                  }}
                />
              </span>
              <span style={{ fontSize: 11 }}>{m.short}</span>
              <small style={{ fontSize: 9, color: '#64748b' }}>{m.days != null ? `${m.days} days` : ''}</small>
            </button>
          ))}
        </div>
      </div>

      <aside className="at-readout">
        <p className="at-readout-k">{at === nowAt ? 'This month' : 'Month'}</p>
        <h3>{month.month}</h3>
        <div className="at-read-val et">
          <span>Loss</span>
          <b>{month.waterLossMcm == null ? '—' : month.waterLossMcm.toFixed(2)} <small>MCM</small></b>
        </div>
        <div className="at-read-val wet">
          <span>WET0</span>
          <b>{month.wet0.toFixed(2)} <small>mm</small></b>
        </div>
        <div className="at-read-avg">
          Lake area used
          <div><span>{show(month.waterAreaKm2, 'km²')}</span></div>
        </div>
        <div className="at-read-avg">
          Total of {known.length} months shown
          <div><span>{known.length ? `${total.toFixed(2)} MCM` : '—'}</span></div>
        </div>
      </aside>
    </div>
  );
}

function LineChart({
  series,
  startAt,
  unit,
  xKind
}: {
  series: { x: string; y: number; full: string; ahead: boolean }[];
  startAt: number;
  unit: string;
  xKind: 'day' | 'hour';
}) {
  const w = 920;
  const h = 420;
  const pad = { l: 58, r: 18, t: 18, b: 42 };
  const last = startAt >= 0 ? startAt : Math.max(0, series.length - 1);
  const [hover, setHover] = useState<number | null>(last);
  const ys = series.map((p) => p.y);
  const ymin = 0;
  const ymax = Math.max(0.01, ...ys) * 1.12;
  const n = Math.max(series.length, 1);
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
  const a = series[i];
  const average = series.length ? series.reduce((s, p) => s + p.y, 0) / series.length : 0;

  return (
    <div className="at-chart-card">
      <div className="at-chart-main">
        <div className="at-chart-legend">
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
          <path className="at-area" d={area(series)} fill="url(#wetFill)" />
          <path
            className="at-draw at-draw-wet"
            d={line(series)}
            fill="none"
            stroke="#c4b5fd"
            strokeWidth="2.6"
            filter="url(#etGlow)"
          />
          {series.map((p, idx) => (
            <g key={`${p.x}-${idx}`}>
              <circle
                className={i === idx ? 'at-dot on' : 'at-dot'}
                cx={xAt(idx)}
                cy={yAt(p.y)}
                r={i === idx ? 6.5 : 3.2}
                fill="#c4b5fd"
                stroke={i === idx ? '#0b1220' : 'none'}
                strokeWidth={i === idx ? 2 : 0}
              />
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
          {xKind === 'hour' ? 'This hour' : 'This day'}
          {a?.ahead ? ' · forecast' : ''}
        </p>
        <h3 key={a?.full}>{a?.full ?? '—'}</h3>
        <div className="at-read-val wet">
          <span>WET0</span>
          <b key={`wet-${i}`}>
            {a ? a.y.toFixed(2) : '—'} <small>{unit}</small>
          </b>
        </div>
        <div className="at-read-avg">
          Average on this chart
          <div>
            <span>WET0 {average.toFixed(2)}</span>
          </div>
        </div>
      </aside>
    </div>
  );
}
