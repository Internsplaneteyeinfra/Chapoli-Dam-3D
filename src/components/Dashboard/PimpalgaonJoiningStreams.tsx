import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { TributaryNetworkPayload, TributarySegment } from '../../types/tributaries';

interface DailyStreamPoint {
  date: string;
  q: number | null;
  qLo: number | null;
  qHi: number | null;
  rain: number | null;
}

interface Props {
  network: TributaryNetworkPayload;
  networkVisible: boolean;
  onToggleNetwork: (visible: boolean) => void;
}

const START_DATE = '2021-01-01';
const ZOOM_OPTIONS: Array<[string, number | null]> = [['30d', 30], ['90d', 90], ['1y', 365], ['All', null]];
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const dateMs = (date: string) => Date.parse(`${date}T12:00:00+05:30`);

function midpoint(points: [number, number][]): [number, number] {
  if (points.length < 2) return points[0] ?? [0, 0];
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  const half = lengths.reduce((a, b) => a + b, 0) / 2;
  let walked = 0;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    if (walked + length >= half) {
      const t = length ? (half - walked) / length : 0;
      return [points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t];
    }
    walked += length;
  }
  return points[points.length - 1];
}

function coordinateFor(segment: TributarySegment, origin: TributaryNetworkPayload['origin']) {
  const [x, z] = midpoint(segment.points);
  const lat = origin.lat - z / 111_320;
  const lon = origin.lon + x / (111_320 * Math.cos((origin.lat * Math.PI) / 180));
  return { lat, lon };
}

function nums(value: unknown): Array<number | null> {
  if (!Array.isArray(value)) return [];
  return value.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
}

async function fetchStreamHistory(segment: TributarySegment, network: TributaryNetworkPayload, signal: AbortSignal): Promise<DailyStreamPoint[]> {
  const { lat, lon } = coordinateFor(segment, network.origin);
  const coords = `latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`;
  const qUrl = `https://flood-api.open-meteo.com/v1/flood?${coords}&daily=river_discharge,river_discharge_median,river_discharge_p25,river_discharge_p75&cell_selection=nearest&start_date=${START_DATE}&end_date=${today()}`;
  const rainUrl = `https://archive-api.open-meteo.com/v1/archive?${coords}&daily=precipitation_sum&start_date=${START_DATE}&end_date=${today()}&timezone=Asia%2FKolkata`;
  const [qResponse, rainResponse] = await Promise.all([
    fetch(qUrl, { signal }),
    fetch(rainUrl, { signal })
  ]);
  if (!qResponse.ok) throw new Error('Historical discharge is unavailable right now. Please try again shortly.');
  const [qJson, rainJson] = await Promise.all([
    qResponse.ok ? qResponse.json() : Promise.resolve({}),
    rainResponse.ok ? rainResponse.json() : Promise.resolve({})
  ]);
  const qDaily = qJson.daily ?? {};
  const rainDaily = rainJson.daily ?? {};
  const dates: string[] = Array.isArray(qDaily.time) ? qDaily.time : Array.isArray(rainDaily.time) ? rainDaily.time : [];
  const q = nums(qDaily.river_discharge_median ?? qDaily.river_discharge);
  const qLo = nums(qDaily.river_discharge_p25 ?? qDaily.river_discharge_median ?? qDaily.river_discharge);
  const qHi = nums(qDaily.river_discharge_p75 ?? qDaily.river_discharge_median ?? qDaily.river_discharge);
  const rainTimes: string[] = Array.isArray(rainDaily.time) ? rainDaily.time : [];
  const rain = nums(rainDaily.precipitation_sum);
  const rainByDate = new Map(rainTimes.map((date, i) => [date, rain[i] ?? null]));
  const rows = dates.map((date, i) => ({ date, q: q[i] ?? null, qLo: qLo[i] ?? null, qHi: qHi[i] ?? null, rain: rainByDate.get(date) ?? null }));
  if (!rows.some((point) => point.q != null)) throw new Error('No modelled discharge history was returned for this stream location.');
  return rows;
}

