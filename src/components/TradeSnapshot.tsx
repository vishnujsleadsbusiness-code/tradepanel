"use client";

// Chart snapshot of one trade: candles, the long/short position box (entry, SL, TP), the 15M zone or
// the swept level, and the entry / exit points. Small in the list; click it for a full-screen view.
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { fmtDateTime, fmtP, fmtTime } from "@/lib/format";
import type { MiniChart } from "@/lib/tradechart";
import { local } from "@/lib/tz";
import type { TradeRow } from "./TradesTable";

const COL = { up: "#22c55e", down: "#ef4444", grid: "#1e293b", text: "#94a3b8", bg: "#0b1220", zone: "#a78bfa", zone1: "#38bdf8", entry: "#e2e8f0" };
const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

type Props = { t: TradeRow; chart: MiniChart; d: number; tz: string; w: number; h: number; big?: boolean; title?: string; svgRef?: React.Ref<SVGSVGElement> };

export function TradeSvg({ t, chart, d, tz, w, h, big, title, svgRef }: Props) {
  const bars = chart.bars;
  const long = t.side === "long";
  if (!bars.length)
    return (
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} xmlns="http://www.w3.org/2000/svg">
        <text x={w / 2} y={h / 2} fill={COL.text} fontSize={big ? 16 : 9} textAnchor="middle" fontFamily={FONT}>
          no candles
        </text>
      </svg>
    );

  const padL = big ? 12 : 1, padR = big ? 96 : 1, padT = big ? (title ? 44 : 12) : 1, padB = big ? 28 : 1;
  const pw = w - padL - padR, ph = h - padT - padB;
  let lo = Infinity, hi = -Infinity;
  for (const b of bars) {
    lo = Math.min(lo, b[3]);
    hi = Math.max(hi, b[2]);
  }
  for (const p of [t.entry, t.stop, t.tp1]) {
    lo = Math.min(lo, p);
    hi = Math.max(hi, p);
  }
  const m = (hi - lo) * 0.06 || 1;
  lo -= m;
  hi += m;
  const n = bars.length;
  const cw = pw / n;
  const X = (i: number) => padL + (i + 0.5) * cw;
  const Y = (p: number) => padT + ((hi - p) / (hi - lo)) * ph;
  // x of a time: the candle that contains it (bars can have weekend gaps, so search, don't divide).
  const tX = (time: number) => {
    if (time < bars[0][0]) return padL;
    let a = 0, b = n - 1;
    while (a < b) {
      const mid = (a + b + 1) >> 1;
      if (bars[mid][0] <= time) a = mid;
      else b = mid - 1;
    }
    return X(a);
  };
  const right = padL + pw;

  // Candles as three paths (wicks, up bodies, down bodies): cheap even with hundreds of thumbnails.
  const bw = Math.max(1, cw * 0.68);
  let wicks = "", ups = "", downs = "";
  bars.forEach(([, o, hh, ll, c], i) => {
    const x = X(i);
    wicks += `M${x.toFixed(1)} ${Y(hh).toFixed(1)}V${Y(ll).toFixed(1)}`;
    const y0 = Y(Math.max(o, c)), y1 = Math.max(Y(Math.min(o, c)), y0 + 0.8);
    const r = `M${(x - bw / 2).toFixed(1)} ${y0.toFixed(1)}h${bw.toFixed(1)}V${y1.toFixed(1)}h${(-bw).toFixed(1)}Z`;
    if (c >= o) ups += r;
    else downs += r;
  });

  const filled = t.entryTime !== undefined;
  const x0 = tX(t.entryTime ?? t.created);
  const x1 = Math.max(tX(t.exitTime ?? bars[n - 1][0]) + cw / 2, x0 + cw);
  const boxOp = filled ? 1 : 0.45;
  const res = t.resultR;
  const exitCol = res === undefined ? COL.text : res > 0 ? COL.up : res < 0 ? COL.down : COL.text;
  const fs = big ? 12 : 8;

  // Price grid (big only).
  const ticks: number[] = [];
  if (big) {
    const raw = (hi - lo) / 6;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const stepP = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? raw;
    for (let p = Math.ceil(lo / stepP) * stepP; p <= hi; p += stepP) ticks.push(p);
  }
  // Time labels (big only): about 7, with the date where the day changes.
  const tLabels: { x: number; s: string }[] = [];
  if (big) {
    const every = Math.max(1, Math.round(n / 7));
    let lastDay = "";
    for (let i = 0; i < n; i += every) {
      const day = local(bars[i][0], tz).date;
      tLabels.push({ x: X(i), s: day !== lastDay && lastDay ? `${day.slice(8)}/${day.slice(5, 7)} ${fmtTime(bars[i][0], tz)}` : fmtTime(bars[i][0], tz) });
      lastDay = day;
    }
  }
  const tag = (p: number, col: string, txt: string) => (
    <g key={txt}>
      <rect x={right + 4} y={Y(p) - 9} width={padR - 6} height={18} rx={3} fill={col} />
      <text x={right + 8} y={Y(p) + 4} fill="#0b1220" fontSize={11} fontWeight={700} fontFamily={FONT}>
        {txt}
      </text>
    </g>
  );

  return (
    <svg ref={svgRef} width={big ? undefined : w} height={big ? undefined : h} viewBox={`0 0 ${w} ${h}`} xmlns="http://www.w3.org/2000/svg" className={big ? "h-auto max-h-full w-full" : undefined} style={{ background: COL.bg, display: "block" }}>
      <rect x={0} y={0} width={w} height={h} fill={COL.bg} />
      {ticks.map((p) => (
        <g key={p}>
          <line x1={padL} x2={right} y1={Y(p)} y2={Y(p)} stroke={COL.grid} strokeWidth={1} />
          <text x={right + 6} y={Y(p) + 4} fill={COL.text} fontSize={11} fontFamily={FONT}>
            {p.toFixed(d)}
          </text>
        </g>
      ))}
      {tLabels.map((l) => (
        <text key={l.x} x={l.x} y={h - 9} fill={COL.text} fontSize={11} textAnchor="middle" fontFamily={FONT}>
          {l.s}
        </text>
      ))}

      {/* 15M zone (SMC) */}
      {t.htfZone && (
        <rect x={tX(t.htfZone.t)} y={Y(t.htfZone.hi)} width={Math.max(right - tX(t.htfZone.t), 1)} height={Math.max(Y(t.htfZone.lo) - Y(t.htfZone.hi), 1)} fill={COL.zone} opacity={0.13} />
      )}
      {/* entry zone (1M FVG / OB / IFVG, or the 5M zone for ICT) */}
      {big && <rect x={tX(t.created)} y={Y(t.zoneHi)} width={Math.max(x1 - tX(t.created), 1)} height={Math.max(Y(t.zoneLo) - Y(t.zoneHi), 1)} fill="none" stroke={COL.zone1} strokeDasharray="4 3" opacity={0.8} />}
      {/* swept level (ICT) */}
      {t.sweep && <line x1={tX(t.sweep.t) - cw * 6} x2={tX(t.created)} y1={Y(t.sweep.price)} y2={Y(t.sweep.price)} stroke={COL.zone} strokeDasharray="4 3" strokeWidth={big ? 1.5 : 1} />}

      {/* CHoCH (ICT 5M / SMC 1M): the level a candle had to close beyond, up to the candle that did */}
      {t.mss && (
        <g>
          <line x1={Math.max(padL, tX(t.sweep?.t ?? t.htfZone?.tapT ?? t.created) - cw * 8)} x2={tX(t.mss.t)} y1={Y(t.mss.price)} y2={Y(t.mss.price)} stroke={COL.zone1} strokeDasharray="6 3" strokeWidth={big ? 1.5 : 1} />
          {big && (
            <text x={Math.max(padL, tX(t.sweep?.t ?? t.htfZone?.tapT ?? t.created) - cw * 8)} y={Y(t.mss.price) - 5} fill={COL.zone1} fontSize={11} fontFamily={FONT}>
              CHoCH {t.mss.price.toFixed(d)}
            </text>
          )}
        </g>
      )}
      {/* position box: reward (entry -> TP) and risk (entry -> SL) */}
      <g opacity={boxOp}>
        <rect x={x0} y={Math.min(Y(t.entry), Y(t.tp1))} width={x1 - x0} height={Math.abs(Y(t.tp1) - Y(t.entry))} fill={COL.up} opacity={0.18} />
        <rect x={x0} y={Math.min(Y(t.entry), Y(t.stop))} width={x1 - x0} height={Math.abs(Y(t.stop) - Y(t.entry))} fill={COL.down} opacity={0.2} />
        <line x1={x0} x2={x1} y1={Y(t.tp1)} y2={Y(t.tp1)} stroke={COL.up} strokeWidth={big ? 1.5 : 1} />
        <line x1={x0} x2={x1} y1={Y(t.stop)} y2={Y(t.stop)} stroke={COL.down} strokeWidth={big ? 1.5 : 1} />
        <line x1={x0} x2={x1} y1={Y(t.entry)} y2={Y(t.entry)} stroke={COL.entry} strokeWidth={big ? 1.5 : 1} strokeDasharray={filled ? undefined : "4 3"} />
      </g>

      <path d={wicks} stroke={COL.text} strokeWidth={big ? 1 : 0.6} opacity={0.85} />
      <path d={ups} fill={COL.up} />
      <path d={downs} fill={COL.down} />

      {/* setup time */}
      {big && <line x1={tX(t.created)} x2={tX(t.created)} y1={padT} y2={padT + ph} stroke={COL.zone1} strokeDasharray="2 4" opacity={0.6} />}
      {/* entry point */}
      {filled && (
        <path
          d={long ? `M${x0} ${Y(t.entry) + 2}l${-fs * 0.6} ${fs}h${fs * 1.2}Z` : `M${x0} ${Y(t.entry) - 2}l${-fs * 0.6} ${-fs}h${fs * 1.2}Z`}
          fill={long ? COL.up : COL.down}
          stroke="#0b1220"
          strokeWidth={big ? 1.5 : 0.8}
        />
      )}
      {/* exit point */}
      {t.exitTime && t.exitPrice !== undefined && <circle cx={tX(t.exitTime)} cy={Y(t.exitPrice)} r={big ? 6 : 2.6} fill={exitCol} stroke="#0b1220" strokeWidth={big ? 1.5 : 0.8} />}

      {big && (
        <>
          {tag(t.tp1, COL.up, `TP ${t.tp1.toFixed(d)}`)}
          {tag(t.entry, COL.entry, `${long ? "BUY" : "SELL"} ${t.entry.toFixed(d)}`)}
          {tag(t.stop, COL.down, `SL ${t.stop.toFixed(d)}`)}
          {title && (
            <text x={padL + 4} y={26} fill="#e2e8f0" fontSize={16} fontWeight={600} fontFamily={FONT}>
              {title}
            </text>
          )}
        </>
      )}
    </svg>
  );
}

