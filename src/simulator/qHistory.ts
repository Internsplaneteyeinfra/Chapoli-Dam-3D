/** Ring of past discharge so downstream rows can sample delayed Q. */
export class QHistory {
  private buf: { t: number; q: number }[] = [];
  private horizon_s: number;

  constructor(horizon_s = 12) {
    this.horizon_s = horizon_s;
  }

  push(t: number, q: number) {
    this.buf.push({ t, q: Math.max(0, q) });
    const cut = t - this.horizon_s;
    while (this.buf.length > 1 && this.buf[0].t < cut) this.buf.shift();
  }

  /** Discharge at time `tPast` (seconds), linearly interpolated. Binary search: this runs for
   * every spillway row of every bay each frame over ~horizon x fps samples. */
  sample(tPast: number): number {
    const b = this.buf;
    if (!b.length) return 0;
    if (tPast <= b[0].t) return b[0].q;
    const last = b.length - 1;
    if (tPast >= b[last].t) return b[last].q;
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (b[mid].t < tPast) lo = mid;
      else hi = mid;
    }
    const a = b[lo];
    const c = b[hi];
    const u = (tPast - a.t) / Math.max(1e-6, c.t - a.t);
    return a.q + (c.q - a.q) * u;
  }
}
