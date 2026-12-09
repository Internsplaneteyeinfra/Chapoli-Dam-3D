import { chromium } from 'playwright';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message, e.stack));
page.on('console', (m) => console.log('CONS', m.type(), m.text()));
await page.goto('http://localhost:5173/simulator.html?t=' + Date.now(), { waitUntil: 'networkidle' });
await page.waitForTimeout(5000);
console.log('eval', await page.evaluate(() => {
  const s = window.__damScene;
  if (!s) return { err: 'no scene', overlay: document.querySelector('.dds-overlay')?.textContent };
  s.start();
  s.setTarget(1, 0);
  return { openings: s.states?.map((x) => x.currentOpening_pct), targets: s.states.map((x) => x.targetOpening_pct) };
}));
await page.waitForTimeout(4000);
console.log('after', await page.evaluate(() => window.__damScene.states.map((x) => ({
  cur: x.currentOpening_pct,
  tgt: x.targetOpening_pct
}))));
await browser.close();
