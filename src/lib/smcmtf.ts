// SMC multi-timeframe strategy (4H -> 15M -> 1M), simulated on 1-minute candles.
//
//  1) 4H TREND   direction of the last 4H break of structure. Bullish -> BUY trades only, bearish -> SELL only.
//  2) 15M TREND  must agree with the 4H trend.
//  3) 15M ZONES  order blocks (born at each 15M break) and fair value gaps in that direction.
//  4) RETEST     price comes back into a 15M zone (first touch) inside the London or New York session.
//                From here on the 1-minute chart decides.
//  5) CONFIRM    whichever comes first, within 60 minutes of the retest:
//                a) 1M CHoCH: a 1M close beyond the last 1M swing (above it for buys). Entry: limit at the
//                   1M FVG of that move, else the 1M order block.
//                b) 1M IFVG: a 1M FVG against the trade (made on the way into the zone) is closed through,
//                   so it flips to support/resistance. Entry: limit at its edge when price retraces into it.
//  6) EXIT       stop beyond the 1M swing low (buys) / high (sells) of the retest; one target at 1:3.
//  7) SESSIONS   the retest, the confirmation and the fill must all happen inside one session (sessions.ts).
//                At most one trade per session: one London, one New York, so two a day. An unfilled order is
//                cancelled when its session ends, after 60 minutes, or if price runs to the target first.
//                One trade at a time.
import { DailyStop } from "./dailystop";
import { nyAfterLondon, sessionAt, sessionDoneMessage, sessionHours, sessionSlot } from "./sessions";
import { sizeIt } from "./strategy";
import type { Bar, Instrument, Params, Plan } from "./types";
import { dailyStopMessage, type DailyStopInfo, type SetupState, type SmcSetup, type SmcTrade, type TradeStatus, type ZoneKind } from "./smcsetup";

const RR = 3;
const PIVOT_4H = 3; // swing = 3 candles each side
const PIVOT_15M = 5;
const PIVOT_1M = 3;
const ZONE_LIFE = 86400; // a 15M zone not retested within 24 h is dropped
const CONFIRM_BARS = 60; // the 1M confirmation must come within 60 min of the retest
const LOOKBACK_1M = 30; // 1M swings / FVGs from up to 30 min before the retest count
const EXPIRE_SEC = 3600; // unfilled 1M limit order expires after 60 min
const MIN_FVG_1M = 0.25; // 1M gaps smaller than a quarter of the 1M ATR are noise
const MIN_RISK_ATR = 1; // stop at least 1 x 1M ATR from entry ...
const MIN_RISK_PIPS = 5; // ... and at least 5 pips on FX, so the spread cannot take it out
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

type Side = "long" | "short";
type Trend = 1 | -1 | 0;
type TrendEvt = { at: number; trend: Trend }; // trend known from unix time `at` (the candle's close)
type Brk = { kind: "BOS" | "CHoCH"; price: number; at: number };
export type Zone15 = { side: Side; kind: "Order block" | "Fair value gap"; lo: number; hi: number; t: number; at: number; dieAt: number; used: boolean };
type Watch = { zone: Zone15; idx: number; t: number; extreme: number; exIdx: number; key: string };
type Fvg1 = { dir: 1 | -1; lo: number; hi: number; idx: number };

