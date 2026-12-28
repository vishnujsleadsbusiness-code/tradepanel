"use client";

// Shared pieces for lists of SMC trades: summary stats and the entries table.
import { useState } from "react";
import { fmtDateTime, fmtMoney, fmtNum, fmtP, fmtTime } from "@/lib/format";
import type { MiniChart } from "@/lib/tradechart";
import { TradeSvg, TradeViewer } from "./TradeSnapshot";
import type { SmcTrade } from "@/lib/smcsetup";
import type { Instrument } from "@/lib/types";
import { local } from "@/lib/tz";

export type TradeRow = SmcTrade & { units: number; lots: number | null; maxLoss: number; chart?: MiniChart };

export const ROW_STATUS: Record<SmcTrade["status"], { text: string; cls: string }> = {
  pending: { text: "pending", cls: "text-amber-300" },
  active: { text: "active", cls: "text-sky-300" },
  tp1: { text: "TP1 hit · running", cls: "text-emerald-300" },
  tp2: { text: "TP2 hit ✓", cls: "text-emerald-400" },
  breakeven: { text: "TP1 ✓ then BE", cls: "text-emerald-300" },
  stopped: { text: "stop loss ✗", cls: "text-red-400" },
  cancelled: { text: "cancelled", cls: "text-slate-500" },
  expired: { text: "expired", cls: "text-slate-500" },
  target: { text: "target 1:3 ✓", cls: "text-emerald-400" },
};

export const fmtDay = (ymd: string) => {
  const [y, m, dd] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
};

const tone = (x: number) => (x > 0 ? "up" : x < 0 ? "down" : undefined);

export function Stat({ k, v, tone: t }: { k: string; v: string; tone?: "up" | "down" }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
      <div className="text-[10px] tracking-wide text-slate-500 uppercase">{k}</div>
      <div className={`font-mono text-base tabular-nums ${t === "up" ? "text-emerald-400" : t === "down" ? "text-red-400" : "text-slate-100"}`}>{v}</div>
    </div>
  );
}

export function tradeStats(rows: TradeRow[]) {
  const filled = rows.filter((t) => t.entryTime !== undefined);
  const closed = rows.filter((t) => t.resultR !== undefined).sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  const wins = closed.filter((t) => (t.resultR ?? 0) > 0);
  const losses = closed.filter((t) => (t.resultR ?? 0) < 0);
  const netR = closed.reduce((a, t) => a + (t.resultR ?? 0), 0);
  const netUsd = closed.reduce((a, t) => a + (t.resultR ?? 0) * t.maxLoss, 0);
  const grossWin = wins.reduce((a, t) => a + (t.resultR ?? 0), 0);
  const grossLoss = -losses.reduce((a, t) => a + (t.resultR ?? 0), 0);
  // Max drawdown and longest losing run, in trade order (by exit time).
  let eq = 0, peak = 0, dd = 0, run = 0, worstRun = 0;
  for (const t of closed) {
    eq += t.resultR ?? 0;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
    run = (t.resultR ?? 0) < 0 ? run + 1 : 0;
    worstRun = Math.max(worstRun, run);
  }
  return {
    setups: rows.length,
    filled: filled.length,
    closed: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : null,
    netR,
    netUsd,
    avgR: closed.length ? netR / closed.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : null,
    maxDD: dd,
    worstRun,
    open: rows.filter((t) => t.status === "active" || t.status === "tp1").length,
  };
}

