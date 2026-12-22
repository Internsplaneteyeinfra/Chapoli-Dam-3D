import type { SiltSeriesPayload } from '../types/silt';

export type SiltMonthDelta = {
  prevLabel: string;
  volumeM3: number;
  volumePct: number;
  lowPts: number | null;
  direction: 'rise' | 'fall' | 'flat';
  volumeText: string;
  percentText: string;
  chipText: string;
  color: string;
};

const RISE = '#4ade80';
const FALL = '#f87171';
const FLAT = '#94a3b8';

export function formatSiltK(m3: number): string {
  return `${Math.round(m3 / 1000).toLocaleString()}k`;
}

export function siltMonthDelta(series: SiltSeriesPayload, monthKey: string): SiltMonthDelta | null {
  const i = series.timeline.findIndex(m => m.key === monthKey);
  if (i <= 0) return null;
  const prev = series.timeline[i - 1];
  const cur = series.timeline[i];
  const volumeM3 = cur.volumeM3 - prev.volumeM3;
  const volumePct = prev.volumeM3 > 0 ? (volumeM3 / prev.volumeM3) * 100 : 0;
  const direction: SiltMonthDelta['direction'] =
    Math.abs(volumePct) < 0.05 ? 'flat' : volumeM3 > 0 ? 'rise' : 'fall';
  const prevRec = series.months[prev.key];
  const curRec = series.months[cur.key];
  const lowPts =
    prevRec && curRec
      ? Math.round((curRec.classificationBreakdown.low.percent - prevRec.classificationBreakdown.low.percent) * 10) / 10
      : null;
  const absK = formatSiltK(Math.abs(volumeM3));
  const signedPct = `${volumePct >= 0 ? '+' : ''}${volumePct.toFixed(1)}%`;
  const verb = direction === 'rise' ? 'rose' : direction === 'fall' ? 'fell' : 'unchanged';
  const volumeText = direction === 'flat' ? 'unchanged' : `${verb} ${absK} m³`;
  return {
    prevLabel: prev.month,
    volumeM3,
    volumePct,
    lowPts,
    direction,
    volumeText,
    percentText: signedPct,
    chipText: direction === 'flat' ? '0%' : `${volumePct >= 0 ? '+' : ''}${Math.round(volumePct)}%`,
    color: direction === 'rise' ? RISE : direction === 'fall' ? FALL : FLAT
  };
}
