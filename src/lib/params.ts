import { cleanSymbol, instrumentFor, SESSIONS } from "./markets";
import type { Bar, Direction, Instrument, Params, StopRule } from "./types";

const num = (v: string | null, def: number, lo: number, hi: number) => {
  const n = v === null || v === "" ? def : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

export function parseRequest(sp: URLSearchParams): { symbol: string; inst: Instrument; params: Params } | { error: string } {
  const symbol = cleanSymbol(sp.get("symbol"));
  if (!symbol) return { error: "Unknown or missing symbol" };
  const inst = instrumentFor(symbol);
  const session = SESSIONS[sp.get("session") || ""] || SESSIONS[inst.defaultSession];
  const stop = (sp.get("stop") || "or-mid") as StopRule;
  const dir = (sp.get("dir") || "both") as Direction;
  const date = sp.get("date");
  return {
    symbol,
    inst,
    params: {
      session,
      orMinutes: [5, 10, 15, 30, 60].includes(Number(sp.get("or"))) ? Number(sp.get("or")) : 15,
      stopRule: ["or-mid", "or-opposite", "atr"].includes(stop) ? stop : "or-mid",
      atrK: num(sp.get("atrk"), 1.5, 0.25, 10),
      targetR: num(sp.get("target"), 2, 0.5, 10),
      direction: ["both", "long", "short"].includes(dir) ? dir : "both",
      account: num(sp.get("account"), 5000, 0, 1e9),
      risk: num(sp.get("risk"), 50, 0, 1e8),
      date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    },
  };
}

export function mergeBars(...lists: Bar[][]): Bar[] {
  const m = new Map<number, Bar>();
  for (const l of lists) for (const b of l) m.set(b.t, b);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

export function errorJson(e: unknown, status = 502) {
  return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status });
}
