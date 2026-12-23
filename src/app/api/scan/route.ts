import type { NextRequest } from "next/server";
import { dailyAnalysis } from "@/lib/indicators";
import { cleanSymbol, instrumentFor } from "@/lib/markets";
import { loadDaily } from "@/lib/marketdata";

export async function GET(req: NextRequest) {
  const raw = (req.nextUrl.searchParams.get("symbols") || "").split(",");
  const symbols = [...new Set(raw.map(cleanSymbol).filter((s): s is string => !!s))].slice(0, 40);
  const results: unknown[] = new Array(symbols.length);
  let next = 0;
  async function worker() {
    while (next < symbols.length) {
      const i = next++;
      const symbol = symbols[i];
      try {
        const inst = instrumentFor(symbol);
        const d = await loadDaily(symbol, inst);
        const named = instrumentFor(symbol, d.name);
        results[i] = { symbol, instrument: named, name: d.name, price: d.price, source: d.source, analysis: dailyAnalysis(d.bars) };
      } catch (e) {
        results[i] = { symbol, error: e instanceof Error ? e.message : String(e) };
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return Response.json({ asOf: Math.floor(Date.now() / 1000), results }, { headers: { "Cache-Control": "no-store" } });
}
