// One place that decides where the bars come from:
// - instruments with a live stream (spot FX, gold): biquote candles, the same feed the browser streams;
// - everything else, older dates, or biquote down: Yahoo.
import { getBqBars, getBqLatest } from "./biquote";
import { mergeBars } from "./params";
import { roundBars, sessionBounds } from "./strategy";
import type { Bar, Instrument, Params } from "./types";
import { getChart } from "./yahoo";

export type Intraday = {
  bars: Bar[];
  price: number;
  marketTime: number;
  name: string;
  source: "biquote" | "yahoo";
  bid?: number;
  ask?: number;
  note?: string;
};

export async function loadIntraday(symbol: string, inst: Instrument, p: Params, now: number): Promise<Intraday> {
  let note: string | undefined;
  if (inst.stream) {
    try {
      const [bars, q] = await Promise.all([getBqBars(inst.stream, "5m", 288, 3_000), getBqLatest(inst.stream)]);
      const covers = !p.date || sessionBounds(p.date, p.session).open >= bars[0].t;
      if (covers) {
        return { bars: roundBars(bars, inst.decimals), price: q.mid, marketTime: q.time, name: q.name, source: "biquote", bid: q.bid, ask: q.ask };
      }
      note = "biquote keeps only ~24 h of 5-min bars; this date uses Yahoo.";
    } catch (e) {
      note = `Live feed unavailable (${e instanceof Error ? e.message : e}); using Yahoo.`;
    }
  }
  const old = p.date && now - Date.parse(p.date) / 1000 > 4 * 86400;
  const [intra, intra60] = await Promise.all([
    getChart(symbol, "5d", "5m", 5_000),
    old ? getChart(symbol, "60d", "5m", 5 * 60_000) : Promise.resolve(null),
  ]);
  const bars = roundBars(intra60 ? mergeBars(intra60.bars, intra.bars) : intra.bars, inst.decimals);
  return { bars, price: intra.price, marketTime: intra.marketTime, name: intra.name, source: "yahoo", note };
}

export type Daily = { bars: Bar[]; tz: string; source: "biquote" | "yahoo"; price?: number; name?: string };

export async function loadDaily(symbol: string, inst: Instrument): Promise<Daily> {
  if (inst.stream) {
    try {
      const [bars, q] = await Promise.all([getBqBars(inst.stream, "1d", 500, 60_000), getBqLatest(inst.stream)]);
      if (bars.length >= 30) return { bars, tz: "UTC", source: "biquote", price: q.mid, name: q.name };
    } catch {}
  }
  const c = await getChart(symbol, "1y", "1d", 30_000);
  return { bars: c.bars, tz: c.exchangeTz, source: "yahoo", price: c.price, name: c.name };
}

/** 60 days of 5-minute bars for the Time Machine's pool (Yahoo; only % moves are used). */
export async function loadPool(symbol: string, inst: Instrument): Promise<Bar[]> {
  const [d60, d5] = await Promise.all([getChart(symbol, "60d", "5m", 5 * 60_000), getChart(symbol, "5d", "5m", 5_000)]);
  return roundBars(mergeBars(d60.bars, d5.bars), inst.decimals);
}
