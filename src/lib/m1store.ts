// Local 1-minute history (Dukascopy bid candles saved by scripts/fetch_dukascopy.py into data/m1/).
// Used by the backtest for ranges older than Yahoo's free intraday window (1m: ~30 days, 5m: 60 days).
import fs from "node:fs";
import path from "node:path";
import type { Bar } from "./types";

const ROOT = path.join(process.cwd(), "data", "m1");
const DAY = 86400;
const cache = new Map<string, Bar[]>(); // "XAUUSD/2026-03-04" -> bars (files never change once written)

type DayFile = { t0: number; scale: number; b: [number, number, number, number, number][] };

const ymd = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

function readDay(sym: string, date: string): Bar[] {
  const key = `${sym}/${date}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let bars: Bar[] = [];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, sym, `${date}.json`), "utf8")) as DayFile;
    bars = j.b.map(([m, o, h, l, c]) => ({ t: j.t0 + m * 60, o: o / j.scale, h: h / j.scale, l: l / j.scale, c: c / j.scale, v: 0 }));
  } catch {
    return []; // not downloaded (or a weekend / holiday)
  }
  cache.set(key, bars);
  return bars;
}

/** First and last day on disk for a symbol (e.g. "XAUUSD"), or null when nothing is downloaded. */
export function storeRange(sym: string): { from: string; to: string; days: number } | null {
  let files: string[];
  try {
    files = fs.readdirSync(path.join(ROOT, sym)).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  } catch {
    return null;
  }
  if (!files.length) return null;
  return { from: files[0].slice(0, 10), to: files[files.length - 1].slice(0, 10), days: files.length };
}

/** Every stored 1-minute bar between two unix times (UTC days, inclusive). */
export function loadStoreM1(sym: string, from: number, to: number): Bar[] {
  const out: Bar[] = [];
  for (let t = from - (from % DAY); t <= to; t += DAY) for (const b of readDay(sym, ymd(t))) if (b.t >= from && b.t <= to) out.push(b);
  return out;
}
