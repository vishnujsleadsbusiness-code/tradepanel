// Trading sessions. Both strategies trade only inside a session, at most one trade per session:
// one in London, one in New York, so at most two a day.
// If the London trade hits its target, the day is done: no New York trade that day.
// A London loss (or no London trade) leaves the New York session open.
//
//  London    08:00 London time until New York opens (the overlap belongs to New York)
//  New York  08:00 – 17:00 New York time
//
// Hours are each city's own local time, so summer-time changes are handled automatically.
// Winter in IST: London 13:30–18:30, New York 18:30–03:30.
import { local } from "./tz";

const LON = "Europe/London";
const NY = "America/New_York";
const OPEN = 8 * 60;
const NY_CLOSE = 17 * 60;

export type SessionName = "London" | "New York";
/** The session at a time; `key` names that one session (name + its local date), e.g. "London 2026-12-22". */
export type SessionSlot = { name: SessionName; key: string };

const weekday = (w: string) => w !== "Sat" && w !== "Sun";

export function sessionSlot(t: number): SessionSlot | null {
  const ny = local(t, NY);
  if (weekday(ny.weekday) && ny.minutes >= OPEN && ny.minutes < NY_CLOSE) return { name: "New York", key: `New York ${ny.date}` };
  const lon = local(t, LON);
  // London has opened and New York has not yet (same calendar day in New York, before 08:00).
  if (weekday(lon.weekday) && lon.minutes >= OPEN && lon.date === ny.date && ny.minutes < OPEN) return { name: "London", key: `London ${lon.date}` };
  return null;
}

export const sessionAt = (t: number): SessionName | null => sessionSlot(t)?.name ?? null;
export const inSession = (t: number) => sessionSlot(t) !== null;

/** Human text for the date of t, e.g. "London 13:30–18:30 · New York 18:30–03:30 IST". */
export function sessionHours(t: number, tz: string, city: string): string {
  const hm = (m: number) => {
    const x = ((m % 1440) + 1440) % 1440;
    return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  };
  const off = (zone: string) => local(t, tz).minutes - local(t, zone).minutes; // display minus session city
  const lonOpen = OPEN + off(LON), nyOpen = OPEN + off(NY), nyClose = NY_CLOSE + off(NY);
  return `London ${hm(lonOpen)}–${hm(nyOpen)} · New York ${hm(nyOpen)}–${hm(nyClose)} ${city}`;
}

/** The New York session of the same day as a London session key ("London 2026-12-22" -> "New York 2026-12-22"). */
export const nyAfterLondon = (key?: string): string | null => (key?.startsWith("London ") ? `New York ${key.slice(7)}` : null);

/** Live text when the current session already had its trade (or London won and closed the day). */
export function sessionDoneMessage(now: number, londonWon = false): string | null {
  const s = sessionSlot(now);
  if (!s) return null;
  if (londonWon && s.name === "New York") return "London hit its target today, so there is no New York trade (a London win ends the day). Next chance: London tomorrow.";
  return `The ${s.name} trade is already taken (one trade per session). Next chance: ${s.name === "London" ? "the New York session" : "London tomorrow"}.`;
}
