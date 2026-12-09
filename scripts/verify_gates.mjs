import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'dam.json'), 'utf8'));

const { computeGateDischarge, liftFromOpeningPct } = await import(
  pathToFileURL(path.join(root, 'src', 'simulator', 'discharge.ts')).href
);

for (const g of cfg.gates) {
  for (const pct of [0, 50, 100]) {
    const lift = liftFromOpeningPct(pct, g.travel_m);
    const r = computeGateDischarge({
      opening_m: lift,
      width_m: g.width_m,
      sillElevation_m: cfg.geometry.sillElevation_m,
      upstreamWaterLevel_m: cfg.hydraulics.upstreamWaterLevel_m,
      downstreamWaterLevel_m: cfg.hydraulics.downstreamWaterLevel_m,
      Cd: cfg.hydraulics.Cd,
      g_m_s2: cfg.hydraulics.g_m_s2,
      minOpening_m: cfg.hydraulics.minOpening_m,
      submergenceLimit: cfg.hydraulics.submergenceLimit
    });
    console.log(`${g.id} ${pct}% lift=${lift.toFixed(2)} Q=${r.Q_m3s.toFixed(2)} ${r.regime}`);
  }
}
console.log('defaults', cfg.gates.map((g) => `${g.id}:${g.defaultOpening_pct}`).join(', '));