/** Market structure on one timeframe: trend changes, breaks, and (optionally) the zones they leave. */
function structure(bars: Bar[], L: number, step: number, withZones: boolean) {
  const evts: TrendEvt[] = [];
  const breaks: Brk[] = [];
  const zones: Zone15[] = [];
  const live: Zone15[] = [];
  let trend: Trend = 0;
  let hi: { price: number; idx: number; crossed: boolean } | null = null;
  let lo: { price: number; idx: number; crossed: boolean } | null = null;
  let atr = 0, trSum = 0;

  const add = (side: Side, kind: Zone15["kind"], zLo: number, zHi: number, b: Bar, at: number) => {
    if (!withZones || !atr || zHi - zLo > atr * 3 || zHi <= zLo) return;
    if (side === "long" ? b.c <= zHi : b.c >= zLo) return; // price must be away from the zone
    const z: Zone15 = { side, kind, lo: zLo, hi: zHi, t: b.t, at, dieAt: Infinity, used: false };
    zones.push(z);
    live.push(z);
  };
  const kill = (side: Side, at: number) => {
    for (let k = live.length - 1; k >= 0; k--) if (live[k].side === side) live.splice(k, 1)[0].dieAt = at;
  };

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const at = b.t + step;
    const pc = i ? bars[i - 1].c : b.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    if (i < 14) atr = (trSum += tr) / (i + 1);
    else atr = (atr * 13 + tr) / 14;

    // A close through the far edge kills a zone.
    for (let k = live.length - 1; k >= 0; k--) {
      const z = live[k];
      if (z.side === "long" ? b.c < z.lo : b.c > z.hi) live.splice(k, 1)[0].dieAt = at;
    }
    // Pivot confirmed L candles back.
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
    if (hi && !hi.crossed && b.c > hi.price) {
      breaks.push({ kind: trend === -1 ? "CHoCH" : "BOS", price: hi.price, at });
      if (trend === -1) kill("short", at);
      if (trend !== 1) evts.push({ at, trend: 1 });
      trend = 1;
      hi.crossed = true;
      let k0 = hi.idx;
      for (let k = hi.idx; k < i; k++) if (bars[k].l < bars[k0].l) k0 = k;
      add("long", "Order block", bars[k0].l, bars[k0].h, b, at);
    }
    if (lo && !lo.crossed && b.c < lo.price) {
      breaks.push({ kind: trend === 1 ? "CHoCH" : "BOS", price: lo.price, at });
      if (trend === 1) kill("long", at);
      if (trend !== -1) evts.push({ at, trend: -1 });
      trend = -1;
      lo.crossed = true;
      let k0 = lo.idx;
      for (let k = lo.idx; k < i; k++) if (bars[k].h > bars[k0].h) k0 = k;
      add("short", "Order block", bars[k0].l, bars[k0].h, b, at);
    }
    if (i >= 2 && trend !== 0 && atr) {
      const a = bars[i - 2];
      if (trend === 1 && b.l > a.h && b.l - a.h >= atr * 0.15) add("long", "Fair value gap", a.h, b.l, b, at);
      if (trend === -1 && b.h < a.l && a.l - b.h >= atr * 0.15) add("short", "Fair value gap", b.h, a.l, b, at);
    }
  }
  return { evts, breaks, zones };
}

export type MtfSim = {
  trades: SmcTrade[];
  watch: Watch | null;
  armed: Zone15[]; // 15M zones still waiting for a retest at the last candle
  t4: Trend;
  t15: Trend;
  lastBreak?: { kind: string; price: number; t: number };
  lockedDays: string[];
  daily: DailyStopInfo;
  used: string[]; // sessions that already had their trade
  dayDone: string[]; // New York sessions skipped because London hit its target that day
};