export function TradeSummary({ rows, extended = false }: { rows: TradeRow[]; extended?: boolean }) {
  const s = tradeStats(rows);
  const has = s.closed > 0;
  return (
    <div className={`grid grid-cols-2 gap-2 sm:grid-cols-4 ${extended ? "xl:grid-cols-6" : "xl:grid-cols-7"}`}>
      <Stat k="Setups" v={String(s.setups)} />
      <Stat k="Filled" v={String(s.filled)} />
      <Stat k="Wins" v={String(s.wins)} tone="up" />
      <Stat k="Losses" v={String(s.losses)} tone="down" />
      <Stat k="Win rate" v={s.winRate != null ? `${Math.round(s.winRate * 100)}%` : "—"} />
      <Stat k="Net R" v={has ? `${s.netR > 0 ? "+" : ""}${s.netR.toFixed(2)}R` : "—"} tone={tone(s.netR)} />
      <Stat k="Net $ (at size)" v={has ? fmtMoney(s.netUsd) : "—"} tone={tone(s.netUsd)} />
      {extended && (
        <>
          <Stat k="Avg per trade" v={s.avgR != null ? `${s.avgR > 0 ? "+" : ""}${s.avgR.toFixed(2)}R` : "—"} tone={s.avgR != null ? tone(s.avgR) : undefined} />
          <Stat k="Profit factor" v={s.profitFactor == null ? "—" : s.profitFactor === Infinity ? "∞" : s.profitFactor.toFixed(2)} />
          <Stat k="Max drawdown" v={has ? `−${s.maxDD.toFixed(2)}R` : "—"} tone={has && s.maxDD > 0 ? "down" : undefined} />
          <Stat k="Worst losing run" v={has ? `${s.worstRun} in a row` : "—"} />
          <Stat k="Still open" v={String(s.open)} />
        </>
      )}
    </div>
  );
}

