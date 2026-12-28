// ICT 5-minute liquidity strategy, simulated candle by candle.
//
//  1) SWEEP  a wick trades through liquidity (an earlier 5M swing high/low, PDH/PDL, Asia high/low)
//            and the candle closes back inside. Swept lows -> look for BUYs, swept highs -> SELLs.
//  2) MSS    within 12 candles, a candle closes beyond the last swing high (for buys) / low (for sells)
//            that formed before the sweep.
//  3) ZONE   in the move that made the shift: the fair value gap (preferred) or the order block
//            (last opposite-colour candle before the move).
//  4) ENTRY  limit at the zone edge (top of a bullish FVG/OB, bottom of a bearish one), first touch.
//  5) EXIT   stop just beyond the order block; one target at 1:3. No partials, no breakeven.
//  6) Unfilled orders expire after 24 candles (2 h). One trade at a time.
//  7) Sessions: the sweep, the shift and the fill must all happen inside one session (sessions.ts).
//     At most one trade per session: one London, one New York, so two a day.
//     An unfilled order is cancelled when its session ends.
import { DailyStop } from "./dailystop";
import { sessionAt, sessionDoneMessage, sessionHours, sessionSlot } from "./sessions";
import { sizeIt } from "./strategy";
import { local } from "./tz";
import type { Bar, Instrument, Params, Plan } from "./types";
import { dailyStopMessage, type DailyStopInfo, type SetupState, type SmcSetup, type SmcTrade, type Sweep, type TradeStatus } from "./smcsetup";

const NY = "America/New_York";
const RR = 3;
const PIVOT = 3; // 5M swing: 3 candles each side
const MSS_WITHIN = 12;
const EXPIRE_BARS = 24;
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

type Level = { price: number; label: string; t: number; high: boolean; used: boolean };
type Watch = { side: "long" | "short"; sweep: Sweep; idx: number; ref: { price: number; idx: number }; key: string };

export type IctSim = { trades: SmcTrade[]; watch: Watch[]; lastMss?: { side: "long" | "short"; price: number; t: number }; lockedDays: string[]; daily: DailyStopInfo; used: string[] };

