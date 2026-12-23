import type { NextRequest } from "next/server";
import { loadIntraday, loadPool } from "@/lib/marketdata";
import { errorJson, parseRequest } from "@/lib/params";
import { analyzeIntraday } from "@/lib/strategy";
import { runTimeMachine } from "@/lib/timemachine";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const parsed = parseRequest(sp);
  if ("error" in parsed) return errorJson(parsed.error, 400);
  const { symbol, inst, params } = parsed;
  const side = sp.get("side");
  const seed = Math.floor(Number(sp.get("seed") || 19)) || 19;
  const replays = Math.min(20000, Math.max(500, Math.floor(Number(sp.get("replays") || 10000)) || 10000));
  const now = Math.floor(Date.now() / 1000);
  try {
    // The plan comes from the same bars the page shows; the replay pool is 60 days of Yahoo bars,
    // used only as % moves bar to bar, so a spot vs futures price level does not matter.
    const [intra, pool] = await Promise.all([loadIntraday(symbol, inst, params, now), loadPool(symbol, inst)]);
    const signal = analyzeIntraday(intra.bars, now, intra.price, params, inst);
    const plan = signal.plan ?? (side === "long" || side === "short" ? signal.pending?.[side] : undefined);
    if (!plan) {
      return errorJson(
        signal.status === "triggered"
          ? "The signal has no valid stop for this rule."
          : `No entry yet (${signal.status}). Pick a side to replay the pending buy or sell level, or choose a past date.`,
        422,
      );
    }
    const tm = runTimeMachine(pool, signal.date, plan, params, inst, replays, seed);
    return Response.json(
      { symbol, instrument: inst, date: signal.date, status: signal.status, source: { plan: intra.source, pool: "yahoo" }, result: tm },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorJson(e);
  }
}
