// Shared types for the strategy engines: SMC (smcmtf.ts, 4H -> 15M -> 1M) and ICT 5M (ict5m.ts).
import type { Sizing } from "./types";

export type TradeStatus = "pending" | "active" | "tp1" | "tp2" | "breakeven" | "stopped" | "cancelled" | "expired" | "target";
export type SetupState = "pending" | "active" | "tp1" | "tp2" | "breakeven" | "stopped" | "target" | "none";
export type StrategyId = "smc" | "ict5m";
export const STRATEGY_LABEL: Record<StrategyId, string> = { smc: "SMC", ict5m: "ICT 5M liquidity" };
export type Sweep = { label: string; price: number; t: number; extreme: number };

export type SmcTrade = {
  id: string;
  side: "long" | "short";
  zoneKind: ZoneKind;
  zoneLo: number;
  zoneHi: number;
  created: number; // unix sec: the bar that formed the zone
  entry: number;
  stop: number;
  tp1: number;
  tp2: number;
  tp1R: number;
  tp2R: number;
  tp2Label: string;
  risk: number;
  status: TradeStatus;
  entryTime?: number;
  tp1Time?: number;
  exitTime?: number;
  exitPrice?: number;
  resultR?: number; // closed trades: half at TP1, half at TP2 / breakeven (ICT 5M: −1R or +3R)
  note?: string;
  strategy?: StrategyId;
  sweep?: Sweep; // ICT 5M: the liquidity taken before the shift
  mss?: { price: number; t: number }; // ICT 5M: the swing that was broken; SMC: the 1M swing of the CHoCH
  confirm?: string; // SMC: "1M CHoCH" or "1M IFVG"
  session?: string; // the session the whole trade happened in, e.g. "London 2026-12-22"
  htfZone?: HtfZone; // SMC: the 15M zone whose retest started the trade
};

export type ZoneKind = "Order block" | "Fair value gap" | "Inverse FVG";
/** A 15-minute order block / FVG; tapT is when price came back into it. */
export type HtfZone = { kind: "Order block" | "Fair value gap"; lo: number; hi: number; t: number; tapT?: number };

export type SmcSetup = {
  tf: string;
  trend: "bullish" | "bearish" | "none";
  side?: "long" | "short";
  zone?: { kind: ZoneKind; hi: number; lo: number; t: number; born: number };
  entry?: number;
  stop?: number;
  tp1?: number;
  tp2?: number;
  tp1R?: number;
  tp2R?: number;
  tp2Label?: string;
  risk?: number;
  pips?: number;
  state: SetupState;
  entryTime?: number;
  tp1Time?: number;
  exitTime?: number;
  exitPrice?: number;
  rNow?: number;
  lastPrice: number;
  sizing?: Sizing;
  lastBreak?: { kind: string; price: number; t: number };
  reasons: string[];
  message: string;
  others: number;
  strategy?: StrategyId;
  single?: boolean; // one target only (TP1 = TP2)
  sweep?: Sweep;
  mss?: { price: number; t: number };
  dailyStop?: DailyStopInfo;
  htf?: { h4?: string; m15?: string; session: string | null; hours: string }; // SMC: 4H and 15M trend; both: open session
  htfZone?: HtfZone;
  confirm?: string;
  badge?: string; // short state text for the card header when there is no order
};

/** Daily-stop status at the latest candle. */
export type DailyStopInfo = { max: number; run: number; locked: boolean };

export const dailyStopMessage = (max: number) =>
  `Daily stop: ${max} losses today. No new trades for the rest of the day; trading starts again tomorrow (IST).`;
