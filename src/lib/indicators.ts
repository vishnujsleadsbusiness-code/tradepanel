import type { Bar } from "./types";

export function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  let s = 0;
  for (let i = values.length - n; i < values.length; i++) s += values[i];
  return s / n;
}

export function smaSeries(bars: Bar[], n: number): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  let s = 0;
  for (let i = 0; i < bars.length; i++) {
    s += bars[i].c;
    if (i >= n) s -= bars[i - n].c;
    if (i >= n - 1) out.push({ t: bars[i].t, v: s / n });
  }
  return out;
}

/** Wilder's RSI, the same math as trader-scanner/scan.py. */
export function rsi(closes: number[], n = 14): number | null {
  if (closes.length < n + 1) return null;
  let ag = 0,
    al = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    ag += Math.max(d, 0);
    al += Math.max(-d, 0);
  }
  ag /= n;
  al /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (n - 1) + Math.max(d, 0)) / n;
    al = (al * (n - 1) + Math.max(-d, 0)) / n;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

/** Wilder's ATR. With fewer than n+1 bars it averages the true ranges it has. */
export function atr(bars: Bar[], n = 14): number | null {
  if (bars.length < 2) return null;
  const tr: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i],
      pc = bars[i - 1].c;
    tr.push(Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc)));
  }
  if (tr.length < n) return tr.reduce((a, b) => a + b, 0) / tr.length;
  let a = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]) / n;
  return a;
}

export type SetupTag = { key: string; label: string; bias: "bull" | "bear" | "neutral" };

export type DailyAnalysis = {
  asOf: number;
  price: number;
  change1d: number | null;
  change5d: number | null;
  change20d: number | null;
  ma20: number | null;
  ma50: number | null;
  ma200: number | null;
  rsi: number | null;
  rsiPrev: number | null;
  atr: number | null;
  atrPct: number | null;
  high20: number | null;
  low20: number | null;
  high52: number;
  low52: number;
  trend: "up" | "down" | "mixed";
  setups: SetupTag[];
};

const pct = (a: number, b: number | undefined) => (b ? (a / b - 1) * 100 : null);

/** Daily closes -> the scanner's setups (both directions) plus the usual numbers. */
export function dailyAnalysis(bars: Bar[]): DailyAnalysis | null {
  if (bars.length < 30) return null;
  const c = bars.map((b) => b.c);
  const last = c[c.length - 1];
  const prev = c[c.length - 2];
  const ma20 = sma(c, 20);
  const ma50 = sma(c, 50);
  const ma200 = sma(c, 200);
  const ma20Prev = sma(c.slice(0, -1), 20);
  const prior20 = c.slice(-21, -1);
  const hiClose20 = Math.max(...prior20);
  const loClose20 = Math.min(...prior20);
  const run = c[c.length - 6] / c[c.length - 16] - 1;
  const rng5 = (Math.max(...c.slice(-5)) - Math.min(...c.slice(-5))) / last;
  const r = rsi(c);
  const rPrev = rsi(c.slice(0, -1));
  const a = atr(bars.slice(-60));

  const setups: SetupTag[] = [];
  if (last > hiClose20) setups.push({ key: "breakout_20d", label: "20-day closing-high breakout", bias: "bull" });
  if (last < loClose20) setups.push({ key: "breakdown_20d", label: "20-day closing-low breakdown", bias: "bear" });
  if (run > 0.1 && rng5 < 0.05) setups.push({ key: "bull_flag", label: "bull flag", bias: "bull" });
  if (run < -0.1 && rng5 < 0.05) setups.push({ key: "bear_flag", label: "bear flag", bias: "bear" });
  if (ma20 && ma20Prev && prev < ma20Prev && last > ma20)
    setups.push({ key: "reclaim_ma20", label: "reclaimed the 20-day average", bias: "bull" });
  if (ma20 && ma20Prev && prev > ma20Prev && last < ma20)
    setups.push({ key: "lost_ma20", label: "lost the 20-day average", bias: "bear" });
  if (r !== null && r < 30) setups.push({ key: "oversold", label: "oversold (RSI under 30)", bias: "neutral" });
  if (rPrev !== null && rPrev < 30 && last > prev)
    setups.push({ key: "oversold_bounce", label: "oversold bounce", bias: "bull" });
  if (r !== null && r > 70) setups.push({ key: "overbought", label: "overbought (RSI over 70)", bias: "neutral" });
  if (rPrev !== null && rPrev > 70 && last < prev)
    setups.push({ key: "overbought_fade", label: "overbought fade", bias: "bear" });

  const above = [ma20, ma50, ma200].filter((m): m is number => m !== null).map((m) => last > m);
  const trend = above.every(Boolean) ? "up" : above.every((x) => !x) ? "down" : "mixed";

  const hi20 = Math.max(...bars.slice(-21, -1).map((b) => b.h));
  const lo20 = Math.min(...bars.slice(-21, -1).map((b) => b.l));
  const yr = bars.slice(-252);
  return {
    asOf: bars[bars.length - 1].t,
    price: last,
    change1d: pct(last, prev),
    change5d: pct(last, c[c.length - 6]),
    change20d: pct(last, c[c.length - 21]),
    ma20,
    ma50,
    ma200,
    rsi: r,
    rsiPrev: rPrev,
    atr: a,
    atrPct: a ? (a / last) * 100 : null,
    high20: hi20,
    low20: lo20,
    high52: Math.max(...yr.map((b) => b.h)),
    low52: Math.min(...yr.map((b) => b.l)),
    trend,
    setups,
  };
}
