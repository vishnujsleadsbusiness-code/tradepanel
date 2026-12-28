// Trading sessions, fixed in India time (IST, user's choice). Both strategies trade only inside a
// session, at most one trade per session, so at most three a day. Monday to Friday (IST date).
//
//  Asia      06:30 – 09:30 IST
//  London    13:30 – 16:30 IST
//  New York  18:30 – 21:30 IST   (one New York session, no AM/PM split)
//
// Outside these windows nothing new happens: no sweep, no CHoCH, no fill.
import { local } from "./tz";

const IST = "Asia/Kolkata";

export type SessionName = "Asia" | "London" | "New York";
/** The session at a time; `key` names that one session (name + its IST date), e.g. "London 2026-12-22". */
export type SessionSlot = { name: SessionName; key: string };

/** The three sessions in IST minutes from midnight: [name, open, close). */
export const SESSIONS_IST: [SessionName, number, number][] = [
  ["Asia", 6 * 60 + 30, 9 * 60 + 30],
  ["London", 13 * 60 + 30, 16 * 60 + 30],
  ["New York", 18 * 60 + 30, 21 * 60 + 30],
];

const weekday = (w: string) => w !== "Sat" && w !== "Sun";

export function sessionSlot(t: number): SessionSlot | null {
  const ist = local(t, IST);
  if (!weekday(ist.weekday)) return null;
  for (const [name, open, close] of SESSIONS_IST) if (ist.minutes >= open && ist.minutes < close) return { name, key: `${name} ${ist.date}` };
  return null;
}

export const sessionAt = (t: number): SessionName | null => sessionSlot(t)?.name ?? null;
export const inSession = (t: number) => sessionSlot(t) !== null;

/** Human text for the date of t, e.g. "Asia 06:30–09:30 · London 13:30–16:30 · New York 18:30–21:30 IST". */
export function sessionHours(t: number, tz: string, city: string): string {
  const hm = (m: number) => {
    const x = ((m % 1440) + 1440) % 1440;
    return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  };
  const off = local(t, tz).minutes - local(t, IST).minutes; // display zone minus IST
  return `${SESSIONS_IST.map(([name, open, close]) => `${name} ${hm(open + off)}–${hm(close + off)}`).join(" · ")} ${city}`;
}

/** Live text when the current session already had its trade. */
export function sessionDoneMessage(now: number): string | null {
  const s = sessionSlot(now);
  if (!s) return null;
  return `The ${s.name} trade is already taken (one trade per session). Next chance: ${s.name === "Asia" ? "the London session" : s.name === "London" ? "the New York session" : "Asia tomorrow"}.`;
}
