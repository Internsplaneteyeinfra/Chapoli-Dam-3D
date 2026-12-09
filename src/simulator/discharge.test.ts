/**
 * Lightweight self-check for the discharge module.
 * Run: npx --yes tsx src/simulator/discharge.test.ts
 */
import {
  computeGateDischarge,
  liftFromOpeningPct,
  sumDischarge
} from './discharge';
import {
  equilibriumStage_m,
  initialPool,
  sheetSizeFromDischarge,
  stepPool,
  type PoolConfig
} from './pool';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const base = {
  width_m: 8,
  sillElevation_m: 82,
  upstreamWaterLevel_m: 96,
  downstreamWaterLevel_m: 76,
  Cd: 0.6,
  g_m_s2: 9.80665,
  minOpening_m: 0.02,
  submergenceLimit: 0.7
};

const closed = computeGateDischarge({ ...base, opening_m: 0 });
assert(closed.Q_m3s === 0, 'closed gate must be exactly 0');
assert(closed.regime === 'closed', 'closed regime');

const halfLift = liftFromOpeningPct(50, 8);
assert(halfLift === 4, `50% of 8 m travel must be exactly 4, got ${halfLift}`);

const open = computeGateDischarge({ ...base, opening_m: 4 });
assert(open.Q_m3s > 0 && Number.isFinite(open.Q_m3s), 'open gate must produce finite Q');
assert(open.regime === 'free_flow', 'free flow regime');

const total = sumDischarge([10, 20, NaN, -5, 5]);
assert(total === 35, `sumDischarge should ignore invalid, got ${total}`);

const submerged = computeGateDischarge({
  ...base,
  downstreamWaterLevel_m: 94,
  opening_m: 2
});
assert(submerged.regime === 'unsupported_submerged', 'high submergence must be flagged');
assert(submerged.Q_m3s === 0, 'unsupported regime returns 0 demo Q');

const s25 = sheetSizeFromDischarge({ Q_m3s: 159, width_m: 5.8, velocity_m_s: 14, gap_m: 2, minThickness_m: 0.12, maxThickness_m: 8 });
const s50 = sheetSizeFromDischarge({ Q_m3s: 318, width_m: 5.8, velocity_m_s: 14, gap_m: 4, minThickness_m: 0.12, maxThickness_m: 8 });
const s100 = sheetSizeFromDischarge({ Q_m3s: 636, width_m: 5.8, velocity_m_s: 14, gap_m: 8, minThickness_m: 0.12, maxThickness_m: 8 });
assert(s25.thickness_m < s50.thickness_m, '25% sheet must be thinner than 50%');
assert(s50.thickness_m < s100.thickness_m, '50% sheet must be thinner than 100%');
assert(s25.thickness_m <= 2 + 1e-9, 'outlet thickness bounded by gate gap');

const poolCfg: PoolConfig = {
  bedElevation_m: 76,
  minElevation_m: 76,
  maxElevation_m: 83.5,
  surfaceArea_m2: 3200,
  outflowK: 115,
  timeScale: 3.2
};
const e318 = equilibriumStage_m(318.16, poolCfg);
const e636 = equilibriumStage_m(636.31, poolCfg);
const e859 = equilibriumStage_m(859.02, poolCfg);
const e1177 = equilibriumStage_m(1177.18, poolCfg);
assert(e318 > poolCfg.minElevation_m + 0.4, `G2 50% must rise, got ${e318}`);
assert(e636 > e318 + 0.4, `G2 100% (${e636}) must exceed G2 50% (${e318})`);
assert(e859 > e636, `859 m³/s (${e859}) must exceed 636 (${e636})`);
assert(e1177 > e859 + 0.35, `1177 m³/s (${e1177}) must exceed 859 (${e859}) — was capped at 79.6`);
assert(e1177 < poolCfg.maxElevation_m - 0.2, '1177 must sit below the new cap');

let pool = initialPool(poolCfg);
const start = pool.elevation_m;
for (let i = 0; i < 400; i++) pool = stepPool(pool, 0.05, 636, poolCfg);
assert(pool.elevation_m > start + 0.15, 'pool must rise with inflow');
assert(Math.abs(pool.elevation_m - e636) < 0.25, `settled 636 should near ${e636}, got ${pool.elevation_m}`);
const risen = pool.elevation_m;
for (let i = 0; i < 500; i++) pool = stepPool(pool, 0.05, 0, poolCfg);
assert(pool.elevation_m < risen - 0.05, 'pool must recede when gates close');

console.log('discharge.test.ts: all checks passed');