/** rr: the reward-to-risk of the single target (live 1:3; the backtest can pick 1:1 to 1:5). */
export function simulateSmcMtf(b4: Bar[], b15: Bar[], b1: Bar[], inst: Instrument, lossStop = 3, rr = RR): MtfSim {
  const daily = new DailyStop(lossStop);
  const d = inst.decimals;
  const pip = inst.pip ?? 0;
  const s4 = structure(b4, PIVOT_4H, 14400, false);
  const s15 = structure(b15, PIVOT_15M, 900, true);
  const trades: SmcTrade[] = [];
  let open: SmcTrade | null = null;
  let watch: Watch | null = null;
  let armed: Zone15[] = [];
  let t4: Trend = 0, t15: Trend = 0, p4 = 0, p15 = 0, pz = 0, pb = 0;
  let lastBreak: MtfSim["lastBreak"];
  let atr = 0, trSum = 0;
  let swH: { price: number; idx: number } | null = null;
  let swL: { price: number; idx: number } | null = null;
  const fvgs: Fvg1[] = [];
  const used = new Set<string>(); // one filled trade per session
  const dayDone = new Set<string>();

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

  for (let i = 0; i < b1.length; i++) {
    const b = b1[i];
    const slot = sessionSlot(b.t);

    // 1) Manage the open trade (made on an earlier candle).
    if (open) {
      const t: SmcTrade = open;
      const long = t.side === "long";
      if (t.status === "pending") {
        if (slot?.key !== t.session) finish(t, "cancelled", b.t, undefined, "session ended before a fill");
        else if (b.t - t.created > EXPIRE_SEC) finish(t, "expired", b.t, undefined, "not filled within 60 min");
        else if (long ? b.l <= t.entry : b.h >= t.entry) {
          t.status = "active";
          t.entryTime = b.t;
          used.add(t.session!);
          if (long ? b.l <= t.stop : b.h >= t.stop) finish(t, "stopped", b.t, t.stop, "filled and stopped in the same candle");
        } else if (long ? b.h >= t.tp1 : b.l <= t.tp1) finish(t, "cancelled", b.t, undefined, "price reached the target without a fill");
      } else if (t.status === "active") {
        if (long ? b.l <= t.stop : b.h >= t.stop) finish(t, "stopped", b.t, t.stop);
        else if (long ? b.h >= t.tp1 : b.l <= t.tp1) finish(t, "target", b.t, t.tp1);
      }
    }

    // 2) 1M ATR (Wilder 14), for buffers.
    const pc = i ? b1[i - 1].c : b.c;
    const tr = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
    if (i < 14) atr = (trSum += tr) / (i + 1);
    else atr = (atr * 13 + tr) / 14;

    // 3) Higher timeframes as known at this minute (closed candles only).
    while (p4 < s4.evts.length && s4.evts[p4].at <= b.t) t4 = s4.evts[p4++].trend;
    while (p15 < s15.evts.length && s15.evts[p15].at <= b.t) t15 = s15.evts[p15++].trend;
    while (pb < s15.breaks.length && s15.breaks[pb].at <= b.t) {
      const x = s15.breaks[pb++];
      lastBreak = { kind: x.kind, price: x.price, t: x.at - 900 };
    }
    while (pz < s15.zones.length && s15.zones[pz].at <= b.t) armed.push(s15.zones[pz++]);
    armed = armed.filter((z) => !z.used && b.t < z.dieAt && b.t < z.at + ZONE_LIFE);

    // 4) After a retest: wait for the 1M confirmation.
    if (watch && watch.idx < i) {
      const w: Watch = watch;
      const long = w.zone.side === "long";
      const dir = long ? 1 : -1;
      if (b.t >= w.zone.dieAt || i - w.idx > CONFIRM_BARS || slot?.key !== w.key || t4 !== dir || t15 !== dir) watch = null;
      else {
        if (long ? b.l < w.extreme : b.h > w.extreme) {
          w.extreme = long ? b.l : b.h;
          w.exIdx = i;
        }
        let made: { kind: ZoneKind; lo: number; hi: number; confirm: string; mss?: number } | null = null;
        // a) 1M CHoCH: close beyond the last 1M swing.
        const ref = long ? swH : swL;
        if (ref && ref.idx >= w.idx - LOOKBACK_1M && (long ? b.c > ref.price : b.c < ref.price)) {
          let fvg: { lo: number; hi: number } | null = null;
          for (let m = Math.max(w.exIdx + 2, 2); m <= i; m++) {
            const a = b1[m - 2], c = b1[m];
            if (long && c.l > a.h && c.l - a.h >= atr * MIN_FVG_1M) fvg = { lo: a.h, hi: c.l };
            if (!long && c.h < a.l && a.l - c.h >= atr * MIN_FVG_1M) fvg = { lo: c.h, hi: a.l };
          }
          let ob = w.exIdx;
          for (let k = i - 1; k >= w.exIdx; k--) {
            if (long ? b1[k].c < b1[k].o : b1[k].c > b1[k].o) {
              ob = k;
              break;
            }
          }
          made = fvg ? { kind: "Fair value gap", ...fvg, confirm: "1M CHoCH", mss: ref.price } : { kind: "Order block", lo: b1[ob].l, hi: b1[ob].h, confirm: "1M CHoCH", mss: ref.price };
        } else {
          // b) 1M IFVG: an opposite FVG from the move into the zone is closed through.
          let f: Fvg1 | null = null;
          for (const x of fvgs) if (x.dir === -dir && x.idx >= w.idx - LOOKBACK_1M && x.idx < i && (long ? b.c > x.hi : b.c < x.lo) && (!f || x.idx > f.idx)) f = x;
          if (f) made = { kind: "Inverse FVG", lo: f.lo, hi: f.hi, confirm: "1M IFVG" };
        }
        if (made) {
          watch = null;
          const entry = long ? made.hi : made.lo;
          const buf = Math.max(atr * 0.15, pip);
          let stop = long ? w.extreme - buf : w.extreme + buf;
          const minRisk = Math.max(atr * MIN_RISK_ATR, pip * MIN_RISK_PIPS);
          if (Math.abs(entry - stop) < minRisk) stop = entry - dir * minRisk;
          const away = long ? b.c > entry : b.c < entry;
          if (!open && away && (long ? stop < entry : stop > entry) && !daily.isLocked(b.t) && !used.has(w.key)) {
            const risk = Math.abs(entry - stop);
            const tp = entry + dir * rr * risk;
            const z = w.zone;
            const t: SmcTrade = {
              id: `smc:${z.side}:${b.t}`,
              side: z.side,
              zoneKind: made.kind,
              zoneLo: round(made.lo, d),
              zoneHi: round(made.hi, d),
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
              strategy: "smc",
              confirm: made.confirm,
              mss: made.mss !== undefined ? { price: round(made.mss, d), t: b.t } : undefined,
              htfZone: { kind: z.kind, lo: round(z.lo, d), hi: round(z.hi, d), t: z.t, tapT: w.t },
              session: w.key,
            };
            trades.push(t);
            open = t;
          }
        }
      }
    }

    // 5) Retests of 15M zones (first touch only).
    for (const z of armed) {
      if (z.used || (z.side === "long" ? b.l > z.hi : b.h < z.lo)) continue;
      z.used = true;
      const dir = z.side === "long" ? 1 : -1;
      if (!watch && !open && slot && !used.has(slot.key) && t4 === dir && t15 === dir && !daily.isLocked(b.t))
        watch = { zone: z, idx: i, t: b.t, extreme: z.side === "long" ? b.l : b.h, exIdx: i, key: slot.key };
    }

    // 6) 1M fair value gaps (for IFVG) and 1M swings (for CHoCH), from closed candles.
    if (i >= 2 && atr) {
      const a = b1[i - 2];
      if (b.l > a.h && b.l - a.h >= atr * MIN_FVG_1M) fvgs.push({ dir: 1, lo: a.h, hi: b.l, idx: i });
      if (b.h < a.l && a.l - b.h >= atr * MIN_FVG_1M) fvgs.push({ dir: -1, lo: b.h, hi: a.l, idx: i });
      if (fvgs.length > 300) fvgs.splice(0, fvgs.length - 200);
    }
    const j = i - PIVOT_1M;
    if (j >= PIVOT_1M) {
      let isH = true, isL = true;
      for (let k = j - PIVOT_1M; k <= j + PIVOT_1M; k++) {
        if (k === j) continue;
        if (b1[k].h >= b1[j].h) isH = false;
        if (b1[k].l <= b1[j].l) isL = false;
      }
      if (isH) swH = { price: b1[j].h, idx: j };
      if (isL) swL = { price: b1[j].l, idx: j };
    }
  }
  const lastT = b1.length ? b1[b1.length - 1].t : 0;
  return { trades, watch, armed, t4, t15, lastBreak, lockedDays: [...daily.locked], daily: { max: daily.max, run: daily.runOn(lastT), locked: daily.isLocked(lastT) }, used: [...used], dayDone: [...dayDone] };
}

