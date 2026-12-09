/**
 * Capture default (Image-2 style) + aerial (Image-4 style) screenshots.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'models', 'verify');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'dam.json'), 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const url = process.env.SIM_URL || 'http://localhost:5173/simulator.html';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(60000);

await page.goto(`${url}?shot=${Date.now()}`, { waitUntil: 'networkidle' });
await page.waitForSelector('.dds-overlay', { state: 'detached', timeout: 45000 }).catch(() => {});
await page.waitForFunction(() => window.__damScene, null, { timeout: 45000 });
await page.waitForTimeout(3200);

await page.evaluate((reset) => {
  window.__damScene.setCamera(reset.position, reset.target);
}, cfg.camera.presets.reset);
await page.waitForTimeout(1500);

const releaseInfo = await page.evaluate(() => {
  const scene = window.__damScene;
  const info = [];
  scene.scene.traverse((o) => {
    if (/ReleaseFx_/i.test(o.name) && o.isGroup) {
      const sheet = o.children.find((c) => c.isMesh);
      info.push({
        name: o.name,
        groupVisible: o.visible,
        sheetVisible: sheet?.visible,
        opacity: sheet?.material?.opacity
      });
    }
  });
  return { releases: info, openings: scene.states.map((s) => s.currentOpening_pct) };
});
console.log('release state', JSON.stringify(releaseInfo, null, 2));

const defaultPath = path.join(outDir, 'default-view.png');
await page.screenshot({ path: defaultPath, fullPage: false });
console.log('Wrote', defaultPath, await page.evaluate(() => window.__damScene.getCameraPose()));

await page.evaluate((aerial) => {
  window.__damScene.setCamera(aerial.position, aerial.target);
}, cfg.camera.presets.overview);
await page.waitForTimeout(1000);

const aerialPath = path.join(outDir, 'aerial-view.png');
await page.screenshot({ path: aerialPath, fullPage: false });
console.log('Wrote', aerialPath, await page.evaluate(() => window.__damScene.getCameraPose()));

// Also keep side-view.png as aerial alias for older scripts
fs.copyFileSync(aerialPath, path.join(outDir, 'side-view.png'));

for (let gi = 0; gi < 3; gi++) {
  await page.selectOption('select[aria-label="Select gate"]', String(gi));
  for (const pct of [0, 50, 100]) {
    await page.locator('input[type="range"]').fill(String(pct));
    await page.waitForTimeout(700);
  }
}
console.log('Gate sweep 0/50/100 complete for gates 1-3');
console.log('defaults', cfg.gates.map((g) => `${g.id}:${g.defaultOpening_pct}`).join(', '));

await browser.close();
