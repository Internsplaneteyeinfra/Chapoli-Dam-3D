import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

export const WRD_DAILY_REPORT_URL = 'https://mwrdpravah.in/damsafety/control/pdfLatestReportEng';
export const WRD_API_PATH = '/api/wrd-daily-report';

const DAM_RE = /pimpalgaon\s+jog[ae]/i;
const DATE_RE = /(\d{1,2}\/\d{1,2}\/\d{4})/;
const TIME_RE = /(\d{1,2}:\d{2}\s*[AP]M)/i;
const PCT_RE = /([\d.]+)\s*%/;
const NUM_RE = /(?<![A-Z:/])(\d+(?:\.\d+)?)/gi;

const DISK_CACHE = path.join(process.cwd(), 'node_modules', '.cache', 'wrd-pimpalgaon.json');
const PUBLIC_SNAPSHOT = path.join(process.cwd(), 'public', 'wrd-pimpalgaon.json');
const DIST_SNAPSHOT = path.join(process.cwd(), 'dist', 'wrd-pimpalgaon.json');

let cache = null;
let inflight = null;

function istDateKey(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function wrdDateToIso(d) {
  const m = String(d || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function isTodayReport(date) {
  return wrdDateToIso(date) === istDateKey();
}

function numsIn(text) {
  const out = [];
  const s = text.replace(DATE_RE, ' ').replace(TIME_RE, ' ').replace(/[\d.]+\s*%/g, ' ');
  for (const m of s.matchAll(NUM_RE)) {
    const n = Number(m[1]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function pctsIn(text) {
  return [...text.matchAll(new RegExp(PCT_RE, 'g'))].map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
}

export function parsePimpalgaonFromTokens(tokens, fetchTimestamp) {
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
    sourceUrl: WRD_DAILY_REPORT_URL,
    fetchTimestamp
  };
}

function downloadPdf(url = WRD_DAILY_REPORT_URL, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        rejectUnauthorized: false,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/pdf,*/*'
        }
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (hops > 3) {
            reject(new Error('WRD too many redirects'));
            return;
          }
          const next = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          resolve(downloadPdf(next, hops + 1));
          return;
        }
        if (!res.statusCode || res.statusCode >= 400) {
          reject(new Error(`WRD HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', reject);
    req.setTimeout(45000, () => {
      req.destroy();
      reject(new Error('WRD PDF timed out'));
    });
  });
}

async function extractTokens(pdf, pages) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdf),
    disableWorker: true,
    isEvalSupported: false,
    useSystemFonts: true
  }).promise;
  const tokens = [];
  const list =
    pages && pages.length
      ? pages.filter((p) => p >= 1 && p <= doc.numPages)
      : Array.from({ length: doc.numPages }, (_, i) => i + 1);
  for (const i of list) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const t = item.transform;
      tokens.push({ page: i, x: t[4], y: t[5], t: item.str.trim() });
    }
  }
  return tokens;
}

function remember(body, reportDate) {
  cache = { reportDate, body, at: Date.now() };
  for (const file of [DISK_CACHE, PUBLIC_SNAPSHOT, DIST_SNAPSHOT]) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    } catch {
      /* ignore */
    }
  }
}

function loadDiskCache() {
  if (cache) return;
  for (const file of [DISK_CACHE, DIST_SNAPSHOT, PUBLIC_SNAPSHOT]) {
    try {
      const body = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(body);
      cache = { reportDate: parsed.date ?? '', body, at: 0 };
      return;
    } catch {
      /* try next */
    }
  }
}

async function refreshReport() {
  if (inflight) return inflight;
  inflight = (async () => {
    const pdf = await downloadPdf();
    let tokens = await extractTokens(pdf, [7, 6, 8, 5, 9]);
    let row;
    try {
      row = parsePimpalgaonFromTokens(tokens, new Date().toISOString());
    } catch {
      tokens = await extractTokens(pdf);
      row = parsePimpalgaonFromTokens(tokens, new Date().toISOString());
    }
    const body = JSON.stringify(row);
    remember(body, row.date);
    return body;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

function shouldUseCache(force) {
  if (force || !cache) return false;
  if (!isTodayReport(cache.reportDate)) return false;
  return Date.now() - cache.at < 15 * 60 * 1000;
}

export async function wrdReportJson(force = false) {
  loadDiskCache();
  if (shouldUseCache(force)) return cache.body;
  return refreshReport();
}

export async function serveWrdApi(req, res) {
  const url = req.url ?? '';
  const force = url.includes('refresh=1');
  try {
    const body = await wrdReportJson(force);
    const stale = !isTodayReport(JSON.parse(body).date ?? '');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (stale) res.setHeader('X-WRD-Stale', '1');
    res.end(body);
  } catch (err) {
    // Say why the bulletin could not be read, in the server log and in the reply
    const reason = [err?.code, err instanceof Error ? err.message : String(err)]
      .filter(Boolean)
      .join(' ')
      .replace(/[^\x20-\x7e]+/g, ' ')
      .slice(0, 200);
    console.warn(`[wrd] could not read the daily report: ${reason}`);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.setHeader('X-WRD-Error', reason);
    if (cache?.body) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-WRD-Stale', '1');
      res.end(cache.body);
      return;
    }
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  }
}
