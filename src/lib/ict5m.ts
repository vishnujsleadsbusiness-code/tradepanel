// ICT 5-minute liquidity strategy, simulated candle by candle. 5M chart only.
//
//  Three flows each way (the sweep label says which: "5M swing high (HH)" etc.):
//   SELL reversal:     HH -> HL -> sweep of the HH -> close below the latest HL -> FVG touch -> SELL
//   SELL continuation: LL -> LH -> sweep of the LH -> close below the latest LL -> FVG touch -> SELL
//   BUY reversal:      LL -> LH -> sweep of the LL -> close above the latest LH -> FVG touch -> BUY
//   BUY continuation:  HH -> HL -> sweep of the HL -> close above the latest HH -> FVG touch -> BUY
//   SELL inside swing: HH -> HL -> new swing high below the HH (inside the range) -> sweep of it -> close
//                      below the HL -> FVG touch -> SELL   (label "(IH)")
//   BUY inside swing:  LL -> LH -> new swing low above the LL (inside the range) -> sweep of it -> close
//                      above the LH -> FVG touch -> BUY    (label "(IL)")
//  Inside-swing flows need the structure intact: no close beyond the HL (LH) between the swing and the sweep.
//  Written for the BUY side below; SELL is the mirror image.
//  1) TREND  the market is falling into the setup: the swept swing low is a LOWER LOW (below the swing
//            low before it) and the last swing high before the sweep a LOWER HIGH (below the swing high
//            before it).
//  2) SWEEP  price trades below an untaken 5M swing low (the only liquidity used; PDH/PDL, Asia high/low
//            and equal highs/lows were removed by the user) and a candle closes back above it, on the same
//            candle (a wick) or within the next 5 candles (a deeper run); still below after 5 = a real break.
//  3) CHoCH  within 12 candles, a candle CLOSES above that lower high: the last 5M swing high before
//            the sweep (the highest high from it to the sweep). A wick does not count.
//  4) ZONE   the FVG BOX of the move through the CHoCH: the first FVG (formed by 2 candles after the CHoCH)
//            plus the FVGs on the next back-to-back candles, at most 3, joined into one box. The box is
//            final when the next candle adds no FVG. No FVG -> the order block (last red candle before the move).
//  Continuation flows close beyond the LATEST LL / HH: the lowest low (highest high) made between the swept
//  LH (HL) and the sweep, not a smaller pullback swing after it.
//  Continuation flows need a CONFIRMED swept swing: a LH counts only after price made a lower low after
//  it (a close below the swing low before it); a HL only after a higher high. A newer pullback high/low
//  that has not broken structure yet is not the LH/HL.
//  5) ENTRY  limit at the 50% line of the FVG box, filled when price comes back and touches it. If price
//            already reached the 50% before the order, the box is used up: no trade. (OB: limit at its top.)
//  6) EXIT   stop just below the box (or the OB) plus a small buffer; one target at 1:3. No partials.
//  7) Unfilled orders expire after 24 candles (2 h). One trade at a time. If, before price touches the
//     zone, an opposite CHoCH forms (BUY: a 5M close below a swing low made after the buy CHoCH;
//     SELL: a close above a swing high made after the sell CHoCH), the order is cancelled.
//  8) Sessions: the sweep, the CHoCH and the fill must all happen inside one session (sessions.ts).
//     At most one trade per session: one Asia, one New York, so two a day (no London trades).
//     An unfilled order is cancelled when its session ends.
import { DailyStop, DEFAULT_LOSS_STOP } from "./dailystop";
import { sessionAt, sessionDoneMessage, sessionHours, sessionSlot } from "./sessions";
import { sizeIt } from "./strategy";
import type { Bar, Instrument, Params, Plan } from "./types";
import { dailyStopMessage, type DailyStopInfo, type SetupState, type SmcSetup, type SmcTrade, type Sweep, type TradeStatus } from "./smcsetup";

const RR = 3;
const PIVOT = 3; // a 5M swing: 3 candles each side
const CHOCH_WITHIN = 12; // candles after the sweep (1 h)
const FVG_AFTER = 2; // candles after the CHoCH the first FVG may still form in
const BOX_MAX = 3; // up to 3 FVGs on back-to-back candles are joined into one box
const EXPIRE_BARS = 24;
const SWEEP_BARS = 5; // a level closed beyond still counts as swept if a candle closes back inside within 5 candles (user: max 5)
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