/** The entries table. With `day`, rows on that day show only the time; otherwise date and time. */
export function TradesTable({ rows, d, tz, inst, day, maxH = "max-h-[520px]", sym }: { rows: TradeRow[]; d: number; tz: string; inst?: Instrument; day?: string; maxH?: string; sym?: string }) {
  const [view, setView] = useState<number | null>(null);
  const charts = rows.some((t) => t.chart);
  const unit = inst?.kind === "fx" ? "lots" : inst?.kind === "stock" ? "sh" : "oz";
  const when = (t?: number) => (!t ? "—" : day && local(t, tz).date === day ? fmtTime(t, tz) : fmtDateTime(t, tz));
  return (
    <div className={`${maxH} overflow-auto rounded-lg border border-slate-800`}>
      {view !== null && rows[view] && <TradeViewer rows={rows} index={view} onIndex={setView} onClose={() => setView(null)} d={d} tz={tz} sym={sym ?? inst?.label ?? ""} />}
      <table className="w-full min-w-[1150px] text-left text-xs whitespace-nowrap">
        <thead className="sticky top-0 z-10 bg-slate-900 text-[11px] tracking-wide text-slate-400 uppercase">
          <tr className="[&>th]:px-2.5 [&>th]:py-2">
            <th>#</th>
            {charts && <th>Chart</th>}
            <th>Setup time</th>
            <th>Position</th>
            <th>Zone</th>
            <th className="text-right">Entry</th>
            <th className="text-right">SL</th>
            <th className="text-right">TP1</th>
            <th className="text-right">TP2</th>
            <th className="text-right">R:R</th>
            <th>Filled</th>
            <th>Status</th>
            <th>Exit</th>
            <th className="text-right">Result</th>
            <th className="text-right">P/L $</th>
            <th className="text-right">Size</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
          {rows.map((t, i) => {
            const st = ROW_STATUS[t.status];
            const r = t.resultR;
            const rc = (r ?? 0) > 0 ? "text-emerald-400" : (r ?? 0) < 0 ? "text-red-400" : "text-slate-500";
            return (
              <tr key={t.id} className="hover:bg-slate-800/40 [&>td]:px-2.5 [&>td]:py-1.5">
                <td className="text-slate-500">{rows.length - i}</td>
                {charts && (
                  <td className="!py-1">
                    {t.chart && (
                      <button onClick={() => setView(i)} title="Open full screen" className="block overflow-hidden rounded border border-slate-700 hover:border-sky-400 hover:ring-1 hover:ring-sky-400">
                        <TradeSvg t={t} chart={t.chart} d={d} tz={tz} w={128} h={52} />
                      </button>
                    )}
                  </td>
                )}
                <td className="text-slate-300">
                  {when(t.created)}
                  {t.session && <span className={`ml-1.5 rounded px-1 py-px font-sans text-[9px] font-semibold ${t.session.startsWith("London") ? "bg-sky-500/15 text-sky-300" : t.session.startsWith("Asia") ? "bg-violet-500/15 text-violet-300" : "bg-amber-500/15 text-amber-300"}`}>{t.session.startsWith("London") ? "LDN" : t.session.startsWith("Asia") ? "ASIA" : "NY"}</span>}
                </td>
                <td>
                  <span className={`rounded px-1.5 py-0.5 font-sans text-[11px] font-semibold ${t.side === "long" ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"}`}>
                    {t.side === "long" ? "BUY" : "SELL"}
                  </span>
                </td>
                <td className="font-sans text-slate-400">
                  {t.htfZone && <span className="mr-1.5 text-[10px] text-violet-300">15M {t.htfZone.kind === "Order block" ? "OB" : "FVG"} → {t.confirm ?? "1M"}</span>}
                  {t.zoneKind === "Order block" ? "OB" : t.zoneKind === "Inverse FVG" ? "IFVG" : "FVG"} {fmtP(t.zoneLo, d)}–{fmtP(t.zoneHi, d)}
                  {t.sweep && <span className="ml-1.5 text-[10px] text-violet-300">swept {t.sweep.label.replace("5M swing ", "5M ")}</span>}
                </td>
                <td className="text-right text-slate-100">{fmtP(t.entry, d)}</td>
                <td className="text-right text-red-400">{fmtP(t.stop, d)}</td>
                <td className="text-right text-emerald-400">{fmtP(t.tp1, d)}</td>
                <td className="text-right text-emerald-400">
                  {t.tp2 === t.tp1 ? <span className="text-slate-600">—</span> : <>{fmtP(t.tp2, d)} <span className="font-sans text-[10px] text-slate-500">{t.tp2Label}</span></>}
                </td>
                <td className="text-right text-slate-300">{t.tp2 === t.tp1 ? `1:${t.tp1R}` : `1:${t.tp1R} / 1:${t.tp2R.toFixed(1)}`}</td>
                <td className="text-slate-400">{t.entryTime ? when(t.entryTime) : "—"}</td>
                <td className={`font-sans ${st.cls}`} title={t.note}>
                  {t.note?.startsWith("daily stop") ? <span className="text-red-300">daily stop ⛔</span> : t.status === "target" ? `target 1:${t.tp1R} ✓` : st.text}
                </td>
                <td className="text-slate-400">{t.exitTime && t.exitPrice !== undefined ? `${fmtP(t.exitPrice, d)} · ${when(t.exitTime)}` : "—"}</td>
                <td className={`text-right ${rc}`}>{r !== undefined ? `${r > 0 ? "+" : ""}${r.toFixed(2)}R` : "—"}</td>
                <td className={`text-right ${rc}`}>{r !== undefined ? fmtMoney(r * t.maxLoss) : "—"}</td>
                <td className="text-right text-slate-400">
                  {inst?.kind === "fx" ? (t.lots ?? 0).toFixed(2) : fmtNum(t.units)} {unit}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** CSV of the rows (times in tz), for a spreadsheet. */
export function tradesCsv(rows: TradeRow[], tz: string): string {
  const head = ["setup_time", "position", "zone", "zone_low", "zone_high", "entry", "sl", "tp1", "tp2", "tp2_target", "rr_tp1", "rr_tp2", "filled_time", "status", "exit_price", "exit_time", "result_r", "pl_usd", "units", "lots"];
  const ts = (t?: number) => (t ? `${local(t, tz).date} ${fmtTime(t, tz)}` : "");
  const lines = rows.map((t) =>
    [
      ts(t.created),
      t.side === "long" ? "BUY" : "SELL",
      t.zoneKind,
      t.zoneLo,
      t.zoneHi,
      t.entry,
      t.stop,
      t.tp1,
      t.tp2,
      t.tp2Label,
      t.tp1R,
      t.tp2R,
      ts(t.entryTime),
      t.status,
      t.exitPrice ?? "",
      ts(t.exitTime),
      t.resultR ?? "",
      t.resultR !== undefined ? (t.resultR * t.maxLoss).toFixed(2) : "",
      t.units,
      t.lots ?? "",
    ]
      .map((v) => (typeof v === "string" && /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v)))
      .join(","),
  );
  return [head.join(","), ...lines].join("\n");
}