const STATUS_TXT: Record<string, string> = { target: "target 1:3 ✓", stopped: "stop loss ✗", cancelled: "cancelled", expired: "expired", active: "active", pending: "pending", tp2: "TP2 ✓", breakeven: "TP1 then BE", tp1: "TP1 hit" };

export const snapshotTitle = (t: TradeRow, sym: string, tz: string) =>
  `${sym} · ${t.side === "long" ? "BUY" : "SELL"} · ${fmtDateTime(t.created, tz)} IST · ${t.status === "target" ? `target 1:${t.tp1R} ✓` : (STATUS_TXT[t.status] ?? t.status)}${t.resultR !== undefined ? ` · ${t.resultR > 0 ? "+" : ""}${t.resultR.toFixed(2)}R` : ""}`;

/** Full-screen view of one trade's snapshot, with previous / next and a PNG download. */
export function TradeViewer({ rows, index, onIndex, onClose, d, tz, sym }: { rows: TradeRow[]; index: number; onIndex: (i: number) => void; onClose: () => void; d: number; tz: string; sym: string }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const t = rows[index];
  const W = 1400, H = 720;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (e.key === "ArrowRight" && index < rows.length - 1) onIndex(index + 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, rows.length, onIndex, onClose]);

  const download = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = W * 2;
      c.height = H * 2;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = COL.bg;
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => {
        if (!b) return;
        const a = document.createElement("a");
        const l = local(t.created, tz);
        a.href = URL.createObjectURL(b);
        a.download = `${sym.replace(/[^A-Za-z0-9]/g, "")}_${l.date}_${String(Math.floor(l.minutes / 60)).padStart(2, "0")}${String(l.minutes % 60).padStart(2, "0")}_${t.side === "long" ? "BUY" : "SELL"}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }, "image/png");
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  };

  if (!t?.chart) return null;
  const btn = "rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-30";
  return createPortal(
    <div data-trade-viewer className="fixed inset-0 z-[100] flex flex-col bg-black/90 p-4" onPointerDown={(e) => e.stopPropagation()} onClick={onClose}>
      <div className="mb-3 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <span className="mr-auto text-sm text-slate-300">
          Trade {rows.length - index} of {rows.length} · {t.chart.step >= 3600 ? `${t.chart.step / 3600}h` : `${t.chart.step / 60}m`} candles · ← → to move, Esc to close
        </span>
        <button className={btn} disabled={index <= 0} onClick={() => onIndex(index - 1)}>
          ← Newer
        </button>
        <button className={btn} disabled={index >= rows.length - 1} onClick={() => onIndex(index + 1)}>
          Older →
        </button>
        <button className={btn} onClick={download}>
          ⬇ Save PNG
        </button>
        <button className={`${btn} px-2.5`} onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center" onClick={(e) => e.stopPropagation()}>
        <TradeSvg t={t} chart={t.chart} d={d} tz={tz} w={W} h={H} big title={snapshotTitle(t, sym, tz)} svgRef={svgRef} />
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-x-5 gap-y-1 text-xs text-slate-400" onClick={(e) => e.stopPropagation()}>
        <span>Entry <b className="text-slate-100">{fmtP(t.entry, d)}</b>{t.entryTime ? ` · ${fmtTime(t.entryTime, tz)}` : " · not filled"}</span>
        <span>SL <b className="text-red-400">{fmtP(t.stop, d)}</b></span>
        <span>TP <b className="text-emerald-400">{fmtP(t.tp1, d)}</b></span>
        {t.exitTime && <span>Exit {t.exitPrice !== undefined ? fmtP(t.exitPrice, d) : "—"} · {fmtTime(t.exitTime, tz)}</span>}
        {t.htfZone && <span className="text-violet-300">▮ 15M {t.htfZone.kind === "Order block" ? "OB" : "FVG"} {fmtP(t.htfZone.lo, d)}–{fmtP(t.htfZone.hi, d)}{t.confirm ? ` → ${t.confirm}` : ""}</span>}
        {t.sweep && <span className="text-violet-300">- - swept {t.sweep.label} {fmtP(t.sweep.price, d)}</span>}
        <span className="text-sky-300">- - CHoCH level · ┆ setup time · ▭ entry zone</span>
      </div>
    </div>,
    document.body,
  );
}
