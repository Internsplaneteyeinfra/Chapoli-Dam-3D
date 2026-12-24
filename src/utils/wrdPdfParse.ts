export const WRD_DAILY_REPORT_URL = 'https://mwrdpravah.in/damsafety/control/pdfLatestReportEng';

export type WrdToken = { page: number; x: number; y: number; t: string };

const DAM_RE = /pimpalgaon\s+jog[ae]/i;
const DATE_RE = /(\d{1,2}\/\d{1,2}\/\d{4})/;
const TIME_RE = /(\d{1,2}:\d{2}\s*[AP]M)/i;
const PCT_RE = /([\d.]+)\s*%/;
const NUM_RE = /(?<![A-Z:/])(\d+(?:\.\d+)?)/gi;

function wrdDateToIso(d: string): string {
  const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function numsIn(text: string): number[] {
  const out: number[] = [];
  const s = text.replace(DATE_RE, ' ').replace(TIME_RE, ' ').replace(/[\d.]+\s*%/g, ' ');
  for (const m of s.matchAll(NUM_RE)) {
    const n = Number(m[1]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function pctsIn(text: string): number[] {
  return [...text.matchAll(new RegExp(PCT_RE, 'g'))].map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
}

export function parsePimpalgaonFromTokens(
  tokens: WrdToken[],
  fetchTimestamp: string,
  sourceUrl = WRD_DAILY_REPORT_URL
) {
  const name = tokens.find((tok) => DAM_RE.test(tok.t));
  if (!name) throw new Error('Pimpalgaon Joga / Joge not found in the WRD PDF');
  const found = tokens
    .filter((tok) => tok.page === name.page && Math.abs(tok.y - name.y) < 6)
    .sort((a, b) => a.x - b.x);
  const line = found.map((t) => t.t).join(' ');
  const dates = [...line.matchAll(new RegExp(DATE_RE, 'g'))].map((m) => m[1]);
  const date =
    dates.sort((a, b) => wrdDateToIso(b).localeCompare(wrdDateToIso(a)))[0] ??
    tokens
      .filter((tok) => tok.page === name.page)
      .map((tok) => tok.t)
      .join(' ')
      .match(DATE_RE)?.[1] ??
    '';
  const time = line.match(TIME_RE)?.[1]?.replace(/\s+/g, ' ') ?? '';
  const vols = numsIn(line);
  const pcts = pctsIn(line);
  if (vols.length < 5 || pcts.length < 2) {
    throw new Error(`Could not parse Pimpalgaon WRD row: ${line.slice(0, 200)}`);
  }
  return {
    damName: 'Pimpalgaon Joge',
    district: 'Pune',
    srNo: 6,
    date,
    time,
    designedDead_mcm: vols[vols.length - 5],
    designedLive_mcm: vols[vols.length - 4],
    designedGross_mcm: vols[vols.length - 3],
    todayLive_mcm: vols[vols.length - 2],
    todayGross_mcm: vols[vols.length - 1],
    todayLivePercent: pcts[pcts.length - 2],
    lastYearLivePercent: pcts[pcts.length - 1],
    sourceUrl,
    fetchTimestamp
  };
}