/** rr: the reward-to-risk of the single target (live 1:3; the backtest can pick 1:1 to 1:5). */
export function simulateIct(bars: Bar[], inst: Instrument, step: number, lossStop = 3, rr = RR): IctSim {
  const daily = new DailyStop(lossStop);
  const d = inst.decimals;
  const n = bars.length;
  const trades: SmcTrade[] = [];
  let open: SmcTrade | null = null;
  let atr = 0, trSum = 0;
  const swings: Level[] = []; // 5M swing highs/lows not yet taken
  let lastSwingHigh: { price: number; idx: number } | null = null;
  let lastSwingLow: { price: number; idx: number } | null = null;
  let curDay = "", dayH = -Infinity, dayL = Infinity;
  let pd: { h: Level; l: Level } | null = null;
  let asiaOn = false, asiaH = -Infinity, asiaL = Infinity;
  let asia: { h: Level; l: Level } | null = null;
  const watch: { long: Watch | null; short: Watch | null } = { long: null, short: null };
  let lastMss: IctSim["lastMss"];
  const used = new Set<string>(); // one filled trade per session

  const finish = (t: SmcTrade, status: TradeStatus, at: number, price?: number, note?: string) => {
    t.status = status;
    t.exitTime = at;
    if (price !== undefined) t.exitPrice = round(price, d);
    if (note) t.note = note;
    t.resultR = status === "stopped" ? -1 : status === "target" ? rr : undefined;
    open = null;
    if (t.resultR !== undefined) daily.record(at, t.resultR);
  };

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const slot = sessionSlot(b.t);

    // 1) Manage the open trade (made on an earlier candle).
    if (open) {
      const t: SmcTrade = open;
      const long = t.side === "long";
      if (t.status === "pending") {
        if (slot?.key !== t.session) finish(t, "cancelled", b.t, undefined, "session ended before a fill");
        else if (b.t - t.created > EXPIRE_BARS * step) finish(t, "expired", b.t, undefined, "not filled within 2 h");
        else if (long ? b.l <= t.entry : b.h >= t.entry) {
          t.status = "active";
          t.entryTime = b.t;
          used.add(t.session!);
          if (long ? b.l <= t.stop : b.h >= t.stop) finish(t, "stopped", b.t, t.stop, "filled and stopped in the same candle");
        }
      } else if (t.status === "active") {
        if (long ? b.l <= t.stop : b.h >= t.stop) finish(t, "stopped", b.t, t.stop);
        else if (long ? b.h >= t.tp1 : b.l <= t.tp1) finish(t, "target", b.t, t.tp1);
      }
    }

    // 2) ATR (Wilder 14), for buffers.
    const pc = i ? bars[i - 1].c : b.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    if (i < 14) atr = (trSum += tr) / (i + 1);
    else atr = (atr * 13 + tr) / 14;

    // 3) Session levels (New York time): previous day high/low, Asia (20:00-24:00) high/low.
    const lt = local(b.t, NY);
    if (lt.date !== curDay) {
      if (curDay) pd = { h: { price: dayH, label: "PDH", t: b.t, high: true, used: false }, l: { price: dayL, label: "PDL", t: b.t, high: false, used: false } };
      curDay = lt.date;
      dayH = -Infinity;
      dayL = Infinity;
    }
    dayH = Math.max(dayH, b.h);
    dayL = Math.min(dayL, b.l);
    const inAsia = lt.minutes >= 20 * 60;
    if (inAsia) {
      if (!asiaOn) {
        asiaH = -Infinity;
        asiaL = Infinity;
      }
      asiaH = Math.max(asiaH, b.h);
      asiaL = Math.min(asiaL, b.l);
    } else if (asiaOn) asia = { h: { price: asiaH, label: "Asia H", t: b.t, high: true, used: false }, l: { price: asiaL, label: "Asia L", t: b.t, high: false, used: false } };
    asiaOn = inAsia;

    // 4) Liquidity sweeps on this candle (before this candle's own pivots exist).
    const levels: Level[] = [...swings, ...(pd ? [pd.h, pd.l] : []), ...(asia ? [asia.h, asia.l] : [])].filter((l) => !l.used);
    const sweptHigh = levels.filter((l) => l.high && b.h > l.price);
    const sweptLow = levels.filter((l) => !l.high && b.l < l.price);
    // A close beyond a level takes it without a sweep; either way it is no longer liquidity.
    for (const l of [...sweptHigh, ...sweptLow]) l.used = true;
    const hiSweep = sweptHigh.filter((l) => b.c < l.price).sort((x, y) => y.price - x.price)[0];
    const loSweep = sweptLow.filter((l) => b.c > l.price).sort((x, y) => x.price - y.price)[0];
    // A sweep only counts inside a session that has not had its trade yet.
    const canTrade = slot !== null && !used.has(slot.key);
    if (canTrade && loSweep && lastSwingHigh && lastSwingHigh.idx < i)
      watch.long = { side: "long", sweep: { label: loSweep.label, price: loSweep.price, t: b.t, extreme: b.l }, idx: i, ref: lastSwingHigh, key: slot.key };
    if (canTrade && hiSweep && lastSwingLow && lastSwingLow.idx < i)
      watch.short = { side: "short", sweep: { label: hiSweep.label, price: hiSweep.price, t: b.t, extreme: b.h }, idx: i, ref: lastSwingLow, key: slot.key };

    // 5) Market structure shift after a sweep -> mark FVG / OB -> pending limit order.
    for (const side of ["long", "short"] as const) {
      const w = watch[side];
      if (!w || w.idx === i) continue;
      if (i - w.idx > MSS_WITHIN || slot?.key !== w.key) {
        watch[side] = null;
        continue;
      }
      const long = side === "long";
      w.sweep.extreme = long ? Math.min(w.sweep.extreme, b.l) : Math.max(w.sweep.extreme, b.h);
      if (long ? b.c <= w.ref.price : b.c >= w.ref.price) continue;
      // Shift confirmed on candle i.
      watch[side] = null;
      lastMss = { side, price: w.ref.price, t: b.t };
      if (open) continue; // one trade at a time
      if (used.has(w.key)) continue; // this session already had its trade
      if (daily.isLocked(b.t)) continue; // daily stop: no new trades until tomorrow
      // The move: from the most extreme candle after the sweep up to the shift.
      let e = w.idx;
      for (let k = w.idx; k <= i; k++) if (long ? bars[k].l < bars[e].l : bars[k].h > bars[e].h) e = k;
      let fvg: { lo: number; hi: number } | null = null;
      for (let m = Math.max(e + 2, 2); m <= i; m++) {
        const a = bars[m - 2], c = bars[m];
        if (long && c.l > a.h) fvg = { lo: a.h, hi: c.l };
        if (!long && c.h < a.l) fvg = { lo: c.h, hi: a.l };
      }
      let ob = e;
      for (let k = i - 1; k >= e; k--) {
        if (long ? bars[k].c < bars[k].o : bars[k].c > bars[k].o) {
          ob = k;
          break;
        }
      }
      const obLo = bars[ob].l, obHi = bars[ob].h;
      const zone = fvg ? { kind: "Fair value gap" as const, ...fvg } : { kind: "Order block" as const, lo: obLo, hi: obHi };
      const entry = long ? zone.hi : zone.lo;
      const buf = Math.max(atr * 0.1, (inst.pip ?? 0) * 2);
      let stop = long ? obLo - buf : obHi + buf;
      if (long ? stop >= entry : stop <= entry) continue;
      if (Math.abs(entry - stop) < atr * 0.3) stop = long ? entry - atr * 0.3 : entry + atr * 0.3;
      if (long ? b.c <= entry : b.c >= entry) continue; // already back in the zone
      const risk = Math.abs(entry - stop);
      const tp = long ? entry + rr * risk : entry - rr * risk;
      const t: SmcTrade = {
        id: `ict:${side}:${b.t}`,
        side,
        zoneKind: zone.kind,
        zoneLo: round(zone.lo, d),
        zoneHi: round(zone.hi, d),
        created: b.t,
        entry: round(entry, d),
        stop: round(stop, d),
        tp1: round(tp, d),
        tp2: round(tp, d),
        tp1R: rr,
        tp2R: rr,
        tp2Label: `1:${rr}`,
        risk: round(risk, d),
        status: "pending",
        strategy: "ict5m",
        sweep: { ...w.sweep, price: round(w.sweep.price, d), extreme: round(w.sweep.extreme, d) },
        mss: { price: round(w.ref.price, d), t: b.t },
        session: w.key,
      };
      trades.push(t);
      open = t;
    }

    // 6) Confirm the 5M pivot PIVOT candles back; it becomes liquidity and the MSS reference.
    const j = i - PIVOT;
    if (j >= PIVOT) {
      let isH = true, isL = true;
      for (let k = j - PIVOT; k <= j + PIVOT; k++) {
        if (k === j) continue;
        if (bars[k].h >= bars[j].h) isH = false;
        if (bars[k].l <= bars[j].l) isL = false;
      }
      if (isH) {
        lastSwingHigh = { price: bars[j].h, idx: j };
        swings.push({ price: bars[j].h, label: "5M swing high", t: bars[j].t, high: true, used: false });
      }
      if (isL) {
        lastSwingLow = { price: bars[j].l, idx: j };
        swings.push({ price: bars[j].l, label: "5M swing low", t: bars[j].t, high: false, used: false });
      }
      // Keep the list short: the 40 most recent untaken swings.
      for (let k = swings.length - 1, kept = 0; k >= 0; k--) {
        if (swings[k].used || ++kept > 40) swings.splice(k, 1);
      }
    }
  }
  const lastT = n ? bars[n - 1].t : 0;
  return {
    trades,
    watch: [watch.long, watch.short].filter((w): w is Watch => !!w),
    lastMss,
    lockedDays: [...daily.locked],
    used: [...used],
    daily: { max: daily.max, run: daily.runOn(lastT), locked: daily.isLocked(lastT) },
  };
}