const TREND_TXT = (t: Trend) => (t === 1 ? "bullish" : t === -1 ? "bearish" : "none");
const zoneName = (k: string) => (k === "Order block" ? "OB" : k === "Fair value gap" ? "FVG" : "IFVG");

/** What to show live: the open/pending trade, else a retest waiting for 1M, else the zone to wait for. */
export function smcMtfSetup(b4: Bar[], b15: Bar[], b1: Bar[], lastPrice: number, p: Params, inst: Instrument, lossStop = 3, tz = "Asia/Kolkata"): SmcSetup {
  const d = inst.decimals;
  const now = b1.length ? b1[b1.length - 1].t : Math.floor(Date.now() / 1000);
  const city = tz === "Asia/Kolkata" ? "IST" : tz;
  const base: SmcSetup = { tf: "1m", trend: "none", state: "none", lastPrice, reasons: [], message: "", others: 0, strategy: "smc", single: true };
  if (b4.length < 20 || b15.length < 60 || b1.length < 60) return { ...base, message: "Not enough 4H / 15M / 1M candles yet." };
  const sim = simulateSmcMtf(b4, b15, b1, inst, lossStop);
  const sess = sessionAt(now);
  const htf = { h4: TREND_TXT(sim.t4), m15: TREND_TXT(sim.t15), session: sess, hours: sessionHours(now, tz, city) };
  Object.assign(base, { trend: TREND_TXT(sim.t15), htf, lastBreak: sim.lastBreak, dailyStop: sim.daily });
  const aligned = sim.t4 !== 0 && sim.t4 === sim.t15;
  const side: Side | undefined = aligned ? (sim.t4 === 1 ? "long" : "short") : undefined;
  const live = sim.trades.filter((t) => t.status === "pending" || t.status === "active").pop();
  const recent = [...sim.trades].reverse().find((x) => x.entryTime !== undefined && (x.exitTime ?? now) >= now - 3600);
  const fmtZ = (z: { kind: string; lo: number; hi: number }) => `15M ${zoneName(z.kind)} ${z.lo.toFixed(d)} – ${z.hi.toFixed(d)}`;

  if (!live && sim.daily.locked) return { ...base, badge: "daily stop", message: dailyStopMessage(sim.daily.max) };
  const slotNow = sessionSlot(now);
  if (!live && !recent && slotNow && sim.used.includes(slotNow.key)) {
    const won = sim.dayDone.includes(slotNow.key);
    return { ...base, badge: won ? "London won · day done" : `${slotNow.name} done`, message: sessionDoneMessage(now, won)! };
  }
  const t = live ?? (sim.watch ? undefined : recent);
  if (!t) {
    const trendTxt = `4H ${htf.h4} · 15M ${htf.m15}`;
    if (sim.watch) {
      const w = sim.watch;
      const long = w.zone.side === "long";
      return {
        ...base,
        side: w.zone.side,
        badge: "retest · waiting 1M",
        htfZone: { kind: w.zone.kind, lo: w.zone.lo, hi: w.zone.hi, t: w.zone.t, tapT: w.t },
        zone: { kind: w.zone.kind, lo: w.zone.lo, hi: w.zone.hi, t: w.zone.t, born: w.zone.t },
        reasons: [trendTxt, `${fmtZ(w.zone)} retested`, `Needs a 1M CHoCH ${long ? "up" : "down"} or a 1M IFVG flip within 60 min`],
        message: `Price is retesting the ${long ? "bullish" : "bearish"} ${fmtZ(w.zone)}. Watching the 1-minute chart for a CHoCH or an inverse FVG. When one prints, a ${long ? "BUY" : "SELL"} limit is placed.`,
      };
    }
    if (!aligned)
      return { ...base, badge: "4H ≠ 15M", reasons: [trendTxt], message: `No trades: the 4H trend is ${htf.h4} and the 15M trend is ${htf.m15}. Trades are only taken when both point the same way.` };
    const long = side === "long";
    const zs = sim.armed.filter((z) => z.side === side).sort((a, b) => Math.abs(lastPrice - (long ? a.hi : a.lo)) - Math.abs(lastPrice - (long ? b.hi : b.lo)));
    const z = zs[0];
    const when = sess ? "" : ` No session is open now (${htf.hours}); a retest only counts inside a session.`;
    if (!z) return { ...base, side, badge: "waiting for zone", reasons: [trendTxt], message: `4H and 15M are both ${htf.h4}. Waiting for a new 15M ${long ? "bullish" : "bearish"} order block or FVG.${when}` };
    return {
      ...base,
      side,
      badge: "waiting for retest",
      zone: { kind: z.kind, lo: z.lo, hi: z.hi, t: z.t, born: z.t },
      htfZone: { kind: z.kind, lo: z.lo, hi: z.hi, t: z.t },
      others: zs.length - 1,
      reasons: [trendTxt, `Nearest ${fmtZ(z)}${zs.length > 1 ? ` (+${zs.length - 1} more)` : ""}`, "Then a 1M CHoCH or 1M IFVG gives the entry"],
      message: `4H and 15M are both ${htf.h4}: ${long ? "BUY" : "SELL"} trades only. Waiting for price to come back into the ${fmtZ(z)} (${Math.abs(lastPrice - (long ? z.hi : z.lo)).toFixed(d)} away), then for a 1-minute confirmation.${when}`,
    };
  }

  const long = t.side === "long";
  const dir = long ? 1 : -1;
  const state = (["pending", "active", "target", "stopped"].includes(t.status) ? t.status : "none") as SetupState;
  const plan: Plan = { side: t.side, entry: t.entry, entryTime: t.entryTime ?? 0, entrySlot: 0, stop: t.stop, stopRule: "", target: t.tp1, targetR: RR, risk: t.risk, rewardRisk: RR, warnings: [] };
  const zoneTxt = `1M ${zoneName(t.zoneKind)} ${t.zoneLo.toFixed(d)} – ${t.zoneHi.toFixed(d)}`;
  const hz = t.htfZone!;
  const message =
    state === "pending"
      ? `${long ? "BUY" : "SELL"} LIMIT at ${t.entry.toFixed(d)}: ${fmtZ(hz)} retested, then a ${t.confirm}. Wait for price to come back into the ${zoneTxt} (${Math.abs(lastPrice - t.entry).toFixed(d)} away).`
      : state === "active"
        ? `${long ? "Long" : "Short"} is ACTIVE from ${t.entry.toFixed(d)}. Stop ${t.stop.toFixed(d)}, target ${t.tp1.toFixed(d)} (1:3).`
        : state === "target"
          ? `Last trade hit its 1:3 target at ${t.tp1.toFixed(d)}. Waiting for the next 15M retest.`
          : state === "stopped"
            ? `Last trade was stopped at ${t.stop.toFixed(d)} (−1R). Waiting for the next 15M retest.`
            : "";
  const rNow = state === "active" ? ((lastPrice - t.entry) * dir) / t.risk : t.resultR;
  return {
    ...base,
    side: t.side,
    zone: { kind: t.zoneKind, lo: t.zoneLo, hi: t.zoneHi, t: t.created, born: t.created },
    htfZone: hz,
    confirm: t.confirm,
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
    mss: t.mss,
    reasons: [
      `4H ${htf.h4} · 15M ${htf.m15}`,
      `${fmtZ(hz)} retested`,
      `${t.confirm}${t.mss ? ` (close ${long ? "above" : "below"} ${t.mss.price.toFixed(d)})` : ""}`,
      `Entry at the ${long ? "top" : "bottom"} of the ${zoneTxt}`,
      `Stop beyond the 1M swing ${long ? "low" : "high"} · target 1:3`,
    ],
    message,
  };
}
