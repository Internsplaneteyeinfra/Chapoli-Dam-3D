import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { WRD_API_PATH, WRD_DAILY_REPORT_URL } from './src/utils/wrdDailyReport';

const DAM_RE = /pimpalgaon\s+jog[ae]/i;
const DATE_RE = /(\d{1,2}\/\d{1,2}\/\d{4})/;
const TIME_RE = /(\d{1,2}:\d{2}\s*[AP]M)/i;
const PCT_RE = /([\d.]+)\s*%/;
const NUM_RE = /(?<![A-Z:/])(\d+(?:\.\d+)?)/gi;

type Token = { page: number; x: number; y: number; t: string };

let cache: { istDate: string; reportDate: string; body: string; at: number } | null = null;

function istDateKey(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function wrdDateToIso(d: string): string {
  const m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

const DISK_CACHE = path.join(process.cwd(), 'node_modules', '.cache', 'wrd-pimpalgaon.json');
let inflight: Promise<string> | null = null;

function isTodayReport(date: string): boolean {
  return wrdDateToIso(date) === istDateKey();
}

function shouldUseCache(force: boolean): boolean {
  if (force || !cache) return false;
  const age = Date.now() - cache.at;
  if (!isTodayReport(cache.reportDate)) return false;
  return age < 15 * 60 * 1000;
}

function downloadPdf(url = WRD_DAILY_REPORT_URL, hops = 0): Promise<Buffer> {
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
        const chunks: Buffer[] = [];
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

export function parsePimpalgaonFromTokens(tokens: Token[], fetchTimestamp: string) {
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
  const designedDead_mcm = vols[vols.length - 5];
  const designedLive_mcm = vols[vols.length - 4];
  const designedGross_mcm = vols[vols.length - 3];
  const todayLive_mcm = vols[vols.length - 2];
  const todayGross_mcm = vols[vols.length - 1];
  return {
    damName: 'Pimpalgaon Joge',
    district: 'Pune',
    srNo: 6,
    date,
    time,
    designedDead_mcm,
    designedLive_mcm,
    designedGross_mcm,
    todayLive_mcm,
    todayGross_mcm,
    todayLivePercent: pcts[pcts.length - 2],
    lastYearLivePercent: pcts[pcts.length - 1],
    sourceUrl: WRD_DAILY_REPORT_URL,
    fetchTimestamp
  };
}

async function extractTokens(pdf: Buffer, pages?: number[]): Promise<Token[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(pdf),
    disableWorker: true,
    isEvalSupported: false,
    useSystemFonts: true
  }).promise;
  const tokens: Token[] = [];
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

const PUBLIC_SNAPSHOT = path.join(process.cwd(), 'public', 'wrd-pimpalgaon.json');

function remember(body: string, reportDate: string) {
  cache = { istDate: istDateKey(), reportDate, body, at: Date.now() };
  try {
    fs.mkdirSync(path.dirname(DISK_CACHE), { recursive: true });
    fs.writeFileSync(DISK_CACHE, body);
    fs.writeFileSync(PUBLIC_SNAPSHOT, body);
  } catch {
    /* ignore disk cache errors */
  }
}

function loadDiskCache() {
  if (cache) return;
  try {
    const body = fs.readFileSync(DISK_CACHE, 'utf8');
    const parsed = JSON.parse(body) as { date?: string };
    cache = {
      istDate: wrdDateToIso(parsed.date ?? '') || istDateKey(),
      reportDate: parsed.date ?? '',
      body,
      at: 0
    };
  } catch {
    /* no disk cache */
  }
}

async function refreshReport(): Promise<string> {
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

function jsonOk(res: ServerResponse, body: string, stale = false) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (stale) res.setHeader('X-WRD-Stale', '1');
  res.end(body);
}

async function serveReport(res: ServerResponse, force: boolean) {
  loadDiskCache();
  try {
    if (shouldUseCache(force)) {
      jsonOk(res, cache!.body);
      return;
    }
    const body = await refreshReport();
    jsonOk(res, body, !isTodayReport(JSON.parse(body).date ?? ''));
  } catch (err) {
    if (cache?.body) {
      jsonOk(res, cache.body, true);
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: msg }));
  }
}

function nadiTwinProxy(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = req.url ?? '';
  if (!url.startsWith('/naditwin/')) {
    next();
    return;
  }
  const dest = `https://naditwin-production.up.railway.app${url.slice('/naditwin'.length)}`;
  const up = https.get(
    dest,
    { headers: { 'User-Agent': 'PimpalgaonJogaDigitalTwin/1.0' } },
    (incoming) => {
      res.statusCode = incoming.statusCode ?? 502;
      const ctype = incoming.headers['content-type'];
      if (ctype) res.setHeader('Content-Type', ctype);
      incoming.pipe(res);
    }
  );
  up.on('error', () => {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":false}');
  });
  up.setTimeout(25000, () => {
    up.destroy();
    if (!res.headersSent) {
      res.statusCode = 504;
      res.end('{"ok":false}');
    }
  });
}

function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = req.url ?? '';
  const path = url.split('?')[0];
  if (path !== WRD_API_PATH) {
    next();
    return;
  }
  const force = url.includes('refresh=1');
  void serveReport(res, force);
}

function attachWrd(server: { middlewares: { use: (fn: typeof middleware) => void } }) {
  server.middlewares.use(nadiTwinProxy);
  server.middlewares.use(middleware);
}

export function wrdDailyReportPlugin(): Plugin {
  return {
    name: 'wrd-daily-report',
    configureServer(server) {
      attachWrd(server);
    },
    configurePreviewServer(server) {
      attachWrd(server);
      return () => attachWrd(server);
    }
  };
}
