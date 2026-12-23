// Opening-range breakout on 5-minute bars, for any session (London / New York / Tokyo / US stocks).
// Same rules as trader-entry + trader-exit, extended to both directions for FX and gold.
import { atr } from "./indicators";
import { hhmmToMin, local, zonedToUtc } from "./tz";
import type { Bar, Instrument, LiveTrade, Params, Plan, Session, Side, Signal, Sizing } from "./types";

export const STEP = 300; // 5-minute bars

export function roundTo(x: number, d: number, mode: "down" | "up" | "half"): number {
  const f = 10 ** d;
  const y = x * f;
  const r = mode === "down" ? Math.floor(y + 1e-7) : mode === "up" ? Math.ceil(y - 1e-7) : Math.round(y);
  return r / f;
}

export const fmt = (x: number, d: number) => x.toFixed(d);

export function hm(ts: number, tz: string): string {
  const m = local(ts, tz).minutes;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function sessionBounds(date: string, s: Session) {
  const open = zonedToUtc(date, hhmmToMin(s.open), s.tz);
  const close = zonedToUtc(date, hhmmToMin(s.close), s.tz);
  return { open, close, cutoff: close - 30 * 60, slots: Math.round((close - open) / STEP) };
}

const sessionName = (s: Session) => s.label.replace(/ \d.*$/, "");
const tzName = (s: Session) => s.tz.split("/").pop()!.replace(/_/g, " ");

export function buildPlan(
  side: Side,
  entry: number,
  entryTime: number,
  entrySlot: number,
  orHigh: number,
  orLow: number,
  atrBars: Bar[],
  p: Params,
  inst: Instrument,
  hypothetical = false,
): Plan | null {
  const d = inst.decimals;
  const dir = side === "long" ? 1 : -1;
  let raw: number;
  let rule: string;
  if (p.stopRule === "or-mid") {
    raw = (orHigh + orLow) / 2;
    rule = `opening-range midpoint (${fmt(orHigh, d)} + ${fmt(orLow, d)}) / 2`;
  } else if (p.stopRule === "or-opposite") {
    raw = side === "long" ? orLow : orHigh;
    rule = side === "long" ? "opening-range low" : "opening-range high";
  } else {
    const a = atr(atrBars.slice(-60), 14);
    if (!a) return null;
    raw = entry - dir * p.atrK * a;
    rule = `${p.atrK} × ATR(14, 5-min) = ${fmt(p.atrK * a, d + 1)}`;
  }
  const stop = roundTo(raw, d, side === "long" ? "down" : "up");
  const risk = (entry - stop) * dir;
  if (!(risk > 0)) return null;
  const target = roundTo(entry + dir * p.targetR * risk, d, "half");
  const warnings: string[] = [];
  if (risk < entry * 0.0005) warnings.push("Stop is very tight (under 0.05% of price): the spread alone can stop it out.");
  return {
    side,
    entry,
    entryTime,
    entrySlot,
    stop,
    stopRule: rule,
    target,
    targetR: p.targetR,
    risk,
    rewardRisk: ((target - entry) * dir) / risk,
    pips: inst.pip ? risk / inst.pip : undefined,
    hypothetical,
    warnings,
  };
}

export function sizeIt(plan: Plan, p: Params, inst: Instrument): Sizing {
  const byRisk = Math.floor(p.risk / plan.risk + 1e-9);
  if (inst.kind === "fx") {
    const lots = Math.floor(byRisk / 1000) / 100; // micro-lot steps
    const units = Math.round(lots * 100000);
    return {
      units,
      lots,
      notional: units * plan.entry,
      maxLoss: units * plan.risk,
      boundBy: "max loss per trade",
      note: units === 0 ? "Your max loss is smaller than 0.01 lot at this stop." : "Forex is leveraged: the notional can be larger than your account.",
    };
  }
  if (inst.kind === "metal" || inst.kind === "future") {
    const units = byRisk;
    return {
      units,
      notional: units * plan.entry,
      maxLoss: units * plan.risk,
      boundBy: "max loss per trade",
      note: "Units = ounces (spot XAU/USD). One COMEX GC contract is 100 oz.",
    };
  }
  const cash = Math.floor(p.account / plan.entry);
  const units = Math.min(byRisk, cash);
  return {
    units,
    notional: units * plan.entry,
    maxLoss: units * plan.risk,
    boundBy: units === cash && cash < byRisk ? "account cash" : "max loss per trade",
    note: units === 0 ? "One share risks more than your max loss." : undefined,
  };
}

function liveTrade(plan: Plan, after: Bar[], close: number, now: number, lastPrice: number): LiveTrade {
  const dir = plan.side === "long" ? 1 : -1;
  for (const b of after) {
    const hitStop = plan.side === "long" ? b.l <= plan.stop : b.h >= plan.stop;
    const hitTarget = plan.side === "long" ? b.h >= plan.target : b.l <= plan.target;
    if (hitStop) return { state: "stop", exitPrice: plan.stop, exitTime: b.t, lastPrice, rNow: -1 };
    if (hitTarget) return { state: "target", exitPrice: plan.target, exitTime: b.t, lastPrice, rNow: plan.targetR };
  }
  const last = after.length ? after[after.length - 1].c : plan.entry;
  if (now >= close) return { state: "closed", exitPrice: last, exitTime: close, lastPrice: last, rNow: ((last - plan.entry) * dir) / plan.risk };
  return { state: "open", lastPrice, rNow: ((lastPrice - plan.entry) * dir) / plan.risk };
}

/** bars: 5-minute bars, sorted, may include the in-progress bar. */
export function analyzeIntraday(bars: Bar[], now: number, lastPrice: number, p: Params, inst: Instrument): Signal {
  const s = p.session;
  const d = inst.decimals;
  const today = local(now, s.tz).date;
  const date = p.date || today;
  const isToday = date === today;
  const { open, close, cutoff } = sessionBounds(date, s);
  const orNeeded = Math.round(p.orMinutes / 5);
  const orEnd = open + p.orMinutes * 60;
  const base = { date, sessionOpen: open, sessionClose: close, cutoff, orNeeded };
  const where = tzName(s);
  const sname = sessionName(s);

  if (date > today) return { ...base, status: "no-data", message: "That date is in the future." };
  if (isToday && now < open) {
    const mins = Math.ceil((open - now) / 60);
    return {
      ...base,
      status: "not-open",
      message: `The ${sname} session opens at ${s.open} ${where} time (in ${Math.floor(mins / 60)}h ${mins % 60}m). The opening range is the first ${p.orMinutes} minutes.`,
    };
  }

  const sb = bars.filter((b) => b.t >= open && b.t < close && b.t + STEP <= now);
  const orBars = sb.filter((b) => b.t < orEnd);
  const orHigh = orBars.length ? Math.max(...orBars.map((b) => b.h)) : undefined;
  const orLow = orBars.length ? Math.min(...orBars.map((b) => b.l)) : undefined;
  const orMid = orHigh !== undefined && orLow !== undefined ? (orHigh + orLow) / 2 : undefined;
  const range = { orHigh, orLow, orMid, orBars: orBars.length };

  if (isToday && now < orEnd) {
    return {
      ...base,
      ...range,
      status: "forming",
      message:
        `Opening range forming: ${orBars.length} of ${orNeeded} bars closed` +
        (orHigh !== undefined ? `, so far ${fmt(orLow!, d)} – ${fmt(orHigh, d)}` : "") +
        `. It is set at ${hm(orEnd, s.tz)} ${where} time.`,
    };
  }
  if (!orBars.length || orHigh === undefined || orLow === undefined) {
    return { ...base, status: "no-data", message: `No bars for the ${sname} session on ${date}: the market was closed (weekend or holiday) or Yahoo has no data.` };
  }

  const last = sb[sb.length - 1];
  const lastSlot = Math.round((last.t - open) / STEP);
  const allowLong = p.direction !== "short";
  const allowShort = p.direction !== "long";
  const idxOf = (t: number) => bars.findIndex((b) => b.t === t);
  const pending: { long?: Plan; short?: Plan } = {};
  const lastIdx = idxOf(last.t);
  if (allowLong) pending.long = buildPlan("long", orHigh, last.t + STEP, lastSlot, orHigh, orLow, bars.slice(0, lastIdx + 1), p, inst, true) ?? undefined;
  if (allowShort) pending.short = buildPlan("short", orLow, last.t + STEP, lastSlot, orHigh, orLow, bars.slice(0, lastIdx + 1), p, inst, true) ?? undefined;
  if (pending.long) pending.long.sizing = sizeIt(pending.long, p, inst);
  if (pending.short) pending.short.sizing = sizeIt(pending.short, p, inst);

  let trig: { bar: Bar; side: Side } | null = null;
  for (const b of sb) {
    if (b.t < orEnd) continue;
    if (b.t + STEP > cutoff) break;
    if (allowLong && b.c > orHigh) { trig = { bar: b, side: "long" }; break; }
    if (allowShort && b.c < orLow) { trig = { bar: b, side: "short" }; break; }
  }

  const common = { ...base, ...range, lastClose: last.c, lastCloseTime: last.t + STEP, pending };
  if (trig) {
    const b = trig.bar;
    const i = idxOf(b.t);
    const plan = buildPlan(trig.side, b.c, b.t + STEP, Math.round((b.t - open) / STEP), orHigh, orLow, bars.slice(0, i + 1), p, inst);
    const lvl = trig.side === "long" ? orHigh : orLow;
    const over = ((b.c / lvl - 1) * 100).toFixed(2);
    const msg =
      `${trig.side === "long" ? "BUY" : "SELL"} signal at ${hm(b.t + STEP, s.tz)} ${where} time, price ${fmt(b.c, d)}: ` +
      `the ${hm(b.t, s.tz)} bar closed ${trig.side === "long" ? "above the range high" : "below the range low"} ${fmt(lvl, d)} (${Number(over) > 0 ? "+" : ""}${over}%).`;
    if (!plan) return { ...common, status: "triggered", message: msg + " No valid stop for this rule (stop on the wrong side)." };
    const after = bars.filter((x) => x.t > b.t && x.t < close && x.t <= now);
    plan.sizing = sizeIt(plan, p, inst);
    return { ...common, status: "triggered", message: msg, plan, sizing: plan.sizing, live: liveTrade(plan, after, close, now, isToday ? lastPrice : after[after.length - 1]?.c ?? b.c) };
  }

  if (!isToday || now >= cutoff) {
    return { ...common, status: "expired", message: `No 5-minute close outside the opening range (${fmt(orLow, d)} – ${fmt(orHigh, d)}) before the ${hm(cutoff, s.tz)} entry cutoff. No trade this session.` };
  }
  const parts: string[] = [];
  if (allowLong) parts.push(`${fmt(orHigh - last.c, d)} below the range high ${fmt(orHigh, d)} (a 5-min close above it = BUY)`);
  if (allowShort) parts.push(`${fmt(last.c - orLow, d)} above the range low ${fmt(orLow, d)} (a 5-min close below it = SELL)`);
  return { ...common, status: "waiting", message: `Waiting. Last close ${fmt(last.c, d)} (${hm(last.t, s.tz)} bar) is ${parts.join("; ")}.` };
}

/** Yahoo FX prices carry float noise (1.067463755...): round bars to the instrument's precision. */
export function roundBars(bars: Bar[], d: number): Bar[] {
  const f = 10 ** d;
  const r = (x: number) => Math.round(x * f) / f;
  return bars.map((b) => ({ t: b.t, o: r(b.o), h: r(b.h), l: r(b.l), c: r(b.c), v: b.v }));
}
