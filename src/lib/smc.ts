// Smart-money concepts + ICT killzones, computed from OHLC bars (pure; runs in the browser).
// Everything is anchored to (time, price) so the chart overlay can draw it at any zoom.
import { atr } from "./indicators";
import { local } from "./tz";
import type { Bar } from "./types";

export type OBox = { id: string; kind: string; t1: number; t2: number | null; p1: number; p2: number; fill: string; stroke: string; label?: string; dashed?: boolean };
export type OLine = { id: string; kind: string; t1: number; p1: number; t2: number; p2: number; color: string; dashed?: boolean; label?: string; labelPos?: "above" | "below" };
export type OLevel = { price: number; color: string; title: string };
export type SmcResult = { boxes: OBox[]; lines: OLine[]; levels: OLevel[] };

export type SmcSettings = {
  killzones: boolean;
  structure: boolean;
  orderBlocks: boolean;
  fvg: boolean;
  levels: boolean;
  swing: number;
};

export type SmcPart = "killzones" | "structure" | "orderBlocks" | "fvg" | "levels";
export type KzDef = { id: string; name: string; on: boolean; from: string; to: string; color: string };
export type SmcOptions = {
  tz: string; // timezone the killzone times are written in
  kz: KzDef[];
  kzFrom: string; // first IST date that gets session boxes (YYYY-MM-DD)
  kzLabels: boolean;
  kzOpacity: number; // 0-100
  ob: { bull: boolean; bear: boolean; count: number; broken: boolean; labels: boolean; bullColor: string; bearColor: string; opacity: number };
  fvg: { bull: boolean; bear: boolean; count: number; minAtr: number; labels: boolean; bullColor: string; bearColor: string; opacity: number };
  st: { bos: boolean; choch: boolean; count: number; labels: boolean; bullColor: string; bearColor: string };
  lv: { pdh: boolean; asia: boolean; pdhColor: string; pdlColor: string; asiaColor: string };
  vis: Record<SmcPart, string[]>; // timeframes each part shows on
  legend: boolean; // show the indicator name in the chart legend
};

const ALL_TF = ["1m", "5m", "15m", "1h", "4h", "1d"];
// Session boxes = the three trading sessions, India time (same as src/lib/sessions.ts). One New York box.
export const SMC_DEFAULTS: SmcOptions = {
  tz: "Asia/Kolkata",
  kz: [
    { id: "asia", name: "Asia", on: true, from: "06:30", to: "09:30", color: "#6366f1" },
    { id: "london", name: "London", on: true, from: "13:30", to: "16:30", color: "#ef4444" },
    { id: "ny", name: "New York", on: true, from: "18:30", to: "21:30", color: "#22c55e" },
  ],
  kzFrom: "2026-01-01",
  kzLabels: true,
  kzOpacity: 9,
  ob: { bull: true, bear: true, count: 3, broken: false, labels: true, bullColor: "#10b981", bearColor: "#f43f5e", opacity: 18 },
  fvg: { bull: true, bear: true, count: 5, minAtr: 0.15, labels: true, bullColor: "#22c55e", bearColor: "#ef4444", opacity: 13 },
  st: { bos: true, choch: true, count: 10, labels: true, bullColor: "#22c55e", bearColor: "#ef4444" },
  lv: { pdh: true, asia: true, pdhColor: "#f87171", pdlColor: "#4ade80", asiaColor: "#a5b4fc" },
  vis: { killzones: ["1m", "5m", "15m", "1h"], structure: ALL_TF, orderBlocks: ALL_TF, fvg: ALL_TF, levels: ALL_TF },
  legend: true,
};

/** Fill in anything missing from settings saved by an older version. */
export function mergeSmcOptions(o?: Partial<SmcOptions> | null): SmcOptions {
  const d = SMC_DEFAULTS;
  if (!o) return d;
  // Settings saved before the IST sessions (NY AM / NY PM killzones in New York time) take the new sessions.
  if (Array.isArray(o.kz) && o.kz.some((k) => k.id === "nyam" || k.id === "nypm")) o = { ...o, kz: d.kz, tz: d.tz };
  return {
    ...d,
    ...o,
    kz: Array.isArray(o.kz) && o.kz.length ? o.kz.map((k, i) => ({ ...(d.kz[i] ?? d.kz[0]), ...k })) : d.kz,
    ob: { ...d.ob, ...o.ob },
    fvg: { ...d.fvg, ...o.fvg },
    st: { ...d.st, ...o.st },
    lv: { ...d.lv, ...o.lv },
    vis: { ...d.vis, ...o.vis },
  };
}