type Level = { price: number; label: string; t: number; idx: number; high: boolean; used: boolean };
type Watch = { side: "long" | "short"; sweep: Sweep; idx: number; ref: { price: number; idx: number }; key: string };
/** A CHoCH that happened; its FVG may still be forming. */
type Shift = { w: Watch; c: number; e: number };

export type IctSim = { trades: SmcTrade[]; watch: Watch[]; lastMss?: { side: "long" | "short"; price: number; t: number }; lockedDays: string[]; daily: DailyStopInfo; used: string[] };

/** rr: the reward-to-risk of the single target (live 1:3; the backtest can pick 1:1 to 1:5). */
export function simulateIct(bars: Bar[], inst: Instrument, step: number, lossStop = DEFAULT_LOSS_STOP, rr = RR, trace?: (t: number, msg: string) => void): IctSim {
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
  const broken: { lv: Level; at: number; ext: number }[] = []; // levels closed beyond, waiting for a close back inside
  const watch: { long: Watch | null; short: Watch | null } = { long: null, short: null };
  const shift: { long: Shift | null; short: Shift | null } = { long: null, short: null };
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
  /** Last confirmed swing before index `before`. */
  /** A swing high is a confirmed LH once a later candle (before `upto`) closes below the swing low before it,
   *  i.e. price made a lower low after it. Until then a newer pullback high is not structure. */
  const lhConfirmed = (p: number, upto: number) => {
    const pl = pivBefore(pivL, p);
    if (pl === null) return false;
    for (let q = p + 1; q < upto; q++) if (bars[q].c < bars[pl].l) return true;
    return false;
  };
  /** A swing low is a confirmed HL once a later candle closes above the swing high before it (a higher high). */
  const hlConfirmed = (p: number, upto: number) => {
    const ph = pivBefore(pivH, p);
    if (ph === null) return false;
    for (let q = p + 1; q < upto; q++) if (bars[q].c > bars[ph].h) return true;
    return false;
  };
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

    // 3) Sweeps of 5M swing highs / lows on this candle (before this candle's own pivots exist).
    const pools = swings.filter((l) => !l.used);
    const sweptHigh = pools.filter((l) => l.high && b.h > l.price);
    const sweptLow = pools.filter((l) => !l.high && b.l < l.price);
    // Taken levels are no longer liquidity. A SWEEP = price trades beyond the level and a candle closes
    // back inside: the same candle (a wick) or within the next 5 candles (a deeper run). Still beyond
    // after 5 candles = a real break, no setup.
    for (const l of [...sweptHigh, ...sweptLow]) l.used = true;
    const backHigh: { lv: Level; ext: number }[] = [], backLow: { lv: Level; ext: number }[] = [];
    for (let k = broken.length - 1; k >= 0; k--) {
      const x = broken[k];
      if (i - x.at > SWEEP_BARS) {
        broken.splice(k, 1);
        continue;
      }
      x.ext = x.lv.high ? Math.max(x.ext, b.h) : Math.min(x.ext, b.l);
      if (x.lv.high ? b.c < x.lv.price : b.c > x.lv.price) {
        (x.lv.high ? backHigh : backLow).push({ lv: x.lv, ext: x.ext });
        broken.splice(k, 1);
      }
    }
    for (const l of sweptHigh) if (b.c < l.price) backHigh.push({ lv: l, ext: b.h }); else broken.push({ lv: l, at: i, ext: b.h });
    for (const l of sweptLow) if (b.c > l.price) backLow.push({ lv: l, ext: b.l }); else broken.push({ lv: l, at: i, ext: b.l });
    const hiPick = backHigh.sort((x, y) => y.lv.price - x.lv.price)[0];
    const loPick = backLow.sort((x, y) => x.lv.price - y.lv.price)[0];
    let hiSweep = hiPick?.lv;
    let loSweep = loPick?.lv;
    const canTrade = slot !== null && !used.has(slot.key);
    // Highest high / lowest low of bars from..i-1.
    const legHigh = (from: number) => {
      let k0 = from;
      for (let k = from; k < i; k++) if (bars[k].h > bars[k0].h) k0 = k;
      return k0;
    };
    const legLow = (from: number) => {
      let k0 = from;
      for (let k = from; k < i; k++) if (bars[k].l < bars[k0].l) k0 = k;
      return k0;
    };
    if (trace && (loSweep || hiSweep)) trace(b.t, `sweep ${[loSweep && `low ${loSweep.label} ${loSweep.price}`, hiSweep && `high ${hiSweep.label} ${hiSweep.price}`].filter(Boolean).join(" + ")} | session ${slot?.key ?? "none"}${slot && used.has(slot.key) ? " (already traded)" : ""}`);
    if (trace && sweptLow.some((l) => b.c <= l.price)) trace(b.t, `closed below ${sweptLow.filter((l) => b.c <= l.price).map((l) => l.label + " " + l.price).join(", ")} (close ${b.c}): a sweep only if a candle closes back above within ${SWEEP_BARS} candles`);
    if (trace && sweptHigh.some((l) => b.c >= l.price)) trace(b.t, `closed above ${sweptHigh.filter((l) => b.c >= l.price).map((l) => l.label + " " + l.price).join(", ")} (close ${b.c}): a sweep only if a candle closes back below within ${SWEEP_BARS} candles`);
    if (canTrade && loSweep) {
      let ref: number | null = null;
      // The level to close above: the last 5M swing high before the sweep (its leg high).
      const k = pivBefore(pivH, i);
      const prev = k === null ? null : pivBefore(pivH, k);
      const k0 = k === null ? null : legHigh(k);
      const lh = k0 !== null && prev !== null && bars[prev].h > bars[k0].h; // that swing is a lower high
      let tag = "";
      const prevL = pivBefore(pivL, loSweep.idx);
      // Reversal: LL -> LH -> sweep of the LL -> close above the LH (the last swing high before the sweep).
      if (prevL !== null && bars[prevL].l > loSweep.price && lh) {
        tag = "LL";
        ref = k0;
      }
      // Continuation: HH -> HL -> sweep of the HL -> close above the latest HH. The swept HL must be confirmed
      // (price made a higher high after it); the latest HH = the highest high from the HL to the sweep.
      else if (prevL !== null && bars[prevL].l < loSweep.price && loSweep.idx + 1 < i && hlConfirmed(loSweep.idx, i)) {
        tag = "HL";
        ref = legHigh(loSweep.idx + 1);
      }
      // Inside swing: LL (lower than the swing low before it) -> LH (the highest high between the LL and the
      // swept swing, below the swing high before the LL) -> swing low above the LL -> sweep -> close above the LH.
      // No close above the LH yet between the swing and the sweep (downtrend still intact).
      else if (prevL !== null && bars[prevL].l < loSweep.price && loSweep.idx - prevL > 1) {
        const pl2 = pivBefore(pivL, prevL), ph0 = pivBefore(pivH, prevL);
        let lhI = prevL + 1;
        for (let q = prevL + 1; q < loSweep.idx; q++) if (bars[q].h > bars[lhI].h) lhI = q;
        let intact = true;
        for (let q = loSweep.idx + 1; q < i; q++) if (bars[q].c > bars[lhI].h) intact = false;
        if (pl2 !== null && bars[pl2].l > bars[prevL].l && ph0 !== null && bars[ph0].h > bars[lhI].h && intact) {
          tag = "IL";
          ref = lhI;
        }
      }
      if (tag) loSweep = { ...loSweep, label: `5M swing low (${tag})` };
      if (trace) trace(b.t, ref !== null ? `BUY watch: needs a close above ${bars[ref].h}` : `BUY sweep rejected: no flow matched (LL reversal, HL continuation or inside swing low) | swept ${loSweep.price} @${loSweep.idx} vs swing low before it ${prevL === null ? "-" : bars[prevL].l + " @" + prevL} | last swing high ${k0 === null ? "-" : bars[k0].h + " @" + k0} vs the one before ${prev === null ? "-" : bars[prev].h + " @" + prev} | HL confirmed: ${hlConfirmed(loSweep.idx, i)} | i=${i}`);
      if (ref !== null) watch.long = { side: "long", sweep: { label: loSweep.label, price: loSweep.price, t: b.t, extreme: loPick!.ext }, idx: i, ref: { price: bars[ref].h, idx: ref }, key: slot.key };
    }
    if (canTrade && hiSweep) {
      let ref: number | null = null;
      // The level to close below: the last 5M swing low before the sweep (its leg low).
      const k = pivBefore(pivL, i);
      const prev = k === null ? null : pivBefore(pivL, k);
      const k0 = k === null ? null : legLow(k);
      const hl = k0 !== null && prev !== null && bars[prev].l < bars[k0].l; // that swing is a higher low
      let tag = "";
      const prevH = pivBefore(pivH, hiSweep.idx);
      // Reversal: HH -> HL -> sweep of the HH -> close below the HL (the last swing low before the sweep).
      if (prevH !== null && bars[prevH].h < hiSweep.price && hl) {
        tag = "HH";
        ref = k0;
      }
      // Continuation: LL -> LH -> sweep of the LH -> close below the latest LL. The swept LH must be confirmed
      // (price made a lower low after it); the latest LL = the lowest low from the LH to the sweep, not a
      // smaller pullback low after it.
      else if (prevH !== null && bars[prevH].h > hiSweep.price && hiSweep.idx + 1 < i && lhConfirmed(hiSweep.idx, i)) {
        tag = "LH";
        ref = legLow(hiSweep.idx + 1);
      }
      // Inside swing: HH (higher than the swing high before it) -> HL (the lowest low between the HH and the
      // swept swing, above the swing low before the HH) -> swing high below the HH -> sweep -> close below the HL.
      // No close below the HL yet between the swing and the sweep (uptrend still intact).
      else if (prevH !== null && bars[prevH].h > hiSweep.price && hiSweep.idx - prevH > 1) {
        const ph2 = pivBefore(pivH, prevH), pl0 = pivBefore(pivL, prevH);
        let hlI = prevH + 1;
        for (let q = prevH + 1; q < hiSweep.idx; q++) if (bars[q].l < bars[hlI].l) hlI = q;
        let intact = true;
        for (let q = hiSweep.idx + 1; q < i; q++) if (bars[q].c < bars[hlI].l) intact = false;
        if (ph2 !== null && bars[ph2].h < bars[prevH].h && pl0 !== null && bars[pl0].l < bars[hlI].l && intact) {
          tag = "IH";
          ref = hlI;
        }
      }
      if (tag) hiSweep = { ...hiSweep, label: `5M swing high (${tag})` };
      if (trace) trace(b.t, ref !== null ? `SELL watch: needs a close below ${bars[ref].l}` : `SELL sweep rejected: no flow matched (HH reversal, LH continuation or inside swing high) | swept ${hiSweep.price} @${hiSweep.idx} vs swing high before it ${prevH === null ? "-" : bars[prevH].h + " @" + prevH} | last swing low ${k0 === null ? "-" : bars[k0].l + " @" + k0} vs the one before ${prev === null ? "-" : bars[prev].l + " @" + prev} | LH confirmed: ${lhConfirmed(hiSweep.idx, i)} | i=${i}`);
      if (ref !== null) watch.short = { side: "short", sweep: { label: hiSweep.label, price: hiSweep.price, t: b.t, extreme: hiPick!.ext }, idx: i, ref: { price: bars[ref].l, idx: ref }, key: slot.key };
    }

    for (const side of ["long", "short"] as const) {
      const long = side === "long";
      // 4) CHoCH: a candle closes beyond the last lower high / higher low.
      const w = watch[side];
      if (w && w.idx !== i) {
        if (i - w.idx > CHOCH_WITHIN || slot?.key !== w.key) {
          if (trace) trace(b.t, `${side} watch dropped: ${slot?.key !== w.key ? "session ended" : "no CHoCH within 12 candles"} (level ${w.ref.price})`);
          watch[side] = null;
        }
        else {
          w.sweep.extreme = long ? Math.min(w.sweep.extreme, b.l) : Math.max(w.sweep.extreme, b.h);
          if (long ? b.c > w.ref.price : b.c < w.ref.price) {
            watch[side] = null;
            lastMss = { side, price: w.ref.price, t: b.t };
            // The move starts at the most extreme candle after the sweep.
            let e = w.idx;
            for (let k = w.idx; k <= i; k++) if (long ? bars[k].l < bars[e].l : bars[k].h > bars[e].h) e = k;
            shift[side] = { w, c: i, e };
            if (trace) trace(b.t, `${side} CHoCH: close ${b.c} beyond ${w.ref.price}`);
          }
        }
      }

      // 5) Mark the FVG of the move (or the OB) -> pending limit order.
      const s = shift[side];
      if (!s) continue;
      if (open || used.has(s.w.key) || slot?.key !== s.w.key || daily.isLocked(b.t)) {
        if (trace) trace(b.t, `${side} setup skipped: ${open ? "another trade is open/pending" : used.has(s.w.key) ? "session already traded" : daily.isLocked(b.t) ? "daily stop" : "session ended"}`);
        shift[side] = null;
        continue;
      }
      // FVGs of the move (third candle m, from the candle after the sweep extreme up to now).
      const gaps: { m: number; lo: number; hi: number }[] = [];
      for (let m = Math.max(s.e + 2, 2); m <= i; m++) {
        const a = bars[m - 2], c = bars[m];
        if (long && c.l > a.h) gaps.push({ m, lo: a.h, hi: c.l });
        if (!long && c.h < a.l) gaps.push({ m, lo: c.h, hi: a.l });
      }
      // The FVG box: the run of FVGs on back-to-back candles that starts by 2 candles after the CHoCH,
      // joined into one box (at most 3 FVGs). One FVG alone is a box too.
      const runs: (typeof gaps)[] = [];
      for (const g of gaps) {
        const last = runs[runs.length - 1];
        if (last && g.m === last[last.length - 1].m + 1) last.push(g);
        else runs.push([g]);
      }
      const pick = runs.filter((r) => r[0].m <= s.c + FVG_AFTER).pop() ?? [];
      const run = pick.slice(0, BOX_MAX);
      if (i - s.c < FVG_AFTER) continue; // the move's gap may still form on the next 2 candles: decide after them
      // The box is final when the candle after its last FVG adds no FVG (or it holds 3 already).
      if (run.length && run.length < BOX_MAX && run[run.length - 1].m === i) continue;
      shift[side] = null;
      let fvg: { lo: number; hi: number; n: number; done: number } | null = null;
      if (run.length) {
        fvg = { lo: Math.min(...run.map((g) => g.lo)), hi: Math.max(...run.map((g) => g.hi)), n: run.length, done: run[run.length - 1].m };
        // Entry is the box's 50%; if price already reached it after the box formed, the box is used up.
        const mid = (fvg.lo + fvg.hi) / 2;
        let hit = false;
        for (let q = fvg.done + 1; q <= i && !hit; q++) hit = long ? bars[q].l <= mid : bars[q].h >= mid;
        if (hit) {
          if (trace) trace(b.t, `${side} setup skipped: FVG box ${round(fvg.lo, d)}-${round(fvg.hi, d)} already touched at 50% before the order`);
          continue;
        }
      }
      let ob = s.e;
      for (let k = s.c - 1; k >= s.e; k--) {
        if (long ? bars[k].c < bars[k].o : bars[k].c > bars[k].o) {
          ob = k;
          break;
        }
      }
      const obLo = bars[ob].l, obHi = bars[ob].h;
      const zone = fvg ? { kind: "Fair value gap" as const, lo: fvg.lo, hi: fvg.hi } : { kind: "Order block" as const, lo: obLo, hi: obHi };
      const buf = Math.max(atr * 0.1, (inst.pip ?? 0) * 2);
      // FVG box: entry at 50% of the box, stop just beyond the box (above it for sells, below for buys).
      // No FVG: the order block, entry at its edge, stop beyond it.
      const entry = fvg ? (zone.lo + zone.hi) / 2 : long ? zone.hi : zone.lo;
      let stop = long ? zone.lo - buf : zone.hi + buf;
      if (Math.abs(entry - stop) < atr * 0.3) stop = long ? entry - atr * 0.3 : entry + atr * 0.3;
      if (long ? b.c <= entry : b.c >= entry) {
        if (trace) trace(b.t, `${side} setup skipped: price already back in the ${zone.kind} (close ${b.c}, entry ${round(entry, d)})`);
        continue; // price is already back in the zone
      }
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
      if (trace) trace(b.t, `${side} ORDER at ${t.entry} (${zone.kind} ${t.zoneLo}-${t.zoneHi}), stop ${t.stop}, target ${t.tp1}`);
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
    daily: { max: daily.max, run: daily.runOn(lastT), locked: daily.isLocked(lastT) },
  };
}

/** What to show live for ICT 5M: the open/pending trade, else a sweep waiting for its shift, else the last trade. */
export function ictSetup(bars: Bar[], step: number, lastPrice: number, p: Params, inst: Instrument, lossStop = DEFAULT_LOSS_STOP): SmcSetup {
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
