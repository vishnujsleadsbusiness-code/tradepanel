// Trading sessions. Both strategies only take trades while London or New York is open.
// Hours are each city's own local time, so summer-time changes are handled automatically.
import { local } from "./tz";

export type Session = { name: string; tz: string; start: number; end: number }; // minutes of the local day

export const SESSIONS: Session[] = [
  { name: "London", tz: "Europe/London", start: 8 * 60, end: 17 * 60 },
  { name: "New York", tz: "America/New_York", start: 8 * 60, end: 17 * 60 },
];

/** The session open at unix time t (London first when they overlap), or null. Weekends are closed. */
export function sessionAt(t: number): string | null {
  for (const s of SESSIONS) {
    const l = local(t, s.tz);
    if (l.weekday === "Sat" || l.weekday === "Sun") continue;
    if (l.minutes >= s.start && l.minutes < s.end) return s.name;
  }
  return null;
}

export const inSession = (t: number) => sessionAt(t) !== null;

/** Human text, e.g. "London 13:30–22:30 · New York 18:30–03:30 IST" for the date of t. */
export function sessionHours(t: number, tz: string, city: string): string {
  const hm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const parts = SESSIONS.map((s) => {
    // Offset between the session city and the display zone at time t, in minutes.
    const off = local(t, tz).minutes - local(t, s.tz).minutes;
    const norm = (m: number) => ((m % 1440) + 1440) % 1440;
    return `${s.name} ${hm(norm(s.start + off))}–${hm(norm(s.end + off))}`;
  });
  return `${parts.join(" · ")} ${city}`;
}