export const hexA = (hex: string, alpha: number) => {
  const h = hex.replace("#", "");
  const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
  const n = parseInt(v.slice(0, 6), 16) || 0;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, alpha))})`;
};

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return ((h || 0) % 24) * 60 + (m || 0);
};
/** Is minute-of-day m inside [from, to)? A window whose end is not after its start wraps past midnight. */
const inWindow = (m: number, from: number, to: number) => (to > from ? m >= from && m < to : m >= from || m < to);

const NY = "America/New_York";

function killzones(bars: Bar[], step: number, o: SmcOptions): OBox[] {
  if (step >= 86400 || !bars.length) return [];
  const zones = o.kz.filter((k) => k.on).map((k) => ({ ...k, f: toMin(k.from), t: toMin(k.to) }));
  if (!zones.length) return [];
  const since = /^\d{4}-\d{2}-\d{2}$/.test(o.kzFrom) ? Date.parse(`${o.kzFrom}T00:00:00+05:30`) / 1000 : 0;
  const fillA = o.kzOpacity / 100, strokeA = Math.min(1, 0.25 + fillA * 3);
  const out: OBox[] = [];
  let cur: { id: string; name: string; color: string; t1: number; t2: number; hi: number; lo: number } | null = null;
  const close = () => {
    if (cur) out.push({ id: `kz:${cur.id}:${cur.t1}`, kind: `${cur.name} killzone`, t1: cur.t1, t2: cur.t2, p1: cur.hi, p2: cur.lo, fill: hexA(cur.color, fillA), stroke: hexA(cur.color, strokeA), label: o.kzLabels ? cur.name : undefined });
    cur = null;
  };
  for (const b of bars) {
    if (b.t < since) continue;
    const m = local(b.t, o.tz).minutes;
    const z = zones.find((k) => inWindow(m, k.f, k.t));
    if (!z) {
      close();
      continue;
    }
    if (cur && cur.id === z.id && b.t - cur.t2 <= step * 2) {
      cur.t2 = b.t + step;
      cur.hi = Math.max(cur.hi, b.h);
      cur.lo = Math.min(cur.lo, b.l);
    } else {
      close();
      cur = { id: z.id, name: z.name, color: z.color, t1: b.t, t2: b.t + step, hi: b.h, lo: b.l };
    }
  }
  close();
  return out;
}

type Swing = { price: number; idx: number; crossed: boolean };
export type OB = { t: number; hi: number; lo: number; bull: boolean; alive: boolean; end: number | null; born: number };

function structure(bars: Bar[], L: number, o: SmcOptions) {
  const lines: OLine[] = [];
  const obs: OB[] = [];
  let hi: Swing | null = null;
  let lo: Swing | null = null;
  let trend = 0;
  const n = bars.length;
  for (let i = 0; i < n; i++) {
    const j = i - L;
    if (j >= L) {
      let isH = true, isL = true;
      for (let k = j - L; k <= j + L; k++) {
        if (k === j) continue;
        if (bars[k].h >= bars[j].h) isH = false;
        if (bars[k].l <= bars[j].l) isL = false;
      }
      if (isH) hi = { price: bars[j].h, idx: j, crossed: false };
      if (isL) lo = { price: bars[j].l, idx: j, crossed: false };
    }
    const b = bars[i];
    for (const ob of obs) {
      if (!ob.alive) continue;
      if ((ob.bull && b.c < ob.lo) || (!ob.bull && b.c > ob.hi)) {
        ob.alive = false;
        ob.end = b.t;
      }
    }
    if (hi && !hi.crossed && b.c > hi.price) {
      const kind = trend === -1 ? "CHoCH" : "BOS";
      trend = 1;
      hi.crossed = true;
      if (kind === "BOS" ? o.st.bos : o.st.choch) lines.push({ id: `st:${bars[hi.idx].t}:${b.t}`, kind: kind, t1: bars[hi.idx].t, p1: hi.price, t2: b.t, p2: hi.price, color: o.st.bullColor, dashed: kind === "BOS", label: o.st.labels ? kind : undefined, labelPos: "above" });
      let k0 = hi.idx;
      for (let k = hi.idx; k < i; k++) if (bars[k].l < bars[k0].l) k0 = k;
      obs.push({ t: bars[k0].t, hi: bars[k0].h, lo: bars[k0].l, bull: true, alive: true, end: null, born: b.t });
    }
    if (lo && !lo.crossed && b.c < lo.price) {
      const kind = trend === 1 ? "CHoCH" : "BOS";
      trend = -1;
      lo.crossed = true;
      if (kind === "BOS" ? o.st.bos : o.st.choch) lines.push({ id: `st:${bars[lo.idx].t}:${b.t}`, kind: kind, t1: bars[lo.idx].t, p1: lo.price, t2: b.t, p2: lo.price, color: o.st.bearColor, dashed: kind === "BOS", label: o.st.labels ? kind : undefined, labelPos: "below" });
      let k0 = lo.idx;
      for (let k = lo.idx; k < i; k++) if (bars[k].h > bars[k0].h) k0 = k;
      obs.push({ t: bars[k0].t, hi: bars[k0].h, lo: bars[k0].l, bull: false, alive: true, end: null, born: b.t });
    }
  }
  return { lines: lines.slice(-Math.max(1, o.st.count)), obs, trend, swingHigh: hi?.price ?? null, swingLow: lo?.price ?? null, lastBreak: lines[lines.length - 1] ?? null };
}

export type Fvg = { t: number; hi: number; lo: number; bull: boolean; born: number };
/** Unfilled fair value gaps in the last 400 bars (size at least minAtr × ATR). */
export function openFvgs(bars: Bar[], minAtr: number): Fvg[] {
  const n = bars.length;
  if (n < 20) return [];
  const a = atr(bars.slice(-200)) || 0;
  const out: Fvg[] = [];
  for (let i = Math.max(2, n - 400); i < n; i++) {
    const b0 = bars[i - 2], b2 = bars[i];
    let g: Fvg | null = null;
    if (b2.l > b0.h && b2.l - b0.h >= a * minAtr) g = { t: bars[i - 1].t, lo: b0.h, hi: b2.l, bull: true, born: b2.t };
    else if (b2.h < b0.l && b0.l - b2.h >= a * minAtr) g = { t: bars[i - 1].t, lo: b2.h, hi: b0.l, bull: false, born: b2.t };
    if (!g) continue;
    let filled = false;
    for (let k = i + 1; k < n; k++)
      if (g.bull ? bars[k].l <= g.lo : bars[k].h >= g.hi) {
        filled = true;
        break;
      }
    if (!filled) out.push(g);
  }
  return out;
}

/** Structure, order blocks and swing points with default styling (for trade setups). */
export function marketStructure(bars: Bar[], swing: number) {
  return structure(bars, Math.max(2, swing), SMC_DEFAULTS);
}

/** Previous-day high/low and the latest Asia high/low. */
export function liquidityLevels(bars: Bar[], step: number): OLevel[] {
  return keyLevels(bars, step, SMC_DEFAULTS);
}

function fvgs(bars: Bar[], o: SmcOptions): OBox[] {
  const n = bars.length;
  if (n < 20) return [];
  const a = atr(bars.slice(-200)) || 0;
  const out: (OBox & { bull: boolean })[] = [];
  const start = Math.max(2, n - 400);
  for (let i = start; i < n; i++) {
    const b0 = bars[i - 2], b2 = bars[i];
    let gap: { lo: number; hi: number; bull: boolean } | null = null;
    if (b2.l > b0.h && b2.l - b0.h >= a * o.fvg.minAtr) gap = { lo: b0.h, hi: b2.l, bull: true };
    else if (b2.h < b0.l && b0.l - b2.h >= a * o.fvg.minAtr) gap = { lo: b2.h, hi: b0.l, bull: false };
    if (!gap || (gap.bull ? !o.fvg.bull : !o.fvg.bear)) continue;
    let filled = false;
    for (let k = i + 1; k < n; k++) {
      if (gap.bull ? bars[k].l <= gap.lo : bars[k].h >= gap.hi) {
        filled = true;
        break;
      }
    }
    if (filled) continue;
    const c = gap.bull ? o.fvg.bullColor : o.fvg.bearColor, fa = o.fvg.opacity / 100;
    out.push({ id: `fvg:${bars[i - 1].t}:${gap.bull ? "u" : "d"}`, kind: gap.bull ? "Bullish FVG" : "Bearish FVG", t1: bars[i - 1].t, t2: null, p1: gap.hi, p2: gap.lo, fill: hexA(c, fa), stroke: hexA(c, Math.min(1, 0.2 + fa * 2)), label: o.fvg.labels ? "FVG" : undefined, dashed: true, bull: gap.bull });
  }
  const bull = out.filter((x) => x.bull).slice(-Math.max(1, o.fvg.count));
  const bear = out.filter((x) => !x.bull).slice(-Math.max(1, o.fvg.count));
  return [...bull, ...bear];
}

function keyLevels(bars: Bar[], step: number, o: SmcOptions): OLevel[] {
  if (!bars.length) return [];
  const levels: OLevel[] = [];
  if (step >= 86400) {
    const p = bars[bars.length - 2];
    if (p && o.lv.pdh) levels.push({ price: p.h, color: o.lv.pdhColor, title: "PDH" }, { price: p.l, color: o.lv.pdlColor, title: "PDL" });
    return levels;
  }
  const asiaZone = o.kz.find((k) => k.id === "asia") ?? SMC_DEFAULTS.kz[0];
  const af = toMin(asiaZone.from), at = toMin(asiaZone.to), wraps = at <= af;
  const byDay = new Map<string, { h: number; l: number }>();
  const asia = new Map<string, { h: number; l: number }>();
  for (const b of bars.slice(-Math.ceil((4 * 86400) / step))) {
    const lt = local(b.t, NY);
    const d = byDay.get(lt.date) ?? { h: -Infinity, l: Infinity };
    d.h = Math.max(d.h, b.h);
    d.l = Math.min(d.l, b.l);
    byDay.set(lt.date, d);
    const al = local(b.t, o.tz);
    if (inWindow(al.minutes, af, at)) {
      // A session that starts in the evening belongs to the next trading day.
      const key = wraps && al.minutes >= af ? local(b.t + (1440 - al.minutes + 1) * 60, o.tz).date : al.date;
      const x = asia.get(key) ?? { h: -Infinity, l: Infinity };
      x.h = Math.max(x.h, b.h);
      x.l = Math.min(x.l, b.l);
      asia.set(key, x);
    }
  }
  const days = [...byDay.keys()].sort();
  const today = local(bars[bars.length - 1].t, NY).date;
  const prev = days.filter((d) => d < today).pop();
  if (prev && o.lv.pdh) {
    const p = byDay.get(prev)!;
    levels.push({ price: p.h, color: o.lv.pdhColor, title: "PDH" }, { price: p.l, color: o.lv.pdlColor, title: "PDL" });
  }
  const lastAsia = [...asia.keys()].sort().pop();
  const x = lastAsia ? asia.get(lastAsia) : undefined;
  if (o.lv.asia && x && Number.isFinite(x.h)) levels.push({ price: x.h, color: o.lv.asiaColor, title: "Asia H" }, { price: x.l, color: o.lv.asiaColor, title: "Asia L" });
  return levels;
}

export function computeSmc(bars: Bar[], step: number, s: SmcSettings, o: SmcOptions = SMC_DEFAULTS): SmcResult {
  const boxes: OBox[] = [];
  let lines: OLine[] = [];
  const levels: OLevel[] = [];
  if (bars.length < 30) return { boxes, lines, levels };
  if (s.killzones) boxes.push(...killzones(bars, step, o));
  if (s.structure || s.orderBlocks) {
    const st = structure(bars, Math.max(2, s.swing), o);
    if (s.structure) lines = st.lines;
    if (s.orderBlocks) {
      const n = Math.max(1, o.ob.count);
      const keep = (bull: boolean) => (bull ? o.ob.bull : o.ob.bear);
      const alive = st.obs.filter((x) => x.alive && keep(x.bull));
      const pick = [...alive.filter((x) => x.bull).slice(-n), ...alive.filter((x) => !x.bull).slice(-n)];
      const fa = o.ob.opacity / 100;
      if (o.ob.broken) {
        // Mitigated blocks: faded and dashed, ending where price closed through them.
        const dead = st.obs.filter((x) => !x.alive && keep(x.bull));
        for (const x of [...dead.filter((d) => d.bull).slice(-n), ...dead.filter((d) => !d.bull).slice(-n)]) {
          const c = x.bull ? o.ob.bullColor : o.ob.bearColor;
          boxes.push({ id: `ob:${x.t}:${x.bull ? "u" : "d"}`, kind: x.bull ? "Mitigated bull OB" : "Mitigated bear OB", t1: x.t, t2: x.end, p1: x.hi, p2: x.lo, fill: hexA(c, fa * 0.35), stroke: hexA(c, 0.4), dashed: true, label: o.ob.labels ? (x.bull ? "Bull OB ✕" : "Bear OB ✕") : undefined });
        }
      }
      for (const x of pick) {
        const c = x.bull ? o.ob.bullColor : o.ob.bearColor;
        boxes.push({ id: `ob:${x.t}:${x.bull ? "u" : "d"}`, kind: x.bull ? "Bull order block" : "Bear order block", t1: x.t, t2: null, p1: x.hi, p2: x.lo, fill: hexA(c, fa), stroke: hexA(c, 0.8), label: o.ob.labels ? (x.bull ? "Bull OB" : "Bear OB") : undefined });
      }
    }
  }
  if (s.fvg) boxes.push(...fvgs(bars, o));
  if (s.levels) levels.push(...keyLevels(bars, step, o));
  return { boxes, lines, levels };
}
