import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  lineColour,
  loadNetwork,
  loadYear,
  NO_DATA,
  NO_WATER,
  runoff,
  shiftDay,
  stateName,
  statusText,
  streamState,
  WATER,
  type CellSeries,
  type NadiNetwork,
  type NadiStream,
  type Rule,
  type StreamYear
} from '../../utils/streamFlow';
import { dayIST } from '../../utils/nadiDischarge';

const FIRST_DATE = '2021-01-01';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);
// NadiTwin's chart colours, lightened a step for the dark panel
const RAIN = '#4c8bf5';
const FLOW = '#f2601e';
const ALL = 'ALL';

type Period = 'day' | 'month' | 'year';
type Show = 'both' | 'r' | 'q';

const fmt = (v: number | null | undefined, d: number) => (v == null ? '–' : v.toFixed(d));
const mean = (values: Array<number | null | undefined>) => {
  const v = values.filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const datesBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = shiftDay(d, 1)) out.push(d);
  return out;
};

/** The 'All streams' choice: the average of the data cells, day by day and hour by hour */
function averageSeries(cells: CellSeries[]): CellSeries {
  const out: CellSeries = { q: {}, r: {}, h: {} };
  for (const d of Object.keys(cells[0].r)) out.r[d] = mean(cells.map((c) => c.r[d]));
  for (const d of Object.keys(cells[0].q)) out.q[d] = mean(cells.map((c) => c.q[d]));
  for (const d of Object.keys(cells[0].h)) out.h[d] = cells[0].h[d].map((_, i) => mean(cells.map((c) => c.h[d]?.[i])));
  return out;
}

