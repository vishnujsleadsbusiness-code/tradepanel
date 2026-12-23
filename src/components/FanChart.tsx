import { fmtTime } from "@/lib/format";
import type { TMResult } from "@/lib/timemachine";

/** The Time Machine's fan: 5–95 % and 25–75 % bands of the replayed price, the median, a few sample paths. */
export default function FanChart({ r, decimals, tz }: { r: TMResult; decimals: number; tz: string }) {
  const W = 820, H = 280, PL = 10, PR = 78, PT = 12, PB = 24;
  const e = r.plan.entry;
  const b = {
    p5: [e, ...r.bands.p5],
    p25: [e, ...r.bands.p25],
    p50: [e, ...r.bands.p50],
    p75: [e, ...r.bands.p75],
    p95: [e, ...r.bands.p95],
  };
  const times = [r.plan.entryTime, ...r.times];
  const n = times.length;
  const vals = [...b.p5, ...b.p95, r.plan.stop, r.plan.target];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.06 || e * 0.001;
  lo -= pad;
  hi += pad;
  const x = (k: number) => PL + (k / Math.max(1, n - 1)) * (W - PL - PR);
  const y = (v: number) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const line = (a: number[]) => a.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const area = (up: number[], dn: number[]) =>
    `${line(up)}${dn
      .map((v, k) => [k, v] as const)
      .reverse()
      .map(([k, v]) => `L${x(k).toFixed(1)},${y(v).toFixed(1)}`)
      .join("")}Z`;
  const levels = [
    { v: r.plan.target, c: "#22c55e", t: "target" },
    { v: r.plan.entry, c: "#e2e8f0", t: "entry" },
    { v: r.plan.stop, c: "#ef4444", t: "stop" },
  ];
  const ticks = [0, Math.floor((n - 1) / 2), n - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Time machine fan chart">
      <path d={area(b.p95, b.p5)} fill="#3b82f6" opacity={0.14} />
      <path d={area(b.p75, b.p25)} fill="#3b82f6" opacity={0.26} />
      {r.samples.slice(0, 25).map((s, i) => (
        <path key={i} d={line([e, ...s])} fill="none" stroke="#94a3b8" strokeWidth={0.6} opacity={0.18} />
      ))}
      <path d={line(b.p50)} fill="none" stroke="#60a5fa" strokeWidth={1.8} />
      {levels.map((l) => (
        <g key={l.t}>
          <line x1={PL} x2={W - PR} y1={y(l.v)} y2={y(l.v)} stroke={l.c} strokeWidth={1} strokeDasharray={l.t === "entry" ? "0" : "5 4"} />
          <text x={W - PR + 6} y={y(l.v) + 4} fill={l.c} fontSize={11}>
            {l.t} {l.v.toFixed(decimals)}
          </text>
        </g>
      ))}
      {ticks.map((k) => (
        <text key={k} x={x(k)} y={H - 6} fill="#64748b" fontSize={11} textAnchor={k === 0 ? "start" : k === n - 1 ? "end" : "middle"}>
          {fmtTime(times[k], tz)}
        </text>
      ))}
    </svg>
  );
}
