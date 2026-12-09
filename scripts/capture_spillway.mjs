/**
 * Gate 2 0 → 25 → 50 → 100 → close. Gates 1 and 3 stay shut.
 * Fixed downstream (riverLevel) + side shots for sheet, foam, gauge, recede.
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

await page.goto(`${url}?sheet=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.dds-overlay', { state: 'detached', timeout: 45000 }).catch(() => {});
await page.waitForFunction(() => window.__damScene?.states?.length === 3, null, { timeout: 45000 });
await page.evaluate(() => window.__damScene.start());
await page.waitForTimeout(400);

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
  const g = await page.evaluate(() => {
    const gauge = window.__damScene.scene.getObjectByName('StaffGauge');
    return gauge ? { x: gauge.position.x, y: gauge.position.y, z: gauge.position.z } : null;
  });
  console.log(label, JSON.stringify({ ...d, gauge: g }));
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
await page.waitForTimeout(8000);

await page.evaluate(() => window.__damScene.setPreset('riverLevel'));
await page.waitForTimeout(400);
await dbg('g2-0-down');
await snap('sheet-down-0.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(300);
await snap('sheet-side-0.png');

await setGates(0, 25, 0);
await waitOpen(1, 25);
await waitLastRow(1, 140);
await page.waitForTimeout(1200);
await page.evaluate(() => window.__damScene.setPreset('riverLevel'));
await page.waitForTimeout(300);
await dbg('g2-25-down');
await snap('sheet-down-25.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(300);
await snap('sheet-side-25.png');

await setGates(0, 50, 0);
await waitOpen(1, 50);
await waitLastRow(1, 280);
await page.waitForTimeout(1200);
await page.evaluate(() => window.__damScene.setPreset('riverLevel'));
await page.waitForTimeout(300);
await dbg('g2-50-down');
await snap('sheet-down-50.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(300);
await snap('sheet-side-50.png');

await setGates(0, 100, 0);
await waitOpen(1, 100);
await waitLastRow(1, 580);
await page.waitForTimeout(1800);
await page.evaluate(() => window.__damScene.setPreset('riverLevel'));
await page.waitForTimeout(400);
await dbg('g2-100-down');
await snap('sheet-down-100.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(400);
await snap('sheet-side-100.png');

await setGates(0, 0, 0);
await waitOpen(1, 0);
await waitLastRowBelow(1, 8);
await page.waitForTimeout(2500);
await page.evaluate(() => window.__damScene.setPreset('riverLevel'));
await page.waitForTimeout(400);
await dbg('g2-close-down');
await snap('sheet-down-recede.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(300);
await snap('sheet-side-recede.png');

const video = page.video();
await context.close();
if (video) {
  const vpath = await video.path();
  const dest = path.join(outDir, 'sheet-cycle.webm');
  fs.copyFileSync(vpath, dest);
  console.log('Wrote', dest);
}
await browser.close();
