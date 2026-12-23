import type { NextRequest } from "next/server";
import { loadChartBars, loadMtfBars } from "@/lib/chartbars";
import { errorJson, parseRequest } from "@/lib/params";
import { simulateSmcMtf } from "@/lib/smcmtf";
import { simulateIct } from "@/lib/ict5m";
import { parseLossStop } from "@/lib/dailystop";
import { sizeIt } from "@/lib/strategy";

// Every setup with its outcome: SMC over the 1-minute history Yahoo keeps (about 30 days), ICT over 5-minute bars.
export async function GET(req: NextRequest) {
  const parsed = parseRequest(req.nextUrl.searchParams);
  if ("error" in parsed) return errorJson(parsed.error, 400);
  const { symbol, inst, params } = parsed;
  try {
    const ict = req.nextUrl.searchParams.get("strategy") === "ict5m";
    const lossStop = parseLossStop(req.nextUrl.searchParams.get("lossstop"));
    let sim, bars, tf, source;
    if (ict) {
      const cb = await loadChartBars(symbol, inst, "5m");
      sim = simulateIct(cb.bars, inst, cb.tf.sec, lossStop);
      [bars, tf, source] = [cb.bars, cb.tf.label, cb.source];
    } else {
      const m = await loadMtfBars(symbol, inst, Math.floor(Date.now() / 1000) - 30 * 86400);
      sim = simulateSmcMtf(m.b4, m.b15, m.b1, inst, lossStop);
      [bars, tf, source] = [m.b1, "4H · 15M · 1M", m.source];
    }
    const trades = sim.trades.map((t) => {
      const s = sizeIt({ side: t.side, entry: t.entry, entryTime: 0, entrySlot: 0, stop: t.stop, stopRule: "", target: t.tp1, targetR: t.tp1R, risk: t.risk, rewardRisk: t.tp1R, warnings: [] }, params, inst);
      return { ...t, units: s.units, lots: s.lots ?? null, maxLoss: s.maxLoss };
    });
    return Response.json(
      { symbol, instrument: inst, tf, from: bars[0]?.t ?? null, to: bars[bars.length - 1]?.t ?? null, source, trades, lockedDays: sim.lockedDays, lossStop },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorJson(e);
  }
}