function StreamHistoryChart({ points, selectedDate, zoomDays, onSelectDate }: { points: DailyStreamPoint[]; selectedDate: string; zoomDays: number | null; onSelectDate: (date: string) => void }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const W = 1000;
  const H = 300;
  const box = { x: 54, y: 14, w: 900, h: 230 };
  const end = Math.max(0, points.findIndex((p) => p.date >= selectedDate));
  const endIndex = points.length ? (points.findIndex((p) => p.date >= selectedDate) < 0 ? points.length - 1 : end) : 0;
  const startIndex = zoomDays == null ? 0 : Math.max(0, endIndex - zoomDays + 1);
  const visible = points.slice(startIndex, endIndex + 1);
  const maxQ = Math.max(0.1, ...visible.flatMap((p) => [p.q ?? 0, p.qHi ?? 0]));
  const maxRain = Math.max(1, ...visible.map((p) => p.rain ?? 0));
  const xAt = (index: number) => box.x + (visible.length <= 1 ? 0 : (index / (visible.length - 1)) * box.w);
  const yQ = (q: number) => box.y + box.h - (q / (maxQ * 1.08)) * box.h;
  const yRain = (rain: number) => box.y + box.h - (rain / (maxRain * 1.08)) * box.h;
  const line = (pick: (p: DailyStreamPoint) => number | null) => visible.map((p, i) => {
    const v = pick(p);
    return v == null ? '' : `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${yQ(v).toFixed(1)}`;
  }).filter(Boolean).join(' ');
  const upper = visible.map((p, i) => p.qHi == null ? '' : `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${yQ(p.qHi).toFixed(1)}`).filter(Boolean);
  const lower = visible.map((p, i) => p.qLo == null ? '' : `${xAt(i).toFixed(1)},${yQ(p.qLo).toFixed(1)}`).filter(Boolean).reverse();
  const band = upper.length > 1 && lower.length > 1 ? `${upper.join(' ')} L${lower.join(' L')} Z` : '';
  const selectedIndex = visible.findIndex((p) => p.date === selectedDate);
  const hoveredIndex = hoverIndex != null && hoverIndex < visible.length ? hoverIndex : null;
  const activeIndex = hoveredIndex ?? selectedIndex;
  const activePoint = hoveredIndex == null ? null : visible[hoveredIndex];
  const activeX = activeIndex >= 0 ? xAt(activeIndex) : null;
  const tooltipX = activeX == null ? box.x + 10 : activeX > box.x + box.w - 205 ? activeX - 195 : activeX + 10;
  const tickIndices = [0, Math.floor((visible.length - 1) / 3), Math.floor(((visible.length - 1) * 2) / 3), Math.max(0, visible.length - 1)];
  return (
    <svg
      ref={svgRef}
      className="nt-stream-history-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Selected joining stream daily discharge and rainfall history. Hover to inspect a date; click to select it."
      onPointerMove={(event) => {
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect || visible.length < 1) return;
        const svgX = ((event.clientX - rect.left) / rect.width) * W;
        const ratio = Math.max(0, Math.min(1, (svgX - box.x) / box.w));
        setHoverIndex(Math.round(ratio * (visible.length - 1)));
      }}
      onPointerLeave={() => setHoverIndex(null)}
      onClick={() => {
        if (activePoint) onSelectDate(activePoint.date);
      }}
    >
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={box.x} x2={box.x + box.w} y1={box.y + box.h * t} y2={box.y + box.h * t} className="nt-grid" />
          <text x={box.x - 8} y={box.y + box.h * t + 4} textAnchor="end" className="nt-axis">{(maxQ * 1.08 * (1 - t)).toFixed(2)}</text>
          <text x={box.x + box.w + 8} y={box.y + box.h * t + 4} className="nt-axis-r">{(maxRain * 1.08 * (1 - t)).toFixed(1)}</text>
        </g>
      ))}
      {visible.map((p, i) => p.rain == null || p.rain <= 0 ? null : (
        <rect key={`rain-${p.date}`} x={xAt(i) - Math.max(0.5, box.w / visible.length / 2)} y={yRain(p.rain)} width={Math.max(1, box.w / visible.length)} height={box.y + box.h - yRain(p.rain)} className="nt-rain-bar" />
      ))}
      {band ? <path d={band} className="nt-q24-band" /> : null}
      <path d={line((p) => p.q)} className="nt-qnow" />
      {activeIndex >= 0 ? <line x1={xAt(activeIndex)} x2={xAt(activeIndex)} y1={box.y} y2={box.y + box.h} className="nt-cursor" /> : null}
      {activeIndex >= 0 && visible[activeIndex]?.q != null ? <circle cx={xAt(activeIndex)} cy={yQ(visible[activeIndex].q!)} r="5" className="nt-hover-dot" /> : null}
      {activePoint && activeX != null ? (
        <g className="nt-chart-tooltip" pointerEvents="none">
          <rect x={tooltipX} y={box.y + 10} width="185" height="84" rx="7" />
          <text x={tooltipX + 10} y={box.y + 28} className="nt-chart-tooltip-date">{activePoint.date}</text>
          <text x={tooltipX + 10} y={box.y + 47}>Q {activePoint.q == null ? '—' : `${activePoint.q.toFixed(3)} m³/s`}</text>
          <text x={tooltipX + 10} y={box.y + 65}>Range {activePoint.qLo == null || activePoint.qHi == null ? '—' : `${activePoint.qLo.toFixed(3)}–${activePoint.qHi.toFixed(3)} m³/s`}</text>
          <text x={tooltipX + 10} y={box.y + 82}>Rain {activePoint.rain == null ? '—' : `${activePoint.rain.toFixed(1)} mm/day`}</text>
        </g>
      ) : null}
      <rect x={box.x} y={box.y} width={box.w} height={box.h} className="nt-frame" />
      {tickIndices.map((i) => visible[i] ? <text key={`${visible[i].date}-${i}`} x={xAt(i)} y={H - 14} textAnchor={i === 0 ? 'start' : i === visible.length - 1 ? 'end' : 'middle'} className="nt-axis">{visible[i].date}</text> : null)}
      <text x={box.x} y={H - 1} className="nt-axis">Date</text>
      <text x="15" y={box.y + box.h / 2} transform={`rotate(-90 15 ${box.y + box.h / 2})`} textAnchor="middle" className="nt-axis">Discharge m³/s</text>
      <text x={W - 5} y={box.y + box.h / 2} transform={`rotate(90 ${W - 5} ${box.y + box.h / 2})`} textAnchor="middle" className="nt-axis-r">Rain mm/day</text>
    </svg>
  );
}

