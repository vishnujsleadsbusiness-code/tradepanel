import { storeRange } from "@/lib/m1store";

// Which days of downloaded 1-minute history exist, per symbol (for the backtest's date limits).
export async function GET() {
  const out: Record<string, { from: string; to: string; days: number } | null> = {};
  for (const s of ["XAUUSD", "GBPUSD", "EURUSD"]) out[s] = storeRange(s);
  return Response.json(out, { headers: { "Cache-Control": "no-store" } });
}
