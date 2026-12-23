import type { Instrument, Session } from "./types";

export const SESSIONS: Record<string, Session> = {
  london: { id: "london", label: "London 08:00–16:30", tz: "Europe/London", open: "08:00", close: "16:30" },
  newyork: { id: "newyork", label: "New York 08:00–16:30", tz: "America/New_York", open: "08:00", close: "16:30" },
  tokyo: { id: "tokyo", label: "Tokyo 09:00–15:00", tz: "Asia/Tokyo", open: "09:00", close: "15:00" },
  nyse: { id: "nyse", label: "US stocks 09:30–16:00", tz: "America/New_York", open: "09:30", close: "16:00" },
};

export const PRESETS: Instrument[] = [
  { symbol: "EURUSD=X", label: "EUR/USD", kind: "fx", decimals: 5, pip: 0.0001, defaultSession: "london", stream: "EURUSD" },
  { symbol: "GBPUSD=X", label: "GBP/USD", kind: "fx", decimals: 5, pip: 0.0001, defaultSession: "london", stream: "GBPUSD" },
  { symbol: "GC=F", label: "Gold (XAU/USD)", kind: "metal", decimals: 2, defaultSession: "newyork", stream: "XAUUSD" },
];

const SYMBOL_RE = /^[A-Z0-9.^=\-]{1,15}$/;

export function cleanSymbol(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().toUpperCase();
  // Friendly aliases.
  if (s === "XAUUSD" || s === "XAU/USD" || s === "GOLD") s = "GC=F";
  else if (/^[A-Z]{6}$/.test(s) && /(USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD)$/.test(s) && /^(USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD)/.test(s))
    s = `${s}=X`;
  else if (/^[A-Z]{3}\/[A-Z]{3}$/.test(s)) s = `${s.replace("/", "")}=X`;
  return SYMBOL_RE.test(s) ? s : null;
}

export function instrumentFor(symbol: string, name?: string): Instrument {
  const p = PRESETS.find((x) => x.symbol === symbol);
  if (p) return p;
  if (symbol.endsWith("=X")) {
    const jpy = symbol.includes("JPY");
    return {
      symbol,
      label: name || `${symbol.slice(0, 3)}/${symbol.slice(3, 6)}`,
      kind: "fx",
      decimals: jpy ? 3 : 5,
      pip: jpy ? 0.01 : 0.0001,
      defaultSession: "london",
      stream: symbol.slice(0, 6),
    };
  }
  if (symbol.endsWith("=F")) return { symbol, label: name || symbol, kind: "future", decimals: 2, defaultSession: "newyork" };
  return { symbol, label: name || symbol, kind: "stock", decimals: 2, defaultSession: "nyse" };
}
