export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };

export type Chart = {
  symbol: string;
  name: string;
  currency: string;
  exchangeTz: string;
  price: number;
  marketTime: number;
  bars: Bar[];
};

export type Direction = "both" | "long" | "short";
export type Side = "long" | "short";
export type StopRule = "or-mid" | "or-opposite" | "atr";

export type Session = {
  id: string;
  label: string;
  tz: string;
  open: string; // "HH:MM" local
  close: string; // "HH:MM" local
};

export type Instrument = {
  symbol: string;
  label: string;
  kind: "fx" | "metal" | "future" | "stock";
  decimals: number;
  pip?: number;
  defaultSession: string;
  stream?: string; // biquote symbol for live ticks (spot FX / metals)
};

export type Params = {
  session: Session;
  orMinutes: number;
  stopRule: StopRule;
  atrK: number;
  targetR: number;
  direction: Direction;
  account: number;
  risk: number;
  date?: string;
};

export type Plan = {
  side: Side;
  entry: number;
  entryTime: number; // unix sec, the trigger bar's close time
  entrySlot: number; // slot index of the trigger bar inside the session
  stop: number;
  stopRule: string;
  target: number;
  targetR: number;
  risk: number; // per unit
  rewardRisk: number;
  pips?: number;
  hypothetical?: boolean;
  warnings: string[];
  sizing?: Sizing;
};

export type Sizing = {
  units: number;
  lots?: number;
  notional: number;
  maxLoss: number;
  boundBy: string;
  note?: string;
};

export type LiveTrade = {
  state: "open" | "target" | "stop" | "closed";
  exitPrice?: number;
  exitTime?: number;
  lastPrice: number;
  rNow: number;
};

export type Signal = {
  status: "no-data" | "not-open" | "forming" | "waiting" | "triggered" | "expired";
  message: string;
  date: string;
  sessionOpen: number | null; // unix sec
  sessionClose: number | null;
  cutoff: number | null;
  orHigh?: number;
  orLow?: number;
  orMid?: number;
  orBars?: number;
  orNeeded: number;
  lastClose?: number;
  lastCloseTime?: number;
  plan?: Plan;
  pending?: { long?: Plan; short?: Plan };
  sizing?: Sizing;
  live?: LiveTrade;
};
