import type { NextRequest } from "next/server";
import { aggregate, loadChartBars, loadMtfBars } from "@/lib/chartbars";
import { loadStoreM1, storeRange } from "@/lib/m1store";
import { roundBars } from "@/lib/strategy";
import { errorJson, parseRequest } from "@/lib/params";
import { simulateSmcMtf } from "@/lib/smcmtf";
import { zonedToUtc } from "@/lib/tz";
import { tradeWindow } from "@/lib/tradechart";
import { simulateIct } from "@/lib/ict5m";
import { parseLossStop } from "@/lib/dailystop";
import { sizeIt } from "@/lib/strategy";
import { local } from "@/lib/tz";

// A year of 1-minute candles takes a while to replay; give hosted (Vercel) functions up to 60 s.
export const maxDuration = 60;



/** Backtest a strategy between two dates (inclusive, in the given timezone). */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const parsed = parseRequest(sp);
  if ("error" in parsed) return errorJson(parsed.error, 400);
  const { symbol, inst, params } = parsed;
  const strategy = sp.get("strategy") || "smc";
  if (strategy !== "smc" && strategy !== "ict5m") return errorJson(`Unknown strategy "${strategy}".`, 400);
  const tz = sp.get("tz") || "Asia/Kolkata";
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return errorJson("Choose a From and a To date.", 400);
  if (from > to) return errorJson("From must be on or before To.", 400);
  try {
    // Simulate over the whole history (so structure is warmed up), then keep setups made in the window.
    // ICT runs on 5-minute candles (Yahoo: 60 days); SMC enters on 1-minute candles (Yahoo: about 30 days).
    const lossStop = parseLossStop(sp.get("lossstop"));
    // Target reward-to-risk for this backtest: 1:1 to 1:5 (default 1:3, the live setting).
    const rrIn = Math.round(Number(sp.get("rr")));
    const rr = rrIn >= 1 && rrIn <= 5 ? rrIn : 3;
    let sim, bars, tfLabel, source, note, step;
    // Older than Yahoo keeps (1m: ~30 days for SMC, 5m: 60 days for ICT)? Use the downloaded 1-minute
    // history (scripts/fetch_dukascopy.py) for every timeframe, so 4H, 15M, 5M and 1M all agree.
    const fromSec = zonedToUtc(from, 0, tz), toSec = zonedToUtc(to, 1440, tz);
    const nowSec = Math.floor(Date.now() / 1000);
    const store = inst.stream ? storeRange(inst.stream) : null;
    const useStore = store !== null && fromSec < nowSec - (strategy === "ict5m" ? 59 : 29) * 86400;
    if (useStore) {
      const m1 = roundBars(loadStoreM1(inst.stream!, fromSec - 30 * 86400, Math.min(toSec, nowSec)), inst.decimals);
      if (!m1.length) return errorJson(`No downloaded 1-minute history for ${inst.label} in this range (on disk: ${store.from} to ${store.to}).`, 404);
      if (strategy === "ict5m") {
        const b5 = aggregate(m1, 300);
        sim = simulateIct(b5, inst, 300, lossStop, rr);
        [bars, tfLabel, step] = [b5, "5m", 300];
      } else {
        sim = simulateSmcMtf(aggregate(m1, 14400), aggregate(m1, 900), m1, inst, lossStop, rr);
        [bars, tfLabel, step] = [m1, "4H · 15M · 1M", 60];
      }
      source = "Dukascopy 1-minute history (bid), saved on this computer";
      note = store.to < to ? `The downloaded history ends on ${store.to}; run scripts/fetch_dukascopy.py again to add newer days.` : null;
    } else if (strategy === "ict5m") {
      const cb = await loadChartBars(symbol, inst, "5m", "60d");
      sim = simulateIct(cb.bars, inst, cb.tf.sec, lossStop, rr);
      [bars, tfLabel, source, note, step] = [cb.bars, cb.tf.label, cb.source, cb.note, cb.tf.sec];
    } else {
      const m = await loadMtfBars(symbol, inst, zonedToUtc(from, 0, tz) - 86400, "60d");
      sim = simulateSmcMtf(m.b4, m.b15, m.b1, inst, lossStop, rr);
      [bars, tfLabel, source, note, step] = [m.b1, "4H · 15M · 1M", m.source, m.note, 60];
    }
    if (!bars.length) return errorJson("No candles for this symbol.", 404);
    const trades = sim.trades
      .filter((t) => {
        const dte = local(t.created, tz).date;
        return dte >= from && dte <= to;
      })
      .map((t) => {
        const s = sizeIt({ side: t.side, entry: t.entry, entryTime: 0, entrySlot: 0, stop: t.stop, stopRule: "", target: t.tp1, targetR: t.tp1R, risk: t.risk, rewardRisk: t.tp1R, warnings: [] }, params, inst);
        // Chart snapshot: entry-timeframe candles around the trade (1M for SMC, 5M for ICT).
        return { ...t, units: s.units, lots: s.lots ?? null, maxLoss: s.maxLoss, chart: tradeWindow(bars, step, t, inst.decimals) };
      });
    const first = bars[0].t, last = bars[bars.length - 1].t;
    return Response.json(
      {
        symbol,
        instrument: inst,
        strategy,
        tf: tfLabel,
        from,
        to,
        coverage: { from: local(first, tz).date, to: local(last, tz).date },
        source,
        note,
        trades,
        lossStop,
        rr,
        lockedDays: sim.lockedDays.filter((x) => x >= from && x <= to),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorJson(e);
  }
}
