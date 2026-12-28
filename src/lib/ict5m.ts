// ICT 5-minute liquidity strategy, simulated candle by candle. 5M chart only.
//
//  BUY (low sweep)                                   SELL (high sweep) is the mirror image
//  1) TREND  the market is falling into the setup: the support low is a LOWER LOW (below the swing
//            low before it) and the bounce after it a LOWER HIGH (below the swing high before it).
//            A buy CHoCH is the change of that downtrend.
//  2) SWEEP  a candle wicks below that support (an untaken 5M swing low) and closes back above it:
//            a fake break, a liquidity grab.
//  3) CHoCH  within 12 candles, a candle CLOSES above the bounce high between the support low and
//            the sweep (the last lower high). A wick through it does not count.
//  4) ZONE   the fair value gap left by the move up from the sweep low through the CHoCH (it may form
//            up to 2 candles after the CHoCH); no FVG -> the order block (last red candle before the move).
//  5) ENTRY  limit at the top of the FVG / OB, filled when price comes back and touches it.
//  6) EXIT   stop just below the order block (and the zone); one target at 1:3. No partials.
//  7) Unfilled orders expire after 24 candles (2 h). One trade at a time. If, before price touches the
//     zone, an opposite CHoCH forms (BUY: a 5M close below a swing low made after the buy CHoCH;
//     SELL: a close above a swing high made after the sell CHoCH), the order is cancelled.
//  8) Sessions: the sweep, the CHoCH and the fill must all happen inside one session (sessions.ts).
//     At most one trade per session: one London, one New York, so two a day.
//     A London win (target hit) ends the day: no New York trade. A London loss leaves New York open.
//     An unfilled order is cancelled when its session ends.
import { DailyStop } from "./dailystop";
import { nyAfterLondon, sessionAt, sessionDoneMessage, sessionHours, sessionSlot } from "./sessions";
import { sizeIt } from "./strategy";
import type { Bar, Instrument, Params, Plan } from "./types";
import { dailyStopMessage, type DailyStopInfo, type SetupState, type SmcSetup, type SmcTrade, type Sweep, type TradeStatus } from "./smcsetup";

const RR = 3;
const PIVOT = 3; // a 5M swing: 3 candles each side
const CHOCH_WITHIN = 12; // candles after the sweep (1 h)
const FVG_AFTER = 2; // candles after the CHoCH the FVG may still form in
const EXPIRE_BARS = 24;
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

type Level = { price: number; label: string; t: number; idx: number; high: boolean; used: boolean };
type Watch = { side: "long" | "short"; sweep: Sweep; idx: number; ref: { price: number; idx: number }; key: string };
/** A CHoCH that happened; its FVG may still be forming. */
type Shift = { w: Watch; c: number; e: number };

export type IctSim = { trades: SmcTrade[]; watch: Watch[]; lastMss?: { side: "long" | "short"; price: number; t: number }; lockedDays: string[]; daily: DailyStopInfo; used: string[]; dayDone: string[] };