export const PimpalgaonJoiningStreams: React.FC<Props> = ({ network, networkVisible, onToggleNetwork }) => {
  const segments = network.segments;
  const [streamIndex, setStreamIndex] = useState(0);
  const [selectedDate, setSelectedDate] = useState(today());
  const [zoomDays, setZoomDays] = useState<number | null>(null);
  const [history, setHistory] = useState<DailyStreamPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const cache = useRef(new Map<string, DailyStreamPoint[]>());
  const selected = segments[streamIndex];

  useEffect(() => {
    if (!selected) return;
    const cached = cache.current.get(selected.id);
    if (cached) {
      setHistory(cached);
      setError('');
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setHistory([]);
    setLoading(true);
    setError('');
    fetchStreamHistory(selected, network, controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      cache.current.set(selected.id, rows);
      setHistory(rows);
      if (rows.length && selectedDate > rows[rows.length - 1].date) setSelectedDate(rows[rows.length - 1].date);
      if (!rows.length) setError('No daily history was returned for this stream.');
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load stream history.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [selected, network]);

  const byDate = useMemo(() => history.find((p) => p.date === selectedDate) ?? null, [history, selectedDate]);
  const latestDate = history[history.length - 1]?.date ?? today();
  const dateSpan = Math.max(0, Math.round((dateMs(latestDate) - dateMs(START_DATE)) / 86_400_000));
  const sliderValue = Math.max(0, Math.min(dateSpan, Math.round((dateMs(selectedDate) - dateMs(START_DATE)) / 86_400_000)));

  const shiftStream = (delta: -1 | 1) => setStreamIndex((current) => (current + delta + segments.length) % segments.length);
  const shiftDate = (delta: number) => {
    const next = new Date(dateMs(selectedDate) + delta * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    setSelectedDate(next < START_DATE ? START_DATE : next > latestDate ? latestDate : next);
  };
  const exportCsv = () => {
    if (!selected || !history.length) return;
    const csv = ['date,stream_id,discharge_m3s,p25_m3s,p75_m3s,rain_mm_day', ...history.map((p) => `${p.date},${selected.id},${p.q ?? ''},${p.qLo ?? ''},${p.qHi ?? ''},${p.rain ?? ''}`)].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected.id}-daily-flow.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!selected) return <p className="nt-empty">No joining stream geometry is loaded.</p>;
  return (
    <section className="nt-stream-explorer" aria-label="Joining stream history">
      <div className="nt-stream-tools">
        <label>Stream
          <select value={streamIndex} onChange={(event) => setStreamIndex(Number(event.target.value))}>
            {segments.map((stream, i) => <option key={stream.id} value={i}>{stream.id} · order {stream.order} · {(stream.lengthM / 1000).toFixed(2)} km</option>)}
          </select>
        </label>
        <button type="button" onClick={() => shiftStream(-1)}>‹ Previous stream</button>
        <button type="button" onClick={() => shiftStream(1)}>Next stream ›</button>
        <button type="button" className={networkVisible ? 'on' : ''} onClick={() => onToggleNetwork(!networkVisible)}>{networkVisible ? 'Hide' : 'Show'} network in 3D</button>
        <button type="button" disabled={!history.length} onClick={exportCsv}>Export CSV</button>
      </div>
      <div className="nt-stream-date-tools">
        <button type="button" onClick={() => shiftDate(-1)} aria-label="Previous day">‹</button>
        <label>Date <input type="date" min={START_DATE} max={latestDate} value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} /></label>
        <button type="button" onClick={() => shiftDate(1)} aria-label="Next day">›</button>
        <input aria-label="History date slider" type="range" min={0} max={Math.max(1, dateSpan)} value={sliderValue} onChange={(event) => setSelectedDate(new Date(dateMs(START_DATE) + Number(event.target.value) * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))} />
        <span>{START_DATE} — {latestDate}</span>
      </div>
      <div className="nt-stream-summary">
        <div><span>Selected stream</span><strong>{selected.id}</strong></div>
        <div><span>Length · Strahler order</span><strong>{(selected.lengthM / 1000).toFixed(2)} km · {selected.order}</strong></div>
        <div><span>Discharge · {selectedDate}</span><strong>{byDate?.q == null ? '—' : `${byDate.q.toFixed(3)} m³/s`}</strong></div>
        <div><span>Rain · {selectedDate}</span><strong>{byDate?.rain == null ? '—' : `${byDate.rain.toFixed(1)} mm/day`}</strong></div>
      </div>
      <div className="nt-stream-chart-card">
        <div className="nt-stream-chart-head">
          <div><h3>{selected.id} · daily flow history</h3><p>Modelled discharge at the stream midpoint · {loading ? 'loading…' : `${history.length.toLocaleString()} daily records`}</p></div>
          <div className="nt-stream-zoom" aria-label="Flow history zoom">
            {ZOOM_OPTIONS.map(([label, days]) => <button key={label} type="button" className={zoomDays === days ? 'on' : ''} onClick={() => setZoomDays(days)}>{label}</button>)}
          </div>
        </div>
        {error ? <p className="nt-stream-error">{error}</p> : history.length ? <StreamHistoryChart points={history} selectedDate={selectedDate} zoomDays={zoomDays} onSelectDate={setSelectedDate} /> : <div className="nt-stream-loading">{loading ? 'Loading historical discharge and rainfall…' : 'Select a stream to load its history.'}</div>}
        <div className="nt-legend nt-stream-legend"><i className="lg-q" /> Daily discharge <i className="lg-q24" /> Model range <i className="lg-rain" /> Rainfall</div>
      </div>
      <p className="nt-stream-source">Source: Open-Meteo Flood and Archive APIs at the selected stream midpoint. Discharge is modelled grid data, not a stream gauge measurement. {network.stats.segments} joining stream lines loaded.</p>
    </section>
  );
};
