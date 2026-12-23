// The Time Machine, ported from trader-timemachine/timemachine.py and generalised to any session
// and both directions: replay the rest of the session N times from the instrument's own 5-minute
// bars at the same time of day, plus re-run the same rule on every past session.
import { buildPlan, sessionBounds, STEP } from "./strategy";
import { local } from "./tz";
import type { Bar, Instrument, Params, Plan } from "./types";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type HistoryRow = { date: string; side: string; entry: number; outcome: "target" | "stop" | "neither"; r: number };

export type TMResult = {
  plan: Plan;
  replays: number;
  seed: number;
  sessions: number;
  firstDate: string;
  lastDate: string;
  steps: number;
  times: number[]; // close time of each simulated bar
  targetFirst: number;
  stopFirst: number;
  neither: number;
  green: number;
  avgR: number;
  final: { p5: number; p25: number; median: number; p75: number; p95: number };
  bands: { p5: number[]; p25: number[]; p50: number[]; p75: number[]; p95: number[] };
  samples: number[][];
  history: { sessions: number; fired: number; target: number; stop: number; neither: number; avgR: number | null; rows: HistoryRow[] };
  verdict: string;
  notes: string[];
};

type SessionData = { date: string; open: number; bars: Map<number, Bar>; prevClose: Map<number, number>; idx: Map<number, number> };

function pastSessions(all: Bar[], beforeDate: string, p: Params): SessionData[] {
  const tz = p.session.tz;
  const dates = new Set<string>();
  for (const b of all) {
    const d = local(b.t, tz).date;
    if (d < beforeDate) dates.add(d);
  }
  const out: SessionData[] = [];
  const posByT = new Map<number, number>();
  all.forEach((b, i) => posByT.set(b.t, i));
  for (const date of [...dates].sort()) {
    const { open, close, slots } = sessionBounds(date, p.session);
    const bars = new Map<number, Bar>();
    const prevClose = new Map<number, number>();
    const idx = new Map<number, number>();
    for (const b of all) {
      if (b.t < open || b.t >= close) continue;
      const slot = Math.round((b.t - open) / STEP);
      const i = posByT.get(b.t)!;
      bars.set(slot, b);
      idx.set(slot, i);
      if (i > 0) prevClose.set(slot, all[i - 1].c);
    }
    // A full session: the opening range complete and at least 90 % of the slots present.
    const orNeeded = Math.round(p.orMinutes / 5);
    let orOk = true;
    for (let k = 0; k < orNeeded; k++) if (!bars.has(k)) orOk = false;
    if (orOk && bars.size >= slots * 0.9) out.push({ date, open, bars, prevClose, idx });
  }
  return out;
}

