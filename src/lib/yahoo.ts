// Yahoo Finance's free chart + headline endpoints (unofficial, can lag). Server side only.
import type { Bar, Chart } from "./types";

const UA = "trader-web/1.0";
const HOSTS = ["query2.finance.yahoo.com", "query1.finance.yahoo.com"];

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

async function get(url: string): Promise<Response> {
  return fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, cache: "no-store" });
}

const INTERVAL_SEC: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": 86400 };

type YahooChart = {
  chart: {
    result?: Array<{
      meta: Record<string, unknown>;
      timestamp?: number[];
      indicators: { quote: Array<{ open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[]; volume: (number | null)[] }> };
    }>;
    error?: { description?: string } | null;
  };
};

export function getChart(symbol: string, range: string, interval: string, ttlMs: number): Promise<Chart> {
  return fetchChart(symbol, `range=${range}`, interval, ttlMs);
}

/** Bars between two unix times. Yahoo serves at most 8 days of 1-minute bars per request. */
export function getChartPeriod(symbol: string, from: number, to: number, interval: string, ttlMs: number): Promise<Chart> {
  return fetchChart(symbol, `period1=${from}&period2=${to}`, interval, ttlMs);
}

function fetchChart(symbol: string, span: string, interval: string, ttlMs: number): Promise<Chart> {
  return cached(`chart:${symbol}:${span}:${interval}`, ttlMs, async () => {
    let lastErr = "";
    for (const host of HOSTS) {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?${span}&interval=${interval}&includePrePost=false`;
      const r = await get(url);
      if (r.status === 404) throw new Error(`Yahoo has no data for ${symbol}`);
      if (!r.ok) {
        lastErr = `HTTP ${r.status}`;
        continue;
      }
      const j = (await r.json()) as YahooChart;
      const res = j.chart.result?.[0];
      if (!res) throw new Error(j.chart.error?.description || `Yahoo has no data for ${symbol}`);
      const q = res.indicators.quote[0] || { open: [], high: [], low: [], close: [], volume: [] };
      const step = INTERVAL_SEC[interval] ?? 0;
      const bars: Bar[] = [];
      const ts = res.timestamp || [];
      const t0 = ts.find((x, k) => q.close[k] != null) ?? 0; // grid origin (US stock hours start at :30)
      for (let i = 0; i < ts.length; i++) {
        const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i];
        if (o == null || h == null || l == null || c == null) continue;
        // Intraday: drop the off-grid live tick (e.g. 10:58:07); it is not a bar.
        if (step && step < 86400 && (ts[i] - t0) % step !== 0) continue;
        const bar = { t: ts[i], o, h, l, c, v: q.volume[i] ?? 0 };
        if (bars.length && bars[bars.length - 1].t === bar.t) bars[bars.length - 1] = bar;
        else bars.push(bar);
      }
      const m = res.meta;
      return {
        symbol,
        name: String(m.shortName || m.longName || symbol),
        currency: String(m.currency || ""),
        exchangeTz: String(m.exchangeTimezoneName || "UTC"),
        price: Number(m.regularMarketPrice ?? bars[bars.length - 1]?.c ?? NaN),
        marketTime: Number(m.regularMarketTime ?? bars[bars.length - 1]?.t ?? 0),
        bars,
      };
    }
    throw new Error(`Yahoo is busy (${lastErr}); try again shortly`);
  });
}

export type Headline = { title: string; link: string; time: number; source: string };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .trim();
}

export function getNews(symbol: string): Promise<Headline[]> {
  return cached(`news:${symbol}`, 5 * 60_000, async () => {
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
    const r = await get(url);
    if (!r.ok) throw new Error(`news feed HTTP ${r.status}`);
    const xml = await r.text();
    const items: Headline[] = [];
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const block = m[1];
      const pick = (tag: string) => decode(block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? "");
      const link = pick("link");
      let source = "";
      try {
        source = new URL(link).hostname.replace(/^www\./, "");
      } catch {}
      items.push({ title: pick("title"), link, time: Math.floor(Date.parse(pick("pubDate")) / 1000) || 0, source });
    }
    return items.sort((a, b) => b.time - a.time);
  });
}
