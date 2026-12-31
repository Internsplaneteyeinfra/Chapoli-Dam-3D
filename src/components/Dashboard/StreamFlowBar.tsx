import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { fetchStreamDay, NADI_STREAMS_URL, NO_DATA, NO_WATER, WATER, type StreamDay } from '../../utils/streamFlow';
import { dayIST } from '../../utils/nadiDischarge';

const FIRST_DATE = '2021-01-01';
const LIVE_REFRESH_MS = 30 * 60_000;

/** Panels the control must not cover */
const KEEP_CLEAR =
  '.water-control-row, .kml-radar-host, .reservoir-inspector-panel, .weather-chip, [aria-label="3D Layers"], .site-selector, .ch-nav-top';

/** The free spot nearest to just above the layer toggle bar */
function place(el: HTMLElement) {
  const parent = el.offsetParent as HTMLElement | null;
  if (!parent) return;
  const area = parent.getBoundingClientRect();
  const boxes = [...document.querySelectorAll<HTMLElement>(KEEP_CLEAR)]
    .map((node) => ({ node, r: node.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && r.height > 0)
    .map(({ node, r }) => ({ bar: node.classList.contains('water-control-row'), left: r.left - area.left, right: r.right - area.left, top: r.top - area.top, bottom: r.bottom - area.top }));
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const maxX = Math.max(8, area.width - w - 8);
  const bar = boxes.find((b) => b.bar);
  const wantX = Math.min(maxX, Math.max(8, (bar ? (bar.left + bar.right) / 2 : area.width / 2) - w / 2));
  const wantY = Math.max(8, (bar ? bar.top : area.height - 110) - h - 8);
  const free = (x: number, y: number) => !boxes.some((b) => x < b.right + 6 && x + w > b.left - 6 && y < b.bottom + 6 && y + h > b.top - 6);
  // Candidate places: the wanted one, and alongside or above each panel
  const xs = [wantX, 8, maxX, ...boxes.flatMap((b) => [b.right + 8, b.left - w - 8])].filter((x) => x >= 8 && x <= maxX);
  const ys = [wantY, ...boxes.flatMap((b) => [b.top - h - 8, b.bottom + 8])].filter((y) => y >= 8 && y <= wantY);
  let x = wantX;
  let y = wantY;
  let best = Infinity;
  for (const cx of xs) {
    for (const cy of ys) {
      // Staying low, beside the toggle bar, matters more than staying centred
      const cost = Math.abs(cx - wantX) + 2 * Math.abs(cy - wantY);
      if (cost < best && free(cx, cy)) {
        best = cost;
        x = cx;
        y = cy;
      }
    }
  }
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
}

interface Props {
  /** Whether the details are open, or only the small button */
  open: boolean;
  onOpen: () => void;
  /** Kept mounted but out of sight while another window covers the view */
  hidden: boolean;
  /** null = live (today) */
  date: string | null;
  onDate: (date: string | null) => void;
  onDay: (day: StreamDay | null) => void;
  onClose: () => void;
  /** The stream chosen on the map or in 3D, if any */
  selectedId: string | null;
  onClearSelected: () => void;
}

export const StreamFlowBar: React.FC<Props> = ({ open, onOpen, hidden, date, onDate, onDay, onClose, selectedId, onClearSelected }) => {
  const [today, setToday] = useState(() => dayIST(Date.now()));
  const [tick, setTick] = useState(0);
  const [day, setDay] = useState<StreamDay | null>(null);
  const [error, setError] = useState('');
  const shown = date ?? today;
  const root = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const move = () => root.current && place(root.current);
    move();
    window.addEventListener('resize', move);
    // Panels around it open, fold and load without telling this one
    const timer = window.setInterval(move, 400);
    return () => {
      window.removeEventListener('resize', move);
      window.clearInterval(timer);
    };
  });

  // Live: ask again every half hour, and move on to the new day after midnight
  useEffect(() => {
    if (date) return;
    const again = () => {
      setToday(dayIST(Date.now()));
      setTick((n) => n + 1);
    };
    const timer = window.setInterval(again, LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [date]);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetchStreamDay(shown, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setDay(next);
        onDay(next);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setDay(null);
        onDay(null);
        setError(cause instanceof Error ? cause.message : 'Could not load the stream flow.');
      });
    return () => controller.abort();
  }, [shown, tick, onDay]);

  useEffect(() => () => onDay(null), [onDay]);

  const pick = (value: string) => {
    if (!value) return;
    const next = value < FIRST_DATE ? FIRST_DATE : value > today ? today : value;
    onDate(next === today ? null : next);
  };
  const step = (days: number) => pick(new Date(Date.parse(`${shown}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10));

  const current = day?.date === shown ? day : null;

  const stream = selectedId ? current?.streams[selectedId] : undefined;

  if (hidden) return null;
  if (!open) {
    return (
      <button type="button" ref={(el) => { root.current = el; }} className="stream-bar-open" onClick={onOpen}>
        ≋ Stream flow{current ? ` · ${current.water} with water` : ''}
      </button>
    );
  }

  return (
    <section ref={root} className="stream-bar" aria-label="Joining stream flow">
      <div className="stream-bar-row">
        <strong>Stream flow</strong>
        <button type="button" className={`stream-bar-live${date ? '' : ' on'}`} onClick={() => onDate(null)}>
          {date ? 'Back to live' : '● Live'}
        </button>
        <span className="stream-bar-date">
          <button type="button" onClick={() => step(-1)} disabled={shown <= FIRST_DATE} aria-label="Previous day">‹</button>
          <input type="date" aria-label="History date" min={FIRST_DATE} max={today} value={shown} onChange={(e) => pick(e.target.value)} />
          <button type="button" onClick={() => step(1)} disabled={shown >= today} aria-label="Next day">›</button>
        </span>
        <button type="button" className="stream-bar-x" onClick={onClose} aria-label="Close stream flow"><X size={15} /></button>
      </div>
      {stream ? (
        <div className="stream-bar-picked" role="status">
          <div>
            <strong>{stream.name}</strong>
            <button type="button" onClick={onClearSelected}>All streams</button>
          </div>
          <dl>
            <div><dt>Date</dt><dd>{shown}</dd></div>
            <div><dt>Rain</dt><dd>{stream.rain == null ? '–' : `${stream.rain.toFixed(1)} mm`}</dd></div>
            <div><dt>Discharge</dt><dd>{stream.discharge == null ? '–' : `${stream.discharge.toFixed(2)} m³/s`}</dd></div>
            <div><dt>Status</dt><dd><i style={{ background: stream.colour }} />{stream.status}</dd></div>
          </dl>
        </div>
      ) : (
        <p className="stream-bar-status" role="status">
          {error || (current
            ? `${shown}: ${current.water} streams with water (${current.inWaterArea} in the water area), ${current.total - current.water - current.noData} without, ${current.noData} no data`
            : 'Reading the flow…')}
        </p>
      )}
      <ul className="stream-bar-legend">
        <li><i style={{ background: WATER }} />water</li>
        <li><i style={{ background: NO_WATER }} />no water</li>
        <li><i style={{ background: NO_DATA }} />no data</li>
      </ul>
      <p className="stream-bar-note">
        Same streams and rule as NadiTwin; Open-Meteo model data, not gauged.{' '}
        <a href={NADI_STREAMS_URL} target="_blank" rel="noreferrer">Full page</a>
      </p>
    </section>
  );
};
