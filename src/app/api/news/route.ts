import type { NextRequest } from "next/server";
import { cleanSymbol } from "@/lib/markets";
import { errorJson } from "@/lib/params";
import { getNews } from "@/lib/yahoo";

export async function GET(req: NextRequest) {
  const symbol = cleanSymbol(req.nextUrl.searchParams.get("symbol"));
  if (!symbol) return errorJson("Unknown or missing symbol", 400);
  try {
    const items = await getNews(symbol);
    return Response.json({ symbol, items: items.slice(0, 25) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorJson(e);
  }
}
