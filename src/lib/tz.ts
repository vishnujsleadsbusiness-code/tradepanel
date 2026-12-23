// Time-zone helpers built on Intl, so DST is handled without tz files.

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export type LocalTime = { date: string; minutes: number; seconds: number; weekday: string };

export function local(tsSec: number, tz: string): LocalTime {
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(tsSec * 1000))) parts[p.type] = p.value;
  const h = Number(parts.hour) % 24;
  const m = Number(parts.minute);
  const s = Number(parts.second);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: h * 60 + m,
    seconds: h * 3600 + m * 60 + s,
    weekday: parts.weekday,
  };
}

export function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** Unix seconds for local date + minutes-of-day in tz (DST-correct to the minute). */
export function zonedToUtc(date: string, minutes: number, tz: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60) / 1000;
  // Correct by the zone offset at the guess, twice to settle across DST edges.
  let t = guess;
  for (let i = 0; i < 2; i++) {
    const l = local(t, tz);
    const [ly, lmo, ld] = l.date.split("-").map(Number);
    const asUtc = Date.UTC(ly, lmo - 1, ld, 0, 0) / 1000 + l.seconds;
    t += guess - asUtc;
  }
  return t;
}