function pct(sorted: Float64Array | number[], q: number): number {
  if (!sorted.length) return NaN;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

export function runTimeMachine(all: Bar[], date: string, plan: Plan, p: Params, inst: Instrument, replays = 10000, seed = 19, window = 2): TMResult {
  const { open, slots } = sessionBounds(date, p.session);
  const sessions = pastSessions(all, date, p);
  if (sessions.length < 20) throw new Error(`Only ${sessions.length} full past sessions in the last 60 days (need 20). Try another session or symbol.`);
  const first = plan.entrySlot + 1;
  const steps = slots - first;
  if (steps < 1) throw new Error("No bars left in the session after the entry.");

  // Pool of [o,h,l,c] ratios to the previous close, by slot.
  const bySlot: number[][] = Array.from({ length: slots }, () => []);
  for (const s of sessions) {
    for (const [slot, b] of s.bars) {
      const pc = s.prevClose.get(slot);
      if (!pc) continue;
      bySlot[slot].push(b.o / pc, b.h / pc, b.l / pc, b.c / pc);
    }
  }
  const pools: Float64Array[] = [];
  for (let k = 0; k < slots; k++) {
    const merged: number[] = [];
    for (let j = Math.max(0, k - window); j <= Math.min(slots - 1, k + window); j++) merged.push(...bySlot[j]);
    pools.push(Float64Array.from(merged));
  }

  const rnd = mulberry32(seed);
  const dir = plan.side === "long" ? 1 : -1;
  const paths = new Float64Array(replays * steps);
  const finals = new Float64Array(replays);
  let tFirst = 0, sFirst = 0, nth = 0, green = 0, sumR = 0;
  for (let r = 0; r < replays; r++) {
    let px = plan.entry;
    let outcome = 0; // 1 target, -1 stop
    for (let k = 0; k < steps; k++) {
      const pool = pools[first + k];
      const n = pool.length / 4;
      const j = Math.floor(rnd() * n) * 4;
      const h = px * pool[j + 1], l = px * pool[j + 2], c = px * pool[j + 3];
      if (outcome === 0) {
        const hitStop = dir > 0 ? l <= plan.stop : h >= plan.stop;
        const hitTarget = dir > 0 ? h >= plan.target : l <= plan.target;
        if (hitStop) outcome = -1;
        else if (hitTarget) outcome = 1;
      }
      px = c;
      paths[r * steps + k] = c;
    }
    finals[r] = px;
    let R: number;
    if (outcome === 1) { tFirst++; R = plan.targetR; green++; }
    else if (outcome === -1) { sFirst++; R = -1; }
    else { nth++; R = ((px - plan.entry) * dir) / plan.risk; if (R > 0) green++; }
    sumR += R;
  }

  const bands = { p5: [] as number[], p25: [] as number[], p50: [] as number[], p75: [] as number[], p95: [] as number[] };
  const col = new Float64Array(replays);
  for (let k = 0; k < steps; k++) {
    for (let r = 0; r < replays; r++) col[r] = paths[r * steps + k];
    col.sort();
    bands.p5.push(pct(col, 0.05)); bands.p25.push(pct(col, 0.25)); bands.p50.push(pct(col, 0.5));
    bands.p75.push(pct(col, 0.75)); bands.p95.push(pct(col, 0.95));
  }
  const fs = Float64Array.from(finals).sort();
  const samples: number[][] = [];
  for (let r = 0; r < Math.min(40, replays); r++) samples.push(Array.from(paths.subarray(r * steps, r * steps + steps)));

  // History: the same rule on every past session.
  const orNeeded = Math.round(p.orMinutes / 5);
  const rows: HistoryRow[] = [];
  for (const s of sessions) {
    const orBars = [...Array(orNeeded).keys()].map((k) => s.bars.get(k)!);
    const hi = Math.max(...orBars.map((b) => b.h)), lo = Math.min(...orBars.map((b) => b.l));
    const { cutoff, close } = sessionBounds(s.date, p.session);
    let fired: Plan | null = null;
    let firedSlot = -1;
    for (let k = orNeeded; k < slots; k++) {
      const b = s.bars.get(k);
      if (!b) continue;
      if (b.t + STEP > cutoff) break;
      const brk = plan.side === "long" ? b.c > hi : b.c < lo;
      if (brk) {
        const i = s.idx.get(k)!;
        fired = buildPlan(plan.side, b.c, b.t + STEP, k, hi, lo, all.slice(0, i + 1), p, inst);
        firedSlot = k;
        break;
      }
    }
    if (!fired) continue;
    let outcome: HistoryRow["outcome"] = "neither";
    let lastC = fired.entry;
    for (let k = firedSlot + 1; k < slots; k++) {
      const b = s.bars.get(k);
      if (!b || b.t >= close) continue;
      const hitStop = dir > 0 ? b.l <= fired.stop : b.h >= fired.stop;
      const hitTarget = dir > 0 ? b.h >= fired.target : b.l <= fired.target;
      if (hitStop) { outcome = "stop"; break; }
      if (hitTarget) { outcome = "target"; break; }
      lastC = b.c;
    }
    const r = outcome === "target" ? fired.targetR : outcome === "stop" ? -1 : ((lastC - fired.entry) * dir) / fired.risk;
    rows.push({ date: s.date, side: plan.side, entry: fired.entry, outcome, r });
  }
  const hT = rows.filter((x) => x.outcome === "target").length;
  const hS = rows.filter((x) => x.outcome === "stop").length;

  // The verdict, as in the Python skill.
  const tp = (tFirst / replays) * 100, sp = (sFirst / replays) * 100, np = (nth / replays) * 100;
  const avgR = sumR / replays;
  const notes: string[] = [];
  let verdict: string;
  const decided = tFirst + sFirst;
  if (!decided) verdict = "Too few replays reached the stop or the target to judge.";
  else {
    const share = tFirst / decided;
    const be = 1 / (1 + plan.targetR);
    const diff = (share - be) * 100;
    const ad = Math.abs(diff);
    const toward = diff > 0 ? "the target" : "the stop";
    const label = ad < 5 ? (Math.abs(plan.targetR - 1) < 1e-9 ? "Close to a coin flip" : "Close to break-even") : ad < 15 ? `Leans toward ${toward}` : `Strongly toward ${toward}`;
    verdict = `${label}: target first ${tp.toFixed(1)} % vs stop first ${sp.toFixed(1)} % (break-even needs ${(be * 100).toFixed(0)} % of the replays that hit a side; got ${(share * 100).toFixed(1)} %).`;
    if (np > 40) notes.push(`${np.toFixed(1)} % of the replays hit neither by the session end; the price then decides those.`);
    if (ad >= 5 && Math.sign(avgR) !== Math.sign(diff) && avgR !== 0) notes.push(`The average R (${avgR >= 0 ? "+" : ""}${avgR.toFixed(3)}) points the other way, because of the replays that hit neither.`);
  }

  const times = Array.from({ length: steps }, (_, k) => open + (first + k) * STEP + STEP);
  return {
    plan,
    replays,
    seed,
    sessions: sessions.length,
    firstDate: sessions[0].date,
    lastDate: sessions[sessions.length - 1].date,
    steps,
    times,
    targetFirst: tp,
    stopFirst: sp,
    neither: np,
    green: (green / replays) * 100,
    avgR,
    final: { p5: pct(fs, 0.05), p25: pct(fs, 0.25), median: pct(fs, 0.5), p75: pct(fs, 0.75), p95: pct(fs, 0.95) },
    bands,
    samples,
    history: {
      sessions: sessions.length,
      fired: rows.length,
      target: hT,
      stop: hS,
      neither: rows.length - hT - hS,
      avgR: rows.length ? rows.reduce((a, b) => a + b.r, 0) / rows.length : null,
      rows: rows.slice(-15).reverse(),
    },
    verdict,
    notes,
  };
}
