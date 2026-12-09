/**
 * River-rise verification: closed → G2 50% → G2 100% → G3 open → all closed.
 * Logs pool balance and captures the same River-level camera each time.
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(60000);

await page.goto(`${url}?river=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.dds-overlay', { state: 'detached', timeout: 45000 }).catch(() => {});
await page.waitForFunction(() => window.__damScene?.states?.length === 3, null, { timeout: 45000 });
await page.evaluate(() => window.__damScene.start());

const setGates = async (a, b, c) => {
  await page.evaluate(({ x, y, z }) => {
    window.__damScene.setTarget(0, x);
    window.__damScene.setTarget(1, y);
    window.__damScene.setTarget(2, z);
  }, { x: a, y: b, z: c });
};

const waitOpen = async (idx, pct) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const cur = await page.evaluate((i) => window.__damScene.states[i]?.currentOpening_pct ?? -1, idx);
    if (Math.abs(cur - pct) < 2) return;
    await page.waitForTimeout(200);
  }
  throw new Error(`Gate ${idx} did not reach ${pct}%`);
};

const waitSettle = async (label) => {
  let last = -999;
  let stable = 0;
  let dbg = null;
  for (let i = 0; i < 50; i++) {
    await page.waitForTimeout(350);
    dbg = await page.evaluate(() => window.__damScene.getWaterDebug());
    const dElev = Math.abs(dbg.elev_m - last);
    const dFlow = Math.abs((dbg.arriving_m3s ?? 0) - (dbg.outflow_m3s ?? 0));
    if (dElev < 0.04 && dFlow < 50) stable += 1;
    else stable = 0;
    last = dbg.elev_m;
    if (stable >= 3) break;
  }
  console.log(label, JSON.stringify(dbg, null, 2));
  return dbg;
};

const snap = async (name) => {
  const dest = path.join(outDir, name);
  await page.screenshot({ path: dest, fullPage: false });
  console.log('Wrote', dest);
};

await page.evaluate(() => window.__damScene.setPreset('riverLevel'));

await setGates(0, 0, 0);
await waitOpen(0, 0);
await waitOpen(1, 0);
await waitOpen(2, 0);
await page.waitForTimeout(8000);
const low = await waitSettle('settled-closed');
await snap('river-low.png');

await setGates(0, 50, 0);
await waitOpen(1, 50);
const g250 = await waitSettle('settled-G2-50');
await snap('river-g2-50.png');

await setGates(0, 100, 0);
await waitOpen(1, 100);
const g2100 = await waitSettle('settled-G2-100');
await snap('river-g2-100.png');

await setGates(0, 100, 100);
await waitOpen(2, 100);
const high = await waitSettle('settled-G2-G3-100');
await snap('river-high.png');

console.log('\n--- previously capped totals ---');
await setGates(0, 50, 85);
await waitOpen(1, 50);
await waitOpen(2, 85);
const q859 = await waitSettle('settled-859');

await setGates(0, 100, 85);
await waitOpen(1, 100);
const q1177 = await waitSettle('settled-1177');

await setGates(0, 0, 0);
await waitOpen(1, 0);
await waitOpen(2, 0);
await page.waitForTimeout(10000);
const recede = await waitSettle('settled-recede');
await snap('river-recede.png');

console.log('\nMeasured river elevations (m):');
console.log('  closed      ', low.elev_m.toFixed(2), ' meshY', low.meshWorldY_m?.toFixed(2));
console.log('  G2 50%      ', g250.elev_m.toFixed(2), ' meshY', g250.meshWorldY_m?.toFixed(2), ' Q', g250.totalQ_m3s.toFixed(2));
console.log('  G2 100%     ', g2100.elev_m.toFixed(2), ' meshY', g2100.meshWorldY_m?.toFixed(2), ' Q', g2100.totalQ_m3s.toFixed(2));
console.log('  G2+G3 100%  ', high.elev_m.toFixed(2), ' meshY', high.meshWorldY_m?.toFixed(2), ' Q', high.totalQ_m3s.toFixed(2));
console.log('  Q=859 case  ', q859.elev_m.toFixed(2), ' Q', q859.totalQ_m3s.toFixed(2));
console.log('  Q=1177 case ', q1177.elev_m.toFixed(2), ' Q', q1177.totalQ_m3s.toFixed(2));
console.log('  recede      ', recede.elev_m.toFixed(2), ' meshY', recede.meshWorldY_m?.toFixed(2));

await browser.close();
