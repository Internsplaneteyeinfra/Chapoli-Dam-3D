/**
 * A rain event, minute by minute: what runs into the reservoir, what the gates let out,
 * and what the river below carries. A screening estimate, not a calibrated hydrograph.
 */
import { NUM_GATES, elevationFor, gateDischarge } from './pimpalgaonGates';

/** 97 sq mi, from a single review paper on the Kukadi canal project: not a WRD figure */
export const CATCHMENT_KM2 = 251;
/** Share of the rain assumed to run off (wet monsoon ground) */
export const RUNOFF = 0.6;
/** Time the runoff takes to gather (minutes): the dam's catchment, and the land round the river */
const DAM_LAG = 240;
const LOCAL_LAG = 60;
/** How long the run carries on after the rain stops */
const AFTER_MIN = 12 * 60;

/** Rain durations offered: 5 min up to 74 hours */
export const DURATIONS = [5, 10, 20, 30, 40, 50, ...Array.from({ length: 74 }, (_, i) => (i + 1) * 60)];

export interface RainStep {
  /** Minutes since the rain began */
  t: number;
  raining: boolean;
  /** Into the reservoir, out through the gates, and over the top once full (m³/s) */
  inflow: number; release: number; spill: number;
  /** Rain running straight into the river below the dam (m³/s) */
  local: number;
  /** Reservoir live storage (Mcum) and level (m) */
  live: number; level: number;
  /** Water gone to the river from the dam so far (Mcum) */
  out: number;
}

export interface RainSetup {
  rate: number;
  minutes: number;
  /** Live storage at the start, and at full (Mcum) */
  start: number; capacity: number;
  /** Openings of the five gates (0–1) */
  gates: number[];
  /** Area draining straight into the river stretch (km²) */
  localKm2: number;
}

export function rainRun({ rate, minutes, start, capacity, gates, localKm2 }: RainSetup): RainStep[] {
  const full = (area: number) => (RUNOFF * rate * area) / 3.6;
  const steps: RainStep[] = [];
  let live = start;
  let inflow = 0;
  let local = 0;
  let out = 0;
  for (let t = 0; t <= minutes + AFTER_MIN; t++) {
    const raining = t < minutes;
    const level = elevationFor(live);
    const asked = Array.from({ length: NUM_GATES }, (_, i) => gateDischarge(gates[i] ?? 0, level))
      .reduce((a, b) => a + b, 0);
    const release = Math.min(asked, inflow + (live * 1e6) / 60);
    const spill = Math.max(0, (live - capacity) * 1e6 / 60 + inflow - release);
    steps.push({ t, raining, inflow, release, spill, local, live, level, out });
    live = Math.max(0, live + ((inflow - release - spill) * 60) / 1e6);
    out += ((release + spill) * 60) / 1e6;
    inflow += ((raining ? full(CATCHMENT_KM2) : 0) - inflow) * (1 - Math.exp(-1 / DAM_LAG));
    local += ((raining ? full(localKm2) : 0) - local) * (1 - Math.exp(-1 / LOCAL_LAG));
  }
  return steps;
}

export function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
