import type { NextRequest } from "next/server";
import { loadChartBars, loadMtfBars } from "@/lib/chartbars";
import { errorJson, parseRequest } from "@/lib/params";
import { simulateSmcMtf } from "@/lib/smcmtf";
import { zonedToUtc } from "@/lib/tz";
import { tradeWindow } from "@/lib/tradechart";
import { simulateIct } from "@/lib/ict5m";
import { parseLossStop } from "@/lib/dailystop";
import { sizeIt } from "@/lib/strategy";
import { local } from "@/lib/tz";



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
    if (strategy === "ict5m") {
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