/** rr: the reward-to-risk of the single target (live 1:3; the backtest can pick 1:1 to 1:5). */
export function simulateIct(bars: Bar[], inst: Instrument, step: number, lossStop = 3, rr = RR): IctSim {
  const daily = new DailyStop(lossStop);
  const d = inst.decimals;
  const n = bars.length;
  const trades: SmcTrade[] = [];
  let open: SmcTrade | null = null;
  let openChoch = 0; // index of the CHoCH candle of the open trade
  let atr = 0, trSum = 0;
  const swings: Level[] = []; // untaken 5M swing highs/lows (liquidity)
  const pivH: number[] = []; // every confirmed swing high / low (index), for the trend check
  const pivL: number[] = [];
  const watch: { long: Watch | null; short: Watch | null } = { long: null, short: null };
  const shift: { long: Shift | null; short: Shift | null } = { long: null, short: null };
  let lastMss: IctSim["lastMss"];
  const used = new Set<string>(); // one filled trade per session
  const dayDone = new Set<string>(); // New York sessions skipped because London hit its target

  const finish = (t: SmcTrade, status: TradeStatus, at: number, price?: number, note?: string) => {
    t.status = status;
    t.exitTime = at;
    if (price !== undefined) t.exitPrice = round(price, d);
    if (note) t.note = note;
    t.resultR = status === "stopped" ? -1 : status === "target" ? rr : undefined;
    open = null;
    // A London win ends the day: that day's New York session takes no trade.
    const ny = status === "target" ? nyAfterLondon(t.session) : null;
    if (ny && !used.has(ny)) {
      used.add(ny);
      dayDone.add(ny);
    }
    if (t.resultR !== undefined) daily.record(at, t.resultR);
  };
  /** Last confirmed swing before index `before`. */
  const pivBefore = (list: number[], before: number) => {
    for (let k = list.length - 1; k >= 0; k--) if (list[k] < before) return list[k];
    return null;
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
        } else {
          // Not touched yet: an opposite CHoCH first (a close beyond the swing made after our CHoCH) kills the setup.
          const list = long ? pivL : pivH;
          const k = list.length ? list[list.length - 1] : -1;
          if (k > openChoch && (long ? b.c < bars[k].l : b.c > bars[k].h))
            finish(t, "cancelled", b.t, undefined, `${long ? "sell" : "buy"} CHoCH (close ${long ? "below" : "above"} ${bars[k][long ? "l" : "h"].toFixed(d)}) before the retrace`);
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

    // 3) Sweeps of 5M swing lows/highs on this candle (before this candle's own pivots exist).
    const sweptHigh = swings.filter((l) => !l.used && l.high && b.h > l.price);
    const sweptLow = swings.filter((l) => !l.used && !l.high && b.l < l.price);
    // A close beyond a level takes it without a sweep; either way it is no longer liquidity.
    for (const l of [...sweptHigh, ...sweptLow]) l.used = true;
    const hiSweep = sweptHigh.filter((l) => b.c < l.price).sort((x, y) => y.price - x.price)[0];
    const loSweep = sweptLow.filter((l) => b.c > l.price).sort((x, y) => x.price - y.price)[0];
    const canTrade = slot !== null && !used.has(slot.key);
    if (canTrade && loSweep && loSweep.idx + 1 < i) {
      // CHoCH level = the bounce high between the support low and the sweep (the last lower high).
      let k0 = loSweep.idx + 1;
      for (let k = k0; k < i; k++) if (bars[k].h > bars[k0].h) k0 = k;
      // Downtrend first: the support is a lower low and the bounce a lower high.
      const prevH = pivBefore(pivH, loSweep.idx), prevL = pivBefore(pivL, loSweep.idx);
      if (prevH !== null && prevL !== null && bars[prevH].h > bars[k0].h && bars[prevL].l > loSweep.price)
        watch.long = { side: "long", sweep: { label: loSweep.label, price: loSweep.price, t: b.t, extreme: b.l }, idx: i, ref: { price: bars[k0].h, idx: k0 }, key: slot.key };
    }
    if (canTrade && hiSweep && hiSweep.idx + 1 < i) {
      let k0 = hiSweep.idx + 1;
      for (let k = k0; k < i; k++) if (bars[k].l < bars[k0].l) k0 = k;
      // Uptrend first: the resistance is a higher high and the pullback a higher low.
      const prevL = pivBefore(pivL, hiSweep.idx), prevH = pivBefore(pivH, hiSweep.idx);
      if (prevL !== null && prevH !== null && bars[prevL].l < bars[k0].l && bars[prevH].h < hiSweep.price)
        watch.short = { side: "short", sweep: { label: hiSweep.label, price: hiSweep.price, t: b.t, extreme: b.h }, idx: i, ref: { price: bars[k0].l, idx: k0 }, key: slot.key };
    }

    for (const side of ["long", "short"] as const) {
      const long = side === "long";
      // 4) CHoCH: a candle closes beyond the last lower high / higher low.
      const w = watch[side];
      if (w && w.idx !== i) {
        if (i - w.idx > CHOCH_WITHIN || slot?.key !== w.key) watch[side] = null;
        else {
          w.sweep.extreme = long ? Math.min(w.sweep.extreme, b.l) : Math.max(w.sweep.extreme, b.h);
          if (long ? b.c > w.ref.price : b.c < w.ref.price) {
            watch[side] = null;
            lastMss = { side, price: w.ref.price, t: b.t };
            // The move starts at the most extreme candle after the sweep.
            let e = w.idx;
            for (let k = w.idx; k <= i; k++) if (long ? bars[k].l < bars[e].l : bars[k].h > bars[e].h) e = k;
            shift[side] = { w, c: i, e };
          }
        }
      }

      // 5) Mark the FVG of the move (or the OB) -> pending limit order.
      const s = shift[side];
      if (!s) continue;
      if (open || used.has(s.w.key) || slot?.key !== s.w.key || daily.isLocked(b.t)) {
        shift[side] = null;
        continue;
      }
      let fvg: { lo: number; hi: number } | null = null;
      for (let m = Math.max(s.e + 2, 2); m <= i; m++) {
        const a = bars[m - 2], c = bars[m];
        if (long && c.l > a.h) fvg = { lo: a.h, hi: c.l };
        if (!long && c.h < a.l) fvg = { lo: c.h, hi: a.l };
      }
      if (!fvg && i - s.c < FVG_AFTER) continue; // the gap may still form on the next candles
      shift[side] = null;
      let ob = s.e;
      for (let k = s.c - 1; k >= s.e; k--) {
        if (long ? bars[k].c < bars[k].o : bars[k].c > bars[k].o) {
          ob = k;
          break;
        }
      }
      const obLo = bars[ob].l, obHi = bars[ob].h;
      const zone = fvg ? { kind: "Fair value gap" as const, ...fvg } : { kind: "Order block" as const, lo: obLo, hi: obHi };
      const entry = long ? zone.hi : zone.lo;
      const buf = Math.max(atr * 0.1, (inst.pip ?? 0) * 2);
      let stop = long ? Math.min(obLo, zone.lo) - buf : Math.max(obHi, zone.hi) + buf;
      if (Math.abs(entry - stop) < atr * 0.3) stop = long ? entry - atr * 0.3 : entry + atr * 0.3;
      if (long ? b.c <= entry : b.c >= entry) continue; // price is already back in the zone
      const risk = Math.abs(entry - stop);
      const tp = long ? entry + rr * risk : entry - rr * risk;
      const w0 = s.w;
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
        sweep: { ...w0.sweep, price: round(w0.sweep.price, d), extreme: round(w0.sweep.extreme, d) },
        mss: { price: round(w0.ref.price, d), t: bars[s.c].t },
        session: w0.key,
      };
      trades.push(t);
      open = t;
      openChoch = s.c;
    }

    // 6) Confirm the 5M pivot PIVOT candles back; it becomes liquidity.
    const j = i - PIVOT;
    if (j >= PIVOT) {
      let isH = true, isL = true;
      for (let k = j - PIVOT; k <= j + PIVOT; k++) {
        if (k === j) continue;
        if (bars[k].h >= bars[j].h) isH = false;
        if (bars[k].l <= bars[j].l) isL = false;
      }
      if (isH) {
        swings.push({ price: bars[j].h, label: "5M swing high", t: bars[j].t, idx: j, high: true, used: false });
        pivH.push(j);
      }
      if (isL) {
        swings.push({ price: bars[j].l, label: "5M swing low", t: bars[j].t, idx: j, high: false, used: false });
        pivL.push(j);
      }
      // Keep the lists short.
      for (let k = swings.length - 1, kept = 0; k >= 0; k--) {
        if (swings[k].used || ++kept > 40) swings.splice(k, 1);
      }
      if (pivH.length > 200) pivH.splice(0, 100);
      if (pivL.length > 200) pivL.splice(0, 100);
    }
  }
  const lastT = n ? bars[n - 1].t : 0;
  return {
    trades,
    watch: [watch.long, watch.short].filter((w): w is Watch => !!w),
    lastMss,
    lockedDays: [...daily.locked],
    used: [...used],
    dayDone: [...dayDone],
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
  const lastBreak = sim.lastMss ? { kind: "CHoCH", price: sim.lastMss.price, t: sim.lastMss.t } : undefined;
  const live = sim.trades.filter((t) => t.status === "pending" || t.status === "active").pop();
  const w = sim.watch.sort((a, b) => b.idx - a.idx)[0];

  if (!live && sim.daily.locked) return { ...base, trend, lastBreak, message: dailyStopMessage(sim.daily.max) };
  const slotNow = sessionSlot(now);
  if (!live && slotNow && sim.used.includes(slotNow.key)) {
    const won = sim.dayDone.includes(slotNow.key);
    return { ...base, trend, lastBreak, badge: won ? "London won · day done" : `${slotNow.name} done`, message: sessionDoneMessage(now, won)! };
  }
  if (!live && w) {
    const long = w.side === "long";
    return {
      ...base,
      trend,
      lastBreak,
      side: w.side,
      sweep: w.sweep,
      reasons: [`${w.sweep.label} ${w.sweep.price.toFixed(d)} swept (wick ${w.sweep.extreme.toFixed(d)})`, `Needs a 5M close ${long ? "above" : "below"} ${w.ref.price.toFixed(d)} within 1 hour`],
      message: `Liquidity sweep: ${w.sweep.label} ${w.sweep.price.toFixed(d)} was taken. Waiting for a CHoCH: a 5M close ${long ? "above" : "below"} ${w.ref.price.toFixed(d)}. Then the ${long ? "BUY" : "SELL"} zone is marked.${closed}`,
    };
  }
  const t = live ?? [...sim.trades].reverse().find((x) => x.entryTime !== undefined);
  if (!t) return { ...base, trend, lastBreak, message: `No liquidity sweep with a CHoCH yet. Waiting for price to take a high or low and reverse.${closed}` };

  const long = t.side === "long";
  const dir = long ? 1 : -1;
  const state = (["pending", "active", "target", "stopped"].includes(t.status) ? t.status : "none") as SetupState;
  const plan: Plan = { side: t.side, entry: t.entry, entryTime: t.entryTime ?? 0, entrySlot: 0, stop: t.stop, stopRule: "", target: t.tp1, targetR: RR, risk: t.risk, rewardRisk: RR, warnings: [] };
  const zoneTxt = `${long ? "bullish" : "bearish"} ${t.zoneKind === "Order block" ? "order block" : "FVG"} ${t.zoneLo.toFixed(d)} – ${t.zoneHi.toFixed(d)}`;
  const away = Math.abs(lastPrice - t.entry);
  const sw = t.sweep!;
  const message =
    state === "pending"
      ? `${long ? "BUY" : "SELL"} LIMIT at ${t.entry.toFixed(d)}: ${sw.label} swept, ${long ? "buy" : "sell"} CHoCH. Wait for price to come back into the ${zoneTxt} (${away.toFixed(d)} away).`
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
      `CHoCH: 5M close ${long ? "above" : "below"} ${t.mss!.price.toFixed(d)}`,
      `Entry at the ${long ? "top" : "bottom"} of the ${zoneTxt}`,
      `Stop ${long ? "below" : "above"} the order block · target 1:3`,
    ],
    message,
  };
}
