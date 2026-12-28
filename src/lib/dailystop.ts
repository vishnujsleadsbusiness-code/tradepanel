// Daily stop: after N losing trades on one calendar day (wins in between do not reset the count),
// cancel unfilled orders and take no new trades until the next day. A new day starts at zero.
import { local } from "./tz";

export const DAILY_STOP_TZ = "Asia/Kolkata"; // the user's trading day is the IST calendar day

export class DailyStop {
  private day = "";
  private run = 0;
  readonly locked = new Set<string>();

  constructor(
    readonly max: number,
    readonly tz: string = DAILY_STOP_TZ,
  ) {}

  dayOf(t: number) {
    return local(t, this.tz).date;
  }

  /** True when new trades are blocked at time t. */
  isLocked(t: number) {
    return this.max > 0 && this.locked.size > 0 && this.locked.has(this.dayOf(t));
  }

  /** Record a closed trade's result (in R) at time t. Returns true when this result stops the day. */
  record(t: number, r: number): boolean {
    if (this.max <= 0) return false;
    const d = this.dayOf(t);
    if (d !== this.day) {
      this.day = d;
      this.run = 0;
    }
    if (r < 0) {
      this.run++;
      if (this.run >= this.max && !this.locked.has(d)) {
        this.locked.add(d);
        return true;
      }
    }
    return false;
  }

  /** Losses so far on the day of time t. */
  runOn(t: number) {
    return this.dayOf(t) === this.day ? this.run : 0;
  }
}

/** Default daily stop: no new trades after 2 losing trades in one IST day (user, 2026-12-28; was 3). */
export const DEFAULT_LOSS_STOP = 2;

/** Query parameter -> losses per day (0 = off). Default 2. */
export function parseLossStop(v: string | null): number {
  if (v === null || v === "") return DEFAULT_LOSS_STOP;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : DEFAULT_LOSS_STOP;
}
