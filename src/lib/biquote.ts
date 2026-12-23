// biquote.io: free spot FX / metals quotes and candles (no key). Server-side REST only;
// the live tick stream is opened by the browser straight to biquote's SignalR hub.
// Terms: free incl. commercial use; do not resell or re-serve the raw feed.
import type { Bar } from "./types";

const BASE = "https://biquote.io/api";

type Entry = { at: number; value: Promise<unknown> };
const cache = new Map<string, Entry>();
function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = fn();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "trader-web/1.0" }, cache: "no-store" });
  if (!r.ok) throw new Error(`biquote HTTP ${r.status}`);
  return (await r.json()) as T;
}

type BqBar = { openTime: string; open: number; high: number; low: number; close: number; tickVolume?: number; isOpen?: boolean };

/** Bars oldest first; includes the open (in-progress) bar. 5m keeps ~24 h, 1d ~500 days. */
export function getBqBars(symbol: string, interval: string, limit: number, ttlMs: number): Promise<Bar[]> {
  return cached(`bq:${symbol}:${interval}:${limit}`, ttlMs, async () => {
    const j = await getJson<{ bars?: BqBar[] }>(`${BASE}/${encodeURIComponent(symbol)}/ohlc?interval=${interval}&limit=${limit}`);
    const bars = (j.bars || [])
      .map((b) => ({ t: Math.floor(Date.parse(b.openTime) / 1000), o: b.open, h: b.high, l: b.low, c: b.close, v: b.tickVolume ?? 0 }))
      .filter((b) => Number.isFinite(b.t) && b.o > 0 && b.h > 0 && b.l > 0 && b.c > 0);
    bars.sort((a, b) => a.t - b.t);
    if (!bars.length) throw new Error(`biquote has no ${interval} bars for ${symbol}`);
    return bars;
  });
}

export type BqQuote = { bid: number; ask: number; mid: number; time: number; name: string; marketState: string };

export function getBqLatest(symbol: string): Promise<BqQuote> {
  return cached(`bq:latest:${symbol}`, 2_000, async () => {
    const j = await getJson<{ bid: number; ask: number; mid?: number; timestamp: string; description?: string; marketState?: string }>(
      `${BASE}/${encodeURIComponent(symbol)}`,
    );
    if (!(j.bid > 0)) throw new Error(`biquote has no quote for ${symbol}`);
    return {
      bid: j.bid,
      ask: j.ask,
      mid: j.mid ?? (j.bid + j.ask) / 2,
      time: Math.floor(Date.parse(j.timestamp) / 1000),
      name: j.description || symbol,
      marketState: j.marketState || "",
    };
  });
}
