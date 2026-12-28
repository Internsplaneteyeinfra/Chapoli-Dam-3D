import React, { useEffect, useState } from 'react';

const PAGE = 3;
const HOLD_MS = 5000;
const SLIDE_MS = 720;

/** Shows three KPI cards, then slides the next three in from the right, and loops. */
export function KpiCarousel({ children }: { children: React.ReactNode }) {
  const cards = React.Children.toArray(children).filter(Boolean);
  const count = cards.length;
  const loop = count > PAGE;
  const [index, setIndex] = useState(0);
  const [animate, setAnimate] = useState(true);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!loop || paused) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setAnimate(!reduce);
      setIndex((current) => current + PAGE);
    }, HOLD_MS);
    return () => window.clearInterval(id);
  }, [loop, paused]);

  useEffect(() => {
    if (!loop || index < count) return;
    const wait = animate ? SLIDE_MS + 30 : 0;
    const id = window.setTimeout(() => {
      setAnimate(false);
      setIndex((current) => current - count);
    }, wait);
    return () => window.clearTimeout(id);
  }, [animate, count, index, loop]);

  useEffect(() => {
    if (animate) return;
    const id = window.requestAnimationFrame(() => setAnimate(true));
    return () => window.cancelAnimationFrame(id);
  }, [animate]);

  const renderCard = (card: React.ReactNode, key: string) =>
    React.isValidElement(card) ? React.cloneElement(card, { key }) : card;

  return (
    <div
      className="pj-q-viewport"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div
        className={animate ? 'pj-q-track' : 'pj-q-track is-snap'}
        style={{ ['--kpi-index' as string]: index }}
      >
        {cards.map((card, i) => renderCard(card, `kpi-${i}`))}
        {loop ? cards.map((card, i) => renderCard(card, `kpi-loop-${i}`)) : null}
      </div>
    </div>
  );
}
