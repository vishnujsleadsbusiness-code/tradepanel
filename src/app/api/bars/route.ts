import type { NextRequest } from "next/server";
import { loadChartBars } from "@/lib/chartbars";
import { cleanSymbol, instrumentFor } from "@/lib/markets";
import { errorJson } from "@/lib/params";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const symbol = cleanSymbol(sp.get("symbol"));
  if (!symbol) return errorJson("Unknown or missing symbol", 400);
  try {
    const r = await loadChartBars(symbol, instrumentFor(symbol), sp.get("tf") || "15m");
    return Response.json(
      { symbol, tf: r.tf.id, step: r.tf.sec, source: r.source, basis: r.basis, note: r.note, bars: r.bars.slice(-3000) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorJson(e);
  }
}
