// Chart history for any timeframe. Streamable symbols: biquote's rolling window (spot, live) for the
// recent bars, Yahoo for older bars. For gold, Yahoo only has COMEX futures, so the older bars are
// shifted by the futures-to-spot gap measured on the bars the two feeds share.
import { getBqBars } from "./biquote";
import { roundBars } from "./strategy";
import { tfById, type Timeframe } from "./timeframes";
import type { Bar, Instrument } from "./types";
import { getChart, getChartPeriod } from "./yahoo";

export type ChartBars = { bars: Bar[]; tf: Timeframe; source: string; basis: number | null; note: string | null };

export function aggregate(bars: Bar[], step: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = b.t - (b.t % step);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.v += b.v;
    } else out.push({ ...b, t });
  }
  return out;
}

const DAY = 86400;

/** Yahoo 1-minute bars from `from` (unix sec) to now: 7-day chunks, then the last 8 days in one call. */
async function yahooMinutes(symbol: string, from: number): Promise<Bar[]> {
  const now = Math.floor(Date.now() / 1000);
  // Yahoo keeps 1-minute bars for about 30 days. Chunk edges sit on UTC midnights so they cache well.
  let start = Math.max(from, now - 29 * DAY);
  start -= start % DAY;
  const tailFrom = now - 7 * DAY;
  const parts: Promise<Bar[]>[] = [];
  for (let s = start; s < tailFrom; s += 7 * DAY) parts.push(getChartPeriod(symbol, s, Math.min(s + 7 * DAY, tailFrom + DAY), "1m", 60 * 60_000).then((x) => x.bars));
  parts.push(getChart(symbol, "8d", "1m", 30_000).then((x) => x.bars));
  const byT = new Map<number, Bar>();
  for (const bars of await Promise.all(parts)) for (const b of bars) if (b.t >= start) byT.set(b.t, b);
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

async function yahooBars(symbol: string, tf: Timeframe, range?: string | { from: number }): Promise<Bar[]> {
  if (typeof range === "object") return yahooMinutes(symbol, range.from);
  const ttl = range ? 10 * 60_000 : tf.sec >= 86400 ? 10 * 60_000 : tf.sec >= 3600 ? 5 * 60_000 : 30_000;
  const c = await getChart(symbol, range ?? tf.yahoo.range, tf.yahoo.interval, ttl);
  return tf.yahoo.aggregate ? aggregate(c.bars, tf.sec) : c.bars;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** yahooRange: ask Yahoo for a longer history than the chart default (backtests);
 *  { from } (1-minute only): every 1-minute bar since that unix time, up to Yahoo's 30 days. */
export async function loadChartBars(symbol: string, inst: Instrument, tfId: string, yahooRange?: string | { from: number }): Promise<ChartBars> {
  const tf = tfById(tfId);
  if (!inst.stream) {
    const bars = await yahooBars(symbol, tf, yahooRange);
    return { bars: roundBars(bars, inst.decimals), tf, source: "Yahoo", basis: null, note: null };
  }
  const [bq, yh] = await Promise.allSettled([getBqBars(inst.stream, tf.bq, 1000, tf.sec <= 300 ? 3_000 : 15_000), yahooBars(symbol, tf, yahooRange)]);
  if (bq.status === "rejected") {
    if (yh.status === "rejected") throw yh.reason;
    return { bars: roundBars(yh.value, inst.decimals), tf, source: "Yahoo", basis: null, note: "Live feed unavailable; showing Yahoo." };
  }
  const recent = bq.value;
  if (yh.status === "rejected" || !yh.value.length) return { bars: roundBars(recent, inst.decimals), tf, source: "biquote", basis: null, note: null };

  const yBars = yh.value;
  const byT = new Map(yBars.map((b) => [b.t, b]));
  const diffs = recent.map((b) => (byT.has(b.t) ? b.c - byT.get(b.t)!.c : NaN)).filter(Number.isFinite);
  const basis = diffs.length >= 3 ? median(diffs) : recent[recent.length - 1].c - yBars[yBars.length - 1].c;
  const first = recent[0].t;
  const older = yBars
    .filter((b) => b.t < first)
    .map((b) => ({ ...b, o: b.o + basis, h: b.h + basis, l: b.l + basis, c: b.c + basis }));
  const bars = roundBars([...older, ...recent], inst.decimals);
  const big = Math.abs(basis) > recent[recent.length - 1].c * 0.001;
  return {
    bars,
    tf,
    source: older.length ? "biquote + Yahoo history" : "biquote",
    basis,
    note: older.length && big ? `Bars before ${new Date(first * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC are Yahoo ${symbol} shifted by ${basis.toFixed(inst.decimals)} to line up with spot.` : null,
  };
}

/** SMC needs three timeframes: 4H and 15M for direction and zones, 1M (since minuteFrom) for entries. */
export async function loadMtfBars(symbol: string, inst: Instrument, minuteFrom: number, range15?: string) {
  const [c4, c15, c1] = await Promise.all([loadChartBars(symbol, inst, "4h"), loadChartBars(symbol, inst, "15m", range15), loadChartBars(symbol, inst, "1m", { from: minuteFrom })]);
  return { b4: c4.bars, b15: c15.bars, b1: c1.bars, source: c1.source, note: c1.note };
}
