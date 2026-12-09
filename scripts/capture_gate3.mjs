/**
 * Gate 3 only: 25% vs 100% from the same side camera, then close.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'models', 'verify');
fs.mkdirSync(outDir, { recursive: true });

const url = process.env.SIM_URL || 'http://localhost:5173/simulator.html';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: outDir, size: { width: 1440, height: 900 } }
});
const page = await context.newPage();
page.on('pageerror', (err) => console.error('PAGEERROR', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') console.error('CONSOLE', msg.text());
});
page.setDefaultTimeout(60000);

await page.goto(`${url}?g3=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.dds-overlay', { state: 'detached', timeout: 45000 }).catch(() => {});
await page.waitForFunction(() => window.__damScene?.states?.length === 3, null, { timeout: 45000 });
await page.evaluate(() => window.__damScene.start());

const SIDE_POS = [23.6, 80.35, 49.5];
const SIDE_TGT = [12.1, 78.85, 26.5];

const setSide = async () => {
  await page.evaluate(
    ({ p, t }) => window.__damScene.setCamera(p, t),
    { p: SIDE_POS, t: SIDE_TGT }
  );
};

const setGates = async (a, b, c) => {
  await page.evaluate(
    ({ x, y, z }) => {
      window.__damScene.setTarget(0, x);
      window.__damScene.setTarget(1, y);
      window.__damScene.setTarget(2, z);
    },
    { x: a, y: b, z: c }
  );
};

const waitOpen = async (idx, pct) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const cur = await page.evaluate((i) => window.__damScene.states[i]?.currentOpening_pct ?? -1, idx);
    if (Math.abs(cur - pct) < 2) return;
    await page.waitForTimeout(200);
  }
  throw new Error(`Gate ${idx} did not reach ${pct}%`);
};

const waitLastRow = async (idx, minQ) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 40000) {
    const q = await page.evaluate((i) => window.__damScene.getWaterDebug().gates[i]?.lastRowQ ?? -1, idx);
    if (q >= minQ) return q;
    await page.waitForTimeout(250);
  }
  throw new Error(`Gate ${idx} last-row Q did not reach ${minQ}`);
};

const waitLastRowBelow = async (idx, maxQ) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 40000) {
    const q = await page.evaluate((i) => window.__damScene.getWaterDebug().gates[i]?.lastRowQ ?? 9999, idx);
    if (q <= maxQ) return q;
    await page.waitForTimeout(250);
  }
  throw new Error(`Gate ${idx} last-row Q did not fall below ${maxQ}`);
};

const dbg = async (label) => {
  const d = await page.evaluate(() => window.__damScene.getWaterDebug());
  console.log(label, JSON.stringify(d));
  return d;
};

const snap = async (name) => {
  await page.screenshot({ path: path.join(outDir, name), fullPage: false });
  console.log('Wrote', name);
};

await setGates(0, 0, 0);
await waitOpen(0, 0);
await waitOpen(1, 0);
await waitOpen(2, 0);
await waitLastRowBelow(1, 8);
await waitLastRowBelow(2, 8);
await page.waitForTimeout(1500);

await setSide();
await page.waitForTimeout(300);

await setGates(0, 0, 25);
await waitOpen(2, 25);
await waitLastRow(2, 140);
await page.waitForTimeout(900);
await setSide();
await dbg('g3-25');
await snap('g3-side-25.png');

await setGates(0, 0, 100);
await waitOpen(2, 100);
await waitLastRow(2, 580);
await page.waitForTimeout(1400);
await setSide();
await dbg('g3-100');
await snap('g3-side-100.png');

await setGates(0, 0, 0);
await waitOpen(2, 0);
await page.waitForTimeout(1800);
await setSide();
await dbg('g3-closing');
await snap('g3-side-closing.png');

await waitLastRowBelow(2, 8);
await page.waitForTimeout(2000);
await setSide();
await dbg('g3-closed');
await snap('g3-side-closed.png');

const video = page.video();
await context.close();
if (video) {
  const vpath = await video.path();
  const dest = path.join(outDir, 'g3-side-cycle.webm');
  fs.copyFileSync(vpath, dest);
  console.log('Wrote', dest);
}
await browser.close();
