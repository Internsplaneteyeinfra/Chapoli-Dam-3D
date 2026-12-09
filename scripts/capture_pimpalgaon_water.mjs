import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'models', 'verify');
fs.mkdirSync(outDir, { recursive: true });

const url = process.env.SIM_URL || 'http://localhost:5173/?site=pimpalgaon';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.setDefaultTimeout(120000);
page.on('pageerror', (err) => console.error('PAGEERROR', err.message));

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__pimpalgaonWater, null, { timeout: 90000 });
await page.waitForTimeout(4000);

await page.getByRole('button', { name: /Dam/i }).first().click().catch(() => {});
await page.waitForTimeout(1500);

await page.evaluate(() => {
  window.__pimpalgaonWater.setWater(686.93);
  window.__pimpalgaonWater.setAll(0);
});
await page.waitForTimeout(1200);

const snap = async (name) => {
  const dbg = await page.evaluate(() => window.__pimpalgaonWater.get());
  console.log(name, JSON.stringify(dbg.map((g) => ({ id: g.id, pct: g.openingPct, q: +g.q_m3s.toFixed(2) }))));
  await page.screenshot({
    path: path.join(outDir, name),
    fullPage: false,
    timeout: 20000,
    animations: 'disabled'
  });
  console.log('Wrote', name);
};

await snap('pj-zero.png');

await page.evaluate(() => window.__pimpalgaonWater.setAll(18));
await page.waitForTimeout(1800);
await snap('pj-low.png');

await page.evaluate(() => {
  window.__pimpalgaonWater.setAll(0);
  window.__pimpalgaonWater.setOne(1, 100);
  window.__pimpalgaonWater.setOne(3, 55);
});
await page.waitForTimeout(1800);
await snap('pj-independent.png');

await page.evaluate(() => window.__pimpalgaonWater.setAll(55));
await page.waitForTimeout(1800);
await snap('pj-medium.png');

await page.evaluate(() => window.__pimpalgaonWater.setAll(100));
await page.waitForTimeout(2200);
await snap('pj-high.png');

await page.evaluate(() => window.__pimpalgaonWater.setAll(0));
await page.waitForTimeout(1800);
await snap('pj-zero-after.png');

await browser.close();