function download(rows: string[], name: string) {
  const url = URL.createObjectURL(new Blob(['﻿', rows.join('\n')], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- chart ---------- */

interface ChartPoint {
  label: string;
  tick: string | null;
  r: number | null;
  q: number | null;
}

const niceMax = (values: Array<number | null>) => {
  const m = Math.max(0, ...values.filter((v): v is number => v != null));
  if (!m) return 1;
  const p = 10 ** Math.floor(Math.log10(m));
  return [1, 2, 2.5, 5, 10].find((x) => x * p >= m)! * p;
};

const Chart = React.forwardRef<SVGSVGElement, { points: ChartPoint[]; show: Show; hourly: boolean; selected: string; onPick?: (label: string) => void }>(
  ({ points, show, hourly, selected, onPick }, ref) => {
    const box = useRef<HTMLDivElement | null>(null);
    const [width, setWidth] = useState(900);
    const [hover, setHover] = useState<number | null>(null);
    useEffect(() => {
      if (!box.current) return;
      const watch = new ResizeObserver(([entry]) => setWidth(Math.max(280, entry.contentRect.width)));
      watch.observe(box.current);
      return () => watch.disconnect();
    }, []);

    const H = 380;
    const left = 46;
    const right = width - 46;
    const top = 26;
    const bottom = H - 42;
    const step = (right - left) / Math.max(1, points.length);
    const maxR = niceMax(points.map((p) => p.r));
    const maxQ = niceMax(points.map((p) => p.q));
    const x = (i: number) => left + (i + 0.5) * step;
    const y = (v: number, max: number) => bottom - (v / max) * (bottom - top);
    const showR = show !== 'q';
    const showQ = show !== 'r';
    // One line per series, broken where a value is missing; dots mark the values except on the year view
    const path = (pick: (p: ChartPoint) => number | null, max: number) => {
      let pen = false;
      return points
        .map((p, i) => {
          const v = pick(p);
          if (v == null) {
            pen = false;
            return '';
          }
          const part = `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v, max).toFixed(1)}`;
          pen = true;
          return part;
        })
        .join('');
    };
    const series = [
      { key: 'r', on: showR, colour: RAIN, max: maxR, pick: (p: ChartPoint) => p.r },
      { key: 'q', on: showQ, colour: FLOW, max: maxQ, pick: (p: ChartPoint) => p.q }
    ].filter((line) => line.on);
    // Every hour is labelled when there is room for it
    const tickOf = (p: ChartPoint) => (hourly ? (step >= 34 ? p.label : p.tick) : p.tick);
    const at = hover != null && hover < points.length ? hover : null;
    const tipX = at == null ? 0 : x(at) > width - 190 ? x(at) - 176 : x(at) + 10;
    const pickAt = (clientX: number) => {
      const rect = box.current!.getBoundingClientRect();
      const i = Math.floor((clientX - rect.left - left) / step);
      return i >= 0 && i < points.length ? i : null;
    };

    return (
      <div ref={box} className="js-chart">
        <svg
          ref={ref}
          xmlns="http://www.w3.org/2000/svg"
          width={width}
          height={H}
          fontFamily="system-ui, sans-serif"
          fontSize="11"
          role="img"
          aria-label="Rainfall and discharge chart. Point at it to read a value."
          onPointerMove={(e) => setHover(pickAt(e.clientX))}
          onPointerDown={(e) => setHover(pickAt(e.clientX))}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => {
            const i = pickAt(e.clientX);
            if (i != null) onPick?.(points[i].label);
          }}
        >
          {[0, 1, 2, 3, 4, 5].map((i) => {
            const gy = bottom - ((bottom - top) * i) / 5;
            return (
              <g key={i}>
                <line x1={left} x2={right} y1={gy} y2={gy} stroke="#24404b" />
                {showR && <text x={left - 7} y={gy + 4} textAnchor="end" fill="#7dd3fc">{+((maxR * i) / 5).toPrecision(3)}</text>}
                {showQ && <text x={right + 7} y={gy + 4} fill="#fdba74">{+((maxQ * i) / 5).toPrecision(3)}</text>}
              </g>
            );
          })}
          {showR && <text x={left - 40} y={14} fill="#7dd3fc" fontWeight="700">Rain {hourly ? 'mm/h' : 'mm/day'}</text>}
          {showQ && <text x={width - 4} y={14} textAnchor="end" fill="#fdba74" fontWeight="700">Discharge m³/s</text>}
          {series.map((line) => (
            <g key={line.key}>
              <path d={path(line.pick, line.max)} fill="none" stroke={line.colour} strokeWidth="2" strokeLinejoin="round" />
              {points.length <= 62 &&
                points.map((p, i) => {
                  const v = line.pick(p);
                  return v == null ? null : <circle key={p.label} cx={x(i)} cy={y(v, line.max)} r="3" fill={line.colour} />;
                })}
            </g>
          ))}
          {points.map((p, i) => (p.label === selected ? <line key={p.label} x1={x(i)} x2={x(i)} y1={top} y2={bottom} stroke="#fbbf24" strokeDasharray="5 4" /> : null))}
          {points.map((p, i) => (tickOf(p) ? <text key={p.label} x={x(i)} y={bottom + 16} textAnchor="middle" fill="#b7cbd4">{tickOf(p)}</text> : null))}
          <text x={(left + right) / 2} y={H - 6} textAnchor="middle" fill="#8da8b6">{hourly ? 'Time (IST)' : 'Date'}</text>
          {!points.some((p) => (showR && p.r != null) || (showQ && p.q != null)) && (
            <text x={(left + right) / 2} y={(top + bottom) / 2} textAnchor="middle" fill="#b7cbd4">No data for this selection</text>
          )}
          {at != null && (
            <g pointerEvents="none">
              <line x1={x(at)} x2={x(at)} y1={top} y2={bottom} stroke="#e2e8f0" opacity="0.5" />
              <rect x={tipX} y={top + 6} width="166" height="62" rx="7" fill="#071722" stroke="#56c8f0" />
              <text x={tipX + 10} y={top + 23} fill="#7dd3fc" fontWeight="800">{points[at].label}</text>
              <text x={tipX + 10} y={top + 41} fill="#d8f3ff">Rain {fmt(points[at].r, 1)} mm/{hourly ? 'h' : 'day'}</text>
              <text x={tipX + 10} y={top + 58} fill="#d8f3ff">Discharge {fmt(points[at].q, 2)} m³/s</text>
            </g>
          )}
        </svg>
      </div>
    );
  }
);

/* ---------- map ---------- */

interface MapProps {
  net: NadiNetwork;
  rules: Array<Rule | null>;
  selected: NadiStream | null;
  grid: boolean;
  tip: (s: NadiStream) => string;
  onSelect: (id: string) => void;
}

const StreamMap: React.FC<MapProps> = ({ net, rules, selected, grid, tip, onSelect }) => {
  const host = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const lines = useRef(new Map<string, { line: L.Polyline; wet: L.Polyline | null }>());
  const halo = useRef<L.Polyline | null>(null);
  const gridLayer = useRef<L.LayerGroup | null>(null);
  const tipRef = useRef(tip);
  tipRef.current = tip;
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;

  useEffect(() => {
    const m = L.map(host.current!);
    map.current = m;
    const esri = (layer: string) =>
      L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${layer}/MapServer/tile/{z}/{y}/{x}`, {
        attribution: 'Imagery © Esri · Streams © OpenStreetMap contributors and supplied KML',
        maxZoom: 18
      });
    const satellite = esri('World_Imagery').addTo(m);
    for (const c of net.context) {
      (c.poly ? L.polygon(c.g) : L.polyline(c.g))
        .setStyle({ color: c.poly ? '#7fd4ff' : '#fff', weight: c.poly ? 1 : 4, fillOpacity: 0.25 })
        .bindTooltip(c.name)
        .addTo(m);
    }
    const water = L.imageOverlay(net.waterPng, [[19.2704, 73.7462], [19.3888, 73.8946]], { opacity: 0.65 });
    L.control.layers({ Satellite: satellite, Topographic: esri('World_Topo_Map') }, { 'Water layer (KML)': water }, { collapsed: true }).addTo(m);
    lines.current = new Map(
      net.streams.map((s) => {
        const line = L.polyline(s.g, { color: NO_WATER, weight: 2.5 }).addTo(m).on('click', () => selectRef.current(s.id));
        line.bindTooltip(() => tipRef.current(s), { sticky: true });
        const wet = s.w.length ? L.polyline(s.w, { color: WATER, weight: 2.5, interactive: false }).addTo(m) : null;
        return [s.id, { line, wet }];
      })
    );
    halo.current = L.polyline([], { color: '#fff', weight: 14, opacity: 0.9, interactive: false });
    gridLayer.current = L.layerGroup(
      net.cells.map((c, i) =>
        L.rectangle([[c.lat - 0.025, c.lon - 0.025], [c.lat + 0.025, c.lon + 0.025]], { color: '#f87171', weight: 1, fill: false, interactive: false })
          .bindTooltip(`C${i + 1}`, { permanent: true, direction: 'center' })
      )
    );
    m.fitBounds(L.latLngBounds(net.streams.flatMap((s) => s.g.flat())));
    const watch = new ResizeObserver(() => m.invalidateSize());
    watch.observe(host.current!);
    return () => {
      watch.disconnect();
      m.remove();
      map.current = null;
    };
  }, [net]);

  // Zoom to a stream when it is chosen
  useEffect(() => {
    const m = map.current;
    if (!m || !halo.current) return;
    if (!selected) {
      halo.current.remove();
      m.fitBounds(L.latLngBounds(net.streams.flatMap((s) => s.g.flat())), { animate: false });
      return;
    }
    halo.current.setLatLngs(selected.g).addTo(m);
    m.fitBounds(L.latLngBounds(selected.g.flat()), { padding: [90, 90], maxZoom: 16, animate: false });
  }, [net, selected]);

  // Colours of the chosen day
  useEffect(() => {
    for (const s of net.streams) {
      const layers = lines.current.get(s.id);
      if (!layers) continue;
      const weight = s === selected ? 7 : 2.5;
      layers.line.setStyle({ weight, color: lineColour(net, s, rules[s.cell]) });
      layers.wet?.setStyle({ weight });
    }
    if (selected) {
      const layers = lines.current.get(selected.id);
      layers?.line.bringToFront();
      layers?.wet?.bringToFront();
    }
  }, [net, rules, selected]);

  useEffect(() => {
    if (!map.current || !gridLayer.current) return;
    if (grid) gridLayer.current.addTo(map.current);
    else gridLayer.current.remove();
  }, [net, grid]);

  return <div ref={host} className="js-map" />;
};

/* ---------- panel ---------- */

export const PimpalgaonJoiningStreams: React.FC<{ onShowIn3D: (date: string, streamId: string | null) => void }> = ({ onShowIn3D }) => {
  const today = dayIST(Date.now());
  const [net, setNet] = useState<NadiNetwork | null>(null);
  const [date, setDate] = useState(today);
  const [data, setData] = useState<(StreamYear & { year: string }) | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pick, setPick] = useState(ALL);
  const [grid, setGrid] = useState(false);
  const [show, setShow] = useState<Show>('both');
  const [period, setPeriod] = useState<Period>('day');
  const chart = useRef<SVGSVGElement | null>(null);
  const forced = useRef(0);
  const year = date.slice(0, 4);
  const month = date.slice(0, 7);

  useEffect(() => {
    let off = false;
    const force = attempt !== forced.current;
    forced.current = attempt;
    setError('');
    loadNetwork()
      .then(async (network) => {
        if (off) return;
        setNet(network);
        const loaded = await loadYear(network, year, today, force);
        if (!off) setData({ ...loaded, year });
      })
      .catch((cause: unknown) => {
        if (!off) setError(cause instanceof Error ? cause.message : 'Could not load the streams.');
      });
    return () => {
      off = true;
    };
  }, [year, today, attempt]);

  const ready = data?.year === year ? data : null;
  const average = useMemo(() => (ready ? averageSeries(ready.cells) : null), [ready]);
  const rulesOn = (d: string) => (net && ready ? ready.cells.map((c) => runoff(net, c, d)) : []);
  const rules = useMemo(() => rulesOn(date), [net, ready, date]);
  const selected = useMemo(() => net?.streams.find((s) => s.id === pick) ?? null, [net, pick]);

  const monthDates = useMemo(() => {
    const lastOfMonth = shiftDay(`${month === `${year}-12` ? `${Number(year) + 1}-01` : `${year}-${String(Number(month.slice(5)) + 1).padStart(2, '0')}`}-01`, -1);
    return datesBetween(`${month}-01`, lastOfMonth < today ? lastOfMonth : today);
  }, [month, year, today]);
  const yearDates = useMemo(() => datesBetween(`${year}-01-01`, year === today.slice(0, 4) ? today : `${year}-12-31`), [year, today]);

  if (!net) return <p className={error ? 'nt-stream-error' : 'nt-stream-loading'}>{error || 'Loading the joining streams…'}</p>;

  const countOn = (dayRules: Array<Rule | null>, list = net.streams) => list.filter((s) => streamState(net, s, dayRules[s.cell]) === WATER).length;
  const setDay = (d: string) => d && setDate(d < FIRST_DATE ? FIRST_DATE : d > today ? today : d);
  const order = [ALL, ...net.streams.filter((s) => s.id[0] === 'R').map((s) => s.id), ...net.streams.filter((s) => s.id[0] !== 'R').map((s) => s.id)];
  const stepStream = (n: number) => setPick(order[(order.indexOf(pick) + n + order.length) % order.length]);

  const series = ready ? (selected ? ready.cells[selected.cell] : average!) : null;
  const rule = selected ? rules[selected.cell] : null;
  const wet = countOn(rules);
  const noData = ready ? net.streams.filter((s) => streamState(net, s, rules[s.cell]) === NO_DATA).length : 0;
  const name = selected ? `${selected.id} ${selected.name}` : 'All streams';

  const tip = (s: NadiStream) => {
    const c = ready?.cells[s.cell];
    return `<b>${s.id}</b> ${s.name}<br>${date}<br>Rain ${fmt(c?.r[date], 1)} mm<br>Discharge ${fmt(c?.q[date], 2)} m³/s<br>Cell C${s.cell + 1}<br>${statusText(net, s, rules[s.cell])}`;
  };

  let points: ChartPoint[] = [];
  if (series) {
    if (period === 'day') {
      // Discharge has one value a day; hours are joined from noon to noon
      const q = series.q[date] ?? null;
      const before = series.q[shiftDay(date, -1)] ?? null;
      const after = series.q[shiftDay(date, 1)] ?? null;
      points = HOURS.map((label, h) => {
        const offset = (h - 12) / 24;
        const a = offset < 0 ? before : q;
        const b = offset < 0 ? q : after;
        const t = offset < 0 ? offset + 1 : offset;
        const value = q == null ? null : a == null ? b : b == null ? a : a + (b - a) * t;
        return { label, tick: h % 3 === 0 ? label : null, r: series.h[date]?.[h] ?? null, q: value };
      });
    } else {
      const days = period === 'month' ? monthDates : yearDates;
      points = days.map((d, i) => ({
        label: d,
        tick: period === 'month' ? (i % 2 === 0 ? d.slice(8) : null) : d.endsWith('-01') ? MONTHS[Number(d.slice(5, 7)) - 1] : null,
        r: series.r[d] ?? null,
        q: series.q[d] ?? null
      }));
    }
  }

  const rainType = (c: CellSeries, d: string) => (c.r[d] == null ? 'unavailable' : d === today ? 'provisional estimate' : d < '2026' ? 'reanalysis estimate' : 'forecast-model estimate');
  const flowType = (c: CellSeries, d: string) => (c.q[d] == null ? 'unavailable' : d === today ? 'provisional estimate' : 'modelled estimate');

  const quote = (t: string) => `"${t.replace(/"/g, '""')}"`;
  const HEAD = 'stream_id,stream_name,date,rainfall_mm_per_day,discharge_m3_per_s,rainfall_data_type,discharge_data_type,water_status,water_status_basis,data_cell,streams_sharing_cell,midpoint_lat,midpoint_lon';
  const csvRows = (rows: string[], loaded: StreamYear, days: string[], streams: Array<NadiStream | null>) => {
    const avg = streams.includes(null) ? averageSeries(loaded.cells) : null;
    for (const d of days) {
      const dayRules = loaded.cells.map((c) => runoff(net, c, d));
      for (const s of streams) {
        const c = s ? loaded.cells[s.cell] : avg!;
        const basis = !s ? 'average of data cells' : net.always.has(s.id) ? 'always water (user specified)' : s.wm > 0 ? 'inside dam water (always)' : 'rainfall-runoff threshold';
        rows.push([
          s?.id ?? ALL, quote(s?.name ?? 'All streams'), d, c.r[d] ?? '', c.q[d] ?? '', rainType(c, d), flowType(c, d),
          s ? stateName(streamState(net, s, dayRules[s.cell])) : `${countOn(dayRules)} streams with water`,
          basis, s ? `C${s.cell + 1}` : 'all', s ? net.cells[s.cell].n : net.streams.length,
          s ? s.mid[0].toFixed(6) : '', s ? s.mid[1].toFixed(6) : ''
        ].join(','));
      }
    }
  };
  const csvAllYears = async (label: string, write: (loaded: StreamYear, days: string[]) => void) => {
    try {
      for (let y = 2021; y <= Number(today.slice(0, 4)); y++) {
        setBusy(`Fetching ${y} for the CSV…`);
        const loaded = await loadYear(net, String(y), today);
        write(loaded, datesBetween(`${y}-01-01`, String(y) === today.slice(0, 4) ? today : `${y}-12-31`));
      }
      setBusy('');
      return true;
    } catch (cause) {
      setBusy(`${label} could not be made: ${cause instanceof Error ? cause.message : 'loading failed'}`);
      return false;
    }
  };

  const csvMonth = () => {
    const rows = [HEAD];
    csvRows(rows, ready!, monthDates, net.streams);
    download(rows, `pimpalgaon_joge_${month}.csv`);
  };
  const csvYear = () => {
    const rows = [HEAD];
    csvRows(rows, ready!, yearDates, net.streams);
    download(rows, `pimpalgaon_joge_${year}.csv`);
  };
  const csvStream = async () => {
    const rows = [HEAD];
    if (await csvAllYears('The CSV', (loaded, days) => csvRows(rows, loaded, days, [selected]))) download(rows, `${pick}_${FIRST_DATE}_to_${today}.csv`);
  };
  const csvCells = async () => {
    const rows = ['data_cell,stream_ids_in_cell,date,rainfall_mm_per_day,discharge_m3_per_s,rainfall_data_type,discharge_data_type'];
    const perCell: string[][] = net.cells.map(() => []);
    const done = await csvAllYears('The CSV', (loaded, days) => {
      loaded.cells.forEach((c, i) => {
        for (const d of days) perCell[i].push([`C${i + 1}`, '', d, c.r[d] ?? '', c.q[d] ?? '', rainType(c, d), flowType(c, d)].join(','));
      });
    });
    if (!done) return;
    perCell.forEach((list, i) => {
      if (list.length) list[0] = list[0].replace(',,', `,${quote(net.streams.filter((s) => s.cell === i).map((s) => s.id).join(' '))},`);
      rows.push(...list);
    });
    download(rows, `data_cells_${FIRST_DATE}_to_${today}.csv`);
  };

  const savePng = () => {
    const svg = chart.current;
    if (!svg) return;
    const w = svg.width.baseVal.value;
    const h = svg.height.baseVal.value;
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w * 2;
      canvas.height = (h + 26) * 2;
      const g = canvas.getContext('2d')!;
      g.scale(2, 2);
      g.fillStyle = '#10232d';
      g.fillRect(0, 0, w, h + 26);
      g.fillStyle = '#edf7fa';
      g.font = 'bold 13px system-ui, sans-serif';
      g.fillText(`Pimpalgaon Joge: ${name}, ${period === 'day' ? `${date}, hourly` : period === 'month' ? month : year} · Open-Meteo model estimates`, 10, 17);
      g.drawImage(img, 0, 26);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob!);
        a.download = `${pick}_${show}_${period === 'day' ? date : period === 'month' ? month : year}.png`;
        a.click();
        URL.revokeObjectURL(a.href);
      });
    };
    img.src = url;
  };

  const years: string[] = [];
  for (let y = 2021; y <= Number(today.slice(0, 4)); y++) years.push(String(y));
  return (
    <section className="nt-stream-explorer" aria-label="Joining streams">
      <div className="js-bar">
        <b>Year</b>
        {years.map((y) => (
          <button key={y} type="button" className={y === year ? 'on' : ''} onClick={() => setDay(date.endsWith('02-29') ? `${y}-02-28` : y + date.slice(4))}>{y}</button>
        ))}
      </div>
      <div className="js-bar">
        <b>Month</b>
        {MONTHS.map((label, i) => {
          const m = `${year}-${String(i + 1).padStart(2, '0')}`;
          return (
            <button key={label} type="button" className={m === month ? 'on' : ''} disabled={`${m}-01` > today} onClick={() => setDay(`${m}-01`)}>{label}</button>
          );
        })}
      </div>
      <div className="nt-stream-date-tools">
        <button type="button" onClick={() => setDay(shiftDay(date, -1))} aria-label="Previous day">‹</button>
        <label>Date <input type="date" min={FIRST_DATE} max={today} value={date} onChange={(e) => setDay(e.target.value)} /></label>
        <button type="button" onClick={() => setDay(shiftDay(date, 1))} aria-label="Next day">›</button>
        <input type="range" aria-label="Day of the year" min={0} max={Math.max(1, yearDates.length - 1)} value={Math.max(0, yearDates.indexOf(date))} onChange={(e) => setDay(yearDates[Number(e.target.value)])} />
        <button type="button" className={date === today ? 'on' : ''} onClick={() => setDate(today)}>Live</button>
        <button type="button" onClick={() => onShowIn3D(date, selected?.id ?? null)}>See in 3D</button>
      </div>
      <p className="js-rule">
        <i style={{ background: WATER }} />water <i style={{ background: NO_WATER }} />no water <i style={{ background: NO_DATA }} />no data · Inside dam water and streams {[...net.always].join(', ')}: always blue.
        Other streams: blue only when rain is enough to run off ({net.need[0]} mm on dry ground, {net.need[1]} mm normal, {net.need[2]} mm wet, or {net.burst} mm in one hour).
      </p>

      {error && <p className="nt-stream-error" role="alert">{error}</p>}
      {!ready && !error && <p className="nt-stream-loading" role="status">Fetching {year} from Open-Meteo…</p>}

      <div className="nt-stream-summary">
        <div><span>With water · {date}</span><strong>{ready ? `${wet} of ${net.streams.length} streams` : '—'}</strong></div>
        <div><span>Without · no data</span><strong>{ready ? `${net.streams.length - wet - noData} · ${noData}` : '—'}</strong></div>
        <div><span>Rain · {selected ? selected.id : 'average'}</span><strong>{series ? `${fmt(series.r[date], 1)} mm` : '—'}</strong></div>
        <div><span>Discharge · {selected ? selected.id : 'average'}</span><strong>{series ? `${fmt(series.q[date], 2)} m³/s` : '—'}</strong></div>
      </div>

      <div className="nt-stream-tools">
        <label>Stream
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value={ALL}>All streams ({net.streams.length})</option>
            <optgroup label="Rivers, streams and canals (OpenStreetMap)">
              {net.streams.filter((s) => s.id[0] === 'R').map((s) => <option key={s.id} value={s.id}>{s.id} {s.name}</option>)}
            </optgroup>
            <optgroup label="Channel segments">
              {net.streams.filter((s) => s.id[0] !== 'R').map((s) => <option key={s.id} value={s.id}>{s.id} {s.name}</option>)}
            </optgroup>
          </select>
        </label>
        <button type="button" onClick={() => stepStream(-1)}>‹ Previous stream</button>
        <button type="button" onClick={() => stepStream(1)}>Next stream ›</button>
        <button type="button" className={grid ? 'on' : ''} aria-pressed={grid} onClick={() => setGrid(!grid)}>Data grid cells</button>
      </div>
      {selected && ready && (
        <p className="js-rule">
          <i style={{ background: streamState(net, selected, rule) }} />{statusText(net, selected, rule)}
        </p>
      )}

      <div className="js-pair">
        <div className="nt-stream-chart-card">
          <div className="nt-stream-chart-head">
            <div>
              <h3>Rainfall and discharge · {name}</h3>
              <p>
                {period === 'day' ? `${date}, hourly (discharge is interpolated from daily values)` : period === 'month' ? month : year} ·{' '}
                {selected ? `cell C${selected.cell + 1}, shared by ${net.cells[selected.cell].n} streams` : `average of ${net.cells.length} data cells`}
              </p>
            </div>
            <div className="nt-stream-zoom">
              {([['day', 'Day (hourly)'], ['month', 'Month'], ['year', 'Year']] as Array<[Period, string]>).map(([id, label]) => (
                <button key={id} type="button" className={period === id ? 'on' : ''} onClick={() => setPeriod(id)}>{label}</button>
              ))}
              <select value={show} aria-label="What the chart shows" onChange={(e) => setShow(e.target.value as Show)}>
                <option value="both">Rainfall and discharge</option>
                <option value="r">Rainfall only</option>
                <option value="q">Discharge only</option>
              </select>
              <button type="button" disabled={!ready} onClick={savePng}>Save PNG</button>
            </div>
          </div>
          <Chart ref={chart} points={points} show={show} hourly={period === 'day'} selected={period === 'day' ? '' : date} onPick={period === 'day' ? undefined : setDay} />
          <div className="nt-legend"><i style={{ background: RAIN }} />Rainfall <i style={{ background: FLOW }} />Discharge</div>
        </div>
        <StreamMap net={net} rules={rules} selected={selected} grid={grid} tip={tip} onSelect={setPick} />
      </div>

      <div className="nt-stream-tools">
        <button type="button" disabled={!ready} onClick={csvMonth}>CSV: this month, all streams</button>
        <button type="button" disabled={!ready} onClick={csvYear}>CSV: this year, all streams</button>
        <button type="button" onClick={csvStream}>CSV: 2021–today, selected stream</button>
        <button type="button" onClick={csvCells}>CSV: 2021–today, all data cells</button>
        <button type="button" onClick={() => setAttempt((n) => n + 1)}>Fetch again</button>
      </div>
      <p className="nt-stream-source" role="status">
        {busy || `Open-Meteo model estimates, not gauge measurements.${ready ? ` ${year} fetched ${new Date(ready.fetchedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.` : ''}`}
      </p>
    </section>
  );
};
