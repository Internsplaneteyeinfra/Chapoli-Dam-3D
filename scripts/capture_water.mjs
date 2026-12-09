/**
 * Exercise Gate 2 0→25→50→100→0 with 1 & 3 closed, then a two-gate rise.
 * Writes screenshots + optional webm via Playwright.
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
page.setDefaultTimeout(60000);

await page.goto(`${url}?water=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.dds-overlay', { state: 'detached', timeout: 45000 }).catch(() => {});
await page.waitForFunction(() => window.__damScene?.states?.length === 3, null, { timeout: 45000 });
await page.evaluate(() => window.__damScene.start());
await page.waitForTimeout(800);

const setGates = async (a, b, c) => {
  const after = await page.evaluate(({ x, y, z }) => {
    const s = window.__damScene;
    if (!s) return { err: 'no scene' };
    s.setTarget(0, x);
    s.setTarget(1, y);
    s.setTarget(2, z);
    return {
      targets: s.states.map((g) => g.targetOpening_pct),
      current: s.states.map((g) => g.currentOpening_pct)
    };
  }, { x: a, y: b, z: c });
  console.log('setGates', a, b, c, after);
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

await setGates(0, 0, 0);
await waitOpen(1, 0);
await waitOpen(2, 0);
await page.waitForTimeout(3500);

const cfg = await page.evaluate(() => {
  const raw = window.__damScene;
  return raw.cfg ? null : true;
});
void cfg;

await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(600);

const snap = async (name) => {
  const dbg = await page.evaluate(() => window.__damScene.getWaterDebug());
  console.log(name, JSON.stringify(dbg));
  await page.screenshot({ path: path.join(outDir, name), fullPage: false });
};

await snap('water-side-0.png');

await setGates(0, 25, 0);
await waitOpen(1, 25);
await page.waitForTimeout(2600);
await snap('water-side-25.png');
await page.evaluate(() => window.__damScene.setPreset('waterDown'));
await page.waitForTimeout(500);
await snap('water-down-25.png');
await page.evaluate(() => window.__damScene.setPreset('side'));
await page.waitForTimeout(400);

await setGates(0, 50, 0);
await waitOpen(1, 50);
await page.waitForTimeout(1800);
await snap('water-side-50.png');

await setGates(0, 100, 0);
await waitOpen(1, 100);
await page.waitForTimeout(2200);
await snap('water-side-100.png');
await page.evaluate(() => window.__damScene.setPreset('waterDown'));
await page.waitForTimeout(500);
const afterPool = await page.evaluate(() => window.__damScene.getWaterDebug());
console.log('pool-after-surge', JSON.stringify(afterPool));
await snap('water-down-100.png');

await setGates(0, 0, 0);
await waitOpen(1, 0);
await page.waitForTimeout(4000);
await snap('water-down-recede.png');
console.log('recede', JSON.stringify(await page.evaluate(() => window.__damScene.getWaterDebug())));

await setGates(0, 50, 50);
await waitOpen(1, 50);
await waitOpen(2, 50);
await page.waitForTimeout(4000);
await snap('water-two-gates.png');
console.log('two-gates', JSON.stringify(await page.evaluate(() => window.__damScene.getWaterDebug())));

const video = page.video();
await context.close();
if (video) {
  const vpath = await video.path();
  const dest = path.join(outDir, 'water-cycle.webm');
  fs.copyFileSync(vpath, dest);
  console.log('Wrote', dest);
}
await browser.close();
