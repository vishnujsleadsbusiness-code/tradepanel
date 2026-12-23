export type TfId = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export type Timeframe = {
  id: TfId;
  label: string;
  sec: number;
  bq: string; // biquote interval
  yahoo: { interval: string; range: string; aggregate?: number }; // aggregate: combine N source bars
};

export const TIMEFRAMES: Timeframe[] = [
  { id: "1m", label: "1m", sec: 60, bq: "1m", yahoo: { interval: "1m", range: "5d" } },
  { id: "5m", label: "5m", sec: 300, bq: "5m", yahoo: { interval: "5m", range: "10d" } },
  { id: "15m", label: "15m", sec: 900, bq: "15m", yahoo: { interval: "15m", range: "30d" } },
  { id: "1h", label: "1H", sec: 3600, bq: "1h", yahoo: { interval: "1h", range: "6mo" } },
  { id: "4h", label: "4H", sec: 14400, bq: "4h", yahoo: { interval: "1h", range: "2y", aggregate: 4 } },
  { id: "1d", label: "1D", sec: 86400, bq: "1d", yahoo: { interval: "1d", range: "5y" } },
];

export const tfById = (id: string | null | undefined): Timeframe => TIMEFRAMES.find((t) => t.id === id) ?? TIMEFRAMES[2];