/** What to show live for ICT 5M: the open/pending trade, else a sweep waiting for its shift, else the last trade. */
export function ictSetup(bars: Bar[], step: number, lastPrice: number, p: Params, inst: Instrument, lossStop = 3): SmcSetup {
  const d = inst.decimals;
  const base: SmcSetup = { tf: "5m", trend: "none", state: "none", lastPrice, reasons: [], message: "", others: 0, strategy: "ict5m", single: true };
  if (bars.length < 60) return { ...base, message: "Not enough 5-minute candles yet." };
  const sim = simulateIct(bars, inst, step, lossStop);
  base.dailyStop = sim.daily;
  const now = bars[bars.length - 1].t;
  base.htf = { session: sessionAt(now), hours: sessionHours(now, "Asia/Kolkata", "IST") };
  const closed = base.htf.session ? "" : ` No session is open now (${base.htf.hours}); new trades wait for a session.`;
  const trend = sim.lastMss ? (sim.lastMss.side === "long" ? "bullish" : "bearish") : "none";
  const lastBreak = sim.lastMss ? { kind: "MSS", price: sim.lastMss.price, t: sim.lastMss.t } : undefined;
  const live = sim.trades.filter((t) => t.status === "pending" || t.status === "active").pop();
  const w = sim.watch.sort((a, b) => b.idx - a.idx)[0];

  if (!live && sim.daily.locked) return { ...base, trend, lastBreak, message: dailyStopMessage(sim.daily.max) };
  const slotNow = sessionSlot(now);
  if (!live && slotNow && sim.used.includes(slotNow.key)) return { ...base, trend, lastBreak, badge: `${slotNow.name} done`, message: sessionDoneMessage(now)! };
  if (!live && w) {
    const long = w.side === "long";
    return {
      ...base,
      trend,
      lastBreak,
      side: w.side,
      sweep: w.sweep,
      reasons: [`${w.sweep.label} ${w.sweep.price.toFixed(d)} swept (wick ${w.sweep.extreme.toFixed(d)})`, `Needs a 5M close ${long ? "above" : "below"} ${w.ref.price.toFixed(d)} within 1 hour`],
      message: `Liquidity sweep: ${w.sweep.label} ${w.sweep.price.toFixed(d)} was taken. Waiting for a market structure shift: a 5M close ${long ? "above" : "below"} ${w.ref.price.toFixed(d)}. Then the ${long ? "BUY" : "SELL"} zone is marked.${closed}`,
    };
  }
  const t = live ?? [...sim.trades].reverse().find((x) => x.entryTime !== undefined);
  if (!t) return { ...base, trend, lastBreak, message: `No liquidity sweep with a structure shift yet. Waiting for price to take a high or low and reverse.${closed}` };

  const long = t.side === "long";
  const dir = long ? 1 : -1;
  const state = (["pending", "active", "target", "stopped"].includes(t.status) ? t.status : "none") as SetupState;
  const plan: Plan = { side: t.side, entry: t.entry, entryTime: t.entryTime ?? 0, entrySlot: 0, stop: t.stop, stopRule: "", target: t.tp1, targetR: RR, risk: t.risk, rewardRisk: RR, warnings: [] };
  const zoneTxt = `${long ? "bullish" : "bearish"} ${t.zoneKind === "Order block" ? "order block" : "FVG"} ${t.zoneLo.toFixed(d)} – ${t.zoneHi.toFixed(d)}`;
  const away = Math.abs(lastPrice - t.entry);
  const sw = t.sweep!;
  const message =
    state === "pending"
      ? `${long ? "BUY" : "SELL"} LIMIT at ${t.entry.toFixed(d)}: ${sw.label} swept, structure shifted ${long ? "up" : "down"}. Wait for price to come back into the ${zoneTxt} (${away.toFixed(d)} away).`
      : state === "active"
        ? `${long ? "Long" : "Short"} is ACTIVE from ${t.entry.toFixed(d)}. Stop ${t.stop.toFixed(d)}, target ${t.tp1.toFixed(d)} (1:3).`
        : state === "target"
          ? `Last trade hit its 1:3 target at ${t.tp1.toFixed(d)}. Waiting for the next sweep.${closed}`
          : state === "stopped"
            ? `Last trade was stopped at ${t.stop.toFixed(d)} (−1R). Waiting for the next sweep.${closed}`
            : "";
  const rNow = state === "active" ? ((lastPrice - t.entry) * dir) / t.risk : t.resultR;
  return {
    ...base,
    trend,
    lastBreak,
    side: t.side,
    zone: { kind: t.zoneKind, lo: t.zoneLo, hi: t.zoneHi, t: t.created, born: t.created },
    entry: t.entry,
    stop: t.stop,
    tp1: t.tp1,
    tp2: t.tp2,
    tp1R: RR,
    tp2R: RR,
    tp2Label: "1:3",
    risk: t.risk,
    pips: inst.pip ? t.risk / inst.pip : undefined,
    state,
    entryTime: t.entryTime,
    exitTime: t.exitTime,
    exitPrice: t.exitPrice,
    rNow: rNow === undefined ? undefined : Math.round(rNow * 100) / 100,
    sizing: sizeIt(plan, p, inst),
    sweep: t.sweep,
    mss: t.mss,
    reasons: [
      `Liquidity: ${sw.label} ${sw.price.toFixed(d)} swept (wick to ${sw.extreme.toFixed(d)})`,
      `MSS: 5M close ${long ? "above" : "below"} ${t.mss!.price.toFixed(d)}`,
      `Entry at the ${long ? "top" : "bottom"} of the ${zoneTxt}`,
      `Stop ${long ? "below" : "above"} the order block · target 1:3`,
    ],
    message,
  };
}
