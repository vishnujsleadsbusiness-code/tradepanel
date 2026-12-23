export const fmtP = (x: number | null | undefined, d: number) => (x == null || !Number.isFinite(x) ? "—" : x.toFixed(d));

export const fmtPct = (x: number | null | undefined, digits = 2) =>
  x == null || !Number.isFinite(x) ? "—" : `${x > 0 ? "+" : ""}${x.toFixed(digits)}%`;

export const fmtMoney = (x: number | null | undefined, digits = 2) =>
  x == null || !Number.isFinite(x) ? "—" : `$${x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const fmtNum = (x: number | null | undefined, digits = 0) =>
  x == null || !Number.isFinite(x) ? "—" : x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const fmts = new Map<string, Intl.DateTimeFormat>();
function f(key: string, opts: Intl.DateTimeFormatOptions) {
  let x = fmts.get(key);
  if (!x) fmts.set(key, (x = new Intl.DateTimeFormat("en-GB", opts)));
  return x;
}

/** 24-hour clock, e.g. "13:00". */
export const clock = (d: Date, tz: string) => f(`t:${tz}`, { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

export const fmtTime = (ts: number | null | undefined, tz: string) => (ts ? clock(new Date(ts * 1000), tz) : "—");

/** e.g. "Wed 23 Dec, 13:00". */
export const fmtDateTime = (ts: number | null | undefined, tz: string) =>
  ts ? `${f(`dt:${tz}`, { timeZone: tz, weekday: "short", day: "2-digit", month: "short" }).format(new Date(ts * 1000))}, ${clock(new Date(ts * 1000), tz)}` : "—";

export const tzCity = (tz: string) => (tz === "Asia/Kolkata" || tz === "Asia/Calcutta" ? "IST" : tz.split("/").pop()!.replace(/_/g, " "));
