// A small window of candles around one trade, for the chart snapshot in the backtest list.
import type { SmcTrade } from "./smcsetup";
import type { Bar } from "./types";

export type MiniChart = { step: number; bars: [number, number, number, number, number][] }; // [t, o, h, l, c]

const FACTORS = [1, 2, 3, 5, 10, 15, 30, 60, 120, 240];

function firstAtOrAfter(bars: Bar[], t: number) {
  let lo = 0, hi = bars.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (bars[m].t < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Candles from a little before the setup (or its sweep / 15M retest) to a little after the exit.
 *  Long trades are drawn on a higher timeframe so the snapshot stays at most `maxBars` candles. */
export function tradeWindow(bars: Bar[], step: number, t: SmcTrade, decimals: number, maxBars = 150): MiniChart {
  const anchor = Math.min(t.created, t.htfZone?.tapT ?? Infinity, t.sweep?.t ?? Infinity);
  const end = t.exitTime ?? bars[bars.length - 1]?.t ?? t.created;
  const span = Math.max(end - anchor, step);
  // Pick the candle size first, then pad by candles of that size.
  const k = FACTORS.find((f) => span / (step * f) + 45 <= maxBars) ?? FACTORS[FACTORS.length - 1];
  const sz = step * k;
  const i0 = firstAtOrAfter(bars, anchor - 30 * sz);
  const i1 = firstAtOrAfter(bars, end + 15 * sz + 1);
  const p = 10 ** decimals;
  const r = (x: number) => Math.round(x * p) / p;
  const out: MiniChart["bars"] = [];
  for (let i = i0; i < i1; i++) {
    const b = bars[i];
    const bt = b.t - (b.t % sz);
    const last = out[out.length - 1];
    if (last && last[0] === bt) {
      last[2] = Math.max(last[2], b.h);
      last[3] = Math.min(last[3], b.l);
      last[4] = b.c;
    } else out.push([bt, b.o, b.h, b.l, b.c]);
  }
  return { step: sz, bars: out.map(([bt, o, h, l, c]) => [bt, r(o), r(h), r(l), r(c)]) };
}
