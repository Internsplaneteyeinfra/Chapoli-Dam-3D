/*
 * Water depth at chainage 0+000 as the NadiTwin digital twin has it: its water level less its river bed.
 * Only levels NadiTwin marks as live are taken. The last one is kept, so that when it does not answer
 * the last real entry is shown with its own date, never a stand-in figure.
 */
import { fetchRiverMeta, fetchRiverState } from './nadiRiver';

export interface NadiDepth {
  depth_m: number;
  level_m: number;
  bed_m: number;
  /** When NadiTwin's level was read, as dd/mm/yyyy hh:mm IST */
  at: string;
}

const STORE = 'pimpalgaon-naditwin-depth-v1';

export function readStoredNadiDepth(): NadiDepth | null {
  try {
    const d = JSON.parse(window.localStorage.getItem(STORE) ?? 'null') as NadiDepth | null;
    return d && Number.isFinite(d.depth_m) && d.at ? d : null;
  } catch {
    return null;
  }
}

export async function fetchNadiDepth(): Promise<NadiDepth> {
  const [meta, state] = await Promise.all([fetchRiverMeta(), fetchRiverState()]);
  const level = state.wse[0];
  const bed = meta.bed[0];
  if (!state.live || !Number.isFinite(level) || !Number.isFinite(bed)) throw new Error('NadiTwin has no live level right now');
  const read: NadiDepth = {
    depth_m: Math.round(Math.max(0, level - bed) * 100) / 100,
    level_m: level,
    bed_m: bed,
    at: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' }).replace(',', '')
  };
  try {
    window.localStorage.setItem(STORE, JSON.stringify(read));
  } catch {
    /* storage full or blocked: the figure is still shown */
  }
  return read;
}
