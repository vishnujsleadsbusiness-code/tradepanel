import type { NextRequest } from "next/server";
import { dailyAnalysis, smaSeries } from "@/lib/indicators";
import { loadDaily, loadIntraday } from "@/lib/marketdata";
import { errorJson, parseRequest } from "@/lib/params";
import { analyzeIntraday } from "@/lib/strategy";
import { loadChartBars, loadMtfBars } from "@/lib/chartbars";
import type { SmcSetup } from "@/lib/smcsetup";
import { smcMtfSetup } from "@/lib/smcmtf";
import { ictSetup } from "@/lib/ict5m";
import { parseLossStop } from "@/lib/dailystop";
import { local } from "@/lib/tz";

export async function GET(req: NextRequest) {
  const parsed = parseRequest(req.nextUrl.searchParams);
  if ("error" in parsed) return errorJson(parsed.error, 400);
  const { symbol, inst, params } = parsed;
  const now = Math.floor(Date.now() / 1000);
  try {
    const [intra, daily] = await Promise.all([loadIntraday(symbol, inst, params, now), loadDaily(symbol, inst)]);
    const bars = intra.bars;
    const price = intra.price;

    // Previous close = the last daily bar dated before the quote's own date.
    const qDate = local(intra.marketTime, daily.tz).date;
    const prior = daily.bars.filter((b) => local(b.t, daily.tz).date < qDate);
    const prevClose = prior.length ? prior[prior.length - 1].c : null;

    const signal = analyzeIntraday(bars, now, price, params, inst);
    const from = (signal.sessionOpen ?? now) - 30 * 3600;
    const to = (signal.sessionClose ?? now) + 3 * 3600;
    const dBars = daily.bars;

    // Strategy setup: SMC on 4H/15M/1M, or ICT on 5M (live only).
    let smc: SmcSetup | null = null;
    let smcError: string | null = null;
    if (!params.date) {
      try {
        if (req.nextUrl.searchParams.get("strategy") === "ict5m") {
          const cb = await loadChartBars(symbol, inst, "5m");
          smc = ictSetup(cb.bars, cb.tf.sec, price, params, inst, parseLossStop(req.nextUrl.searchParams.get("lossstop")));
        } else {
          // 3 days of 1-minute candles: enough for today's trades, the daily stop and the 1M swings.
          const m = await loadMtfBars(symbol, inst, now - 3 * 86400);
          smc = smcMtfSetup(m.b4, m.b15, m.b1, price, params, inst, parseLossStop(req.nextUrl.searchParams.get("lossstop")));
        }
      } catch (e) {
        smcError = e instanceof Error ? e.message : String(e);
      }
    }

    return Response.json(
      {
        symbol,
        instrument: inst,
        session: params.session,
        serverTime: now,
        source: { intraday: intra.source, daily: daily.source, note: intra.note ?? null },
        quote: {
          price,
          bid: intra.bid ?? null,
          ask: intra.ask ?? null,
          prevClose,
          change: prevClose ? price - prevClose : null,
          changePct: prevClose ? (price / prevClose - 1) * 100 : null,
          marketTime: intra.marketTime,
          name: intra.name,
        },
        intraday: { bars: bars.filter((b) => b.t >= from && b.t <= to) },
        daily: {
          analysis: dailyAnalysis(dBars),
          bars: dBars.slice(-260),
          ma20: smaSeries(dBars, 20).slice(-260),
          ma50: smaSeries(dBars, 50).slice(-260),
          ma200: smaSeries(dBars, 200).slice(-260),
        },
        signal,
        smc,
        smcError,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorJson(e);
  }
}
