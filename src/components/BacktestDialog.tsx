"use client";

// Backtest popup: choose symbol, strategy, timeframe and a From–To date range, press Start,
// get every entry in that range with its result.
import { useEffect, useState } from "react";
import type { Instrument } from "@/lib/types";
import { fmtDay, TradeSummary, TradesTable, tradesCsv, type TradeRow } from "./TradesTable";

type Result = { symbol: string; instrument: Instrument; tf: string; from: string; to: string; coverage: { from: string; to: string }; source: string; note: string | null; trades: TradeRow[]; lossStop?: number; rr?: number; lockedDays?: string[] };

const ALL_STRATEGIES = [
  { id: "smc", label: "SMC 4H → 15M → 1M (OB/FVG · CHoCH/IFVG)", tf: "4H · 15M · 1M", days: 29 },
  { id: "ict5m", label: "ICT 5M liquidity (sweep · CHoCH · FVG/OB)", tf: "5 min", days: 59 },
];
// Only ICT is offered (user choice, 2026-12-28); SMC stays in the code but is hidden.
const STRATEGIES = ALL_STRATEGIES.filter((s) => s.id === "ict5m");
// How far back the free candles go: SMC enters on 1-minute candles (Yahoo keeps ~30 days), ICT on 5-minute (60 days).
//hirejr
const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const field = "flex flex-col gap-1 text-[11px] font-medium tracking-wide text-slate-400 uppercase";
const input = "rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm font-normal tracking-normal text-slate-100 normal-case outline-none focus:border-sky-500 [color-scheme:dark]";
const f = 0;
export default function BacktestDialog({
  symbols,
  defaultSymbol,
  defaultStrategy = "ict5m",
  account,
  risk: risk0,
  lossStop: lossStop0 = 2,
  tz,
  today,
  onClose,
}: {
  symbols: { symbol: string; label: string }[];
  defaultSymbol: string;
  defaultStrategy?: string;
  account: number;
  risk: number;
  lossStop?: number;
  tz: string;
  today: string;
  onClose: () => void;
}) {
  const [symbol, setSymbol] = useState(defaultSymbol);
  const [strategy, setStrategyRaw] = useState(defaultStrategy);
  const ict = strategy === "ict5m";
  const strat = STRATEGIES.find((s) => s.id === strategy) ?? STRATEGIES[0];
  const [from, setFrom] = useState(() => addDays(today, -(STRATEGIES.find((s) => s.id === defaultStrategy) ?? STRATEGIES[0]).days));
  const [to, setTo] = useState(today);
  const [risk, setRisk] = useState(risk0);
  const [lossStop, setLossStop] = useState(lossStop0);
  const [rr, setRr] = useState(3);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [ranStrategy, setRanStrategy] = useState(defaultStrategy);
  const [filledOnly, setFilledOnly] = useState(true);
  const [side, setSide] = useState<"all" | "long" | "short">("all");
  const [notice, setNotice] = useState<string | null>(null);

  // Downloaded 1-minute history (scripts/fetch_dukascopy.py) lets a backtest go back further than Yahoo.
  const [history, setHistory] = useState<Record<string, { from: string; to: string; days: number } | null>>({});
  useEffect(() => {
    fetch("/api/history", { cache: "no-store" })
      .then((r) => r.json())
      .then(setHistory)
      .catch(() => {});
  }, []);
  const hist = history[symbol === "GC=F" ? "XAUUSD" : symbol.replace("=X", "")] ?? null;
  const limitFor = (s: (typeof STRATEGIES)[number]) => {
    const yahoo = addDays(today, -s.days);
    // Each run reads 30 days before From (structure warm-up), so the store must start 30 days earlier.
    const fromStore = hist ? addDays(hist.from, 30) : null;
    return fromStore && fromStore < yahoo ? fromStore : yahoo;
  };
  const minDate = limitFor(strat);
  const limitText = (s: (typeof STRATEGIES)[number]) =>
    hist
      ? `Backtests can start from ${fmtDay(addDays(hist.from, 30))}: the downloaded 1-minute history starts on ${fmtDay(hist.from)} and each run needs 30 days before From`
      : s.id === "smc"
        ? "SMC enters on 1-minute candles, which only go back about 30 days (run scripts/fetch_dukascopy.py for more)"
        : "ICT 5M runs on 5-minute candles, which only go back 60 days (run scripts/fetch_dukascopy.py for more)";
  const setStrategy = (v: string) => {
    const s = STRATEGIES.find((x) => x.id === v) ?? STRATEGIES[0];
    setStrategyRaw(v);
    setNotice(null);
    const lim = limitFor(s);
    if (from < lim) {
      setFrom(lim);
      setNotice(`${limitText(s)}, so From moved to ${fmtDay(lim)}.`);
    }
  };
  const pickFrom = (v: string) => {
    if (v && v < minDate) {
      setFrom(minDate);
      setNotice(`${limitText(strat)} (to ${fmtDay(minDate)}).`);
    } else {
      setFrom(v);
      setNotice(null);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[data-trade-viewer]")) {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const preset = (days: number) => {
    setTo(today);
    pickFrom(addDays(today, -days));
  };

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const q = new URLSearchParams({ symbol, strategy, from, to, tz, rr: String(rr), account: String(account), risk: String(risk), lossstop: String(lossStop) });
      const r = await fetch(`/api/backtest?${q}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) {
        setErr(j.error || `HTTP ${r.status}`);
        setRes(null);
      } else {
        setRes(j);
        setRanStrategy(strategy);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const rows = (res?.trades ?? [])
    .filter((t) => !filledOnly || t.entryTime !== undefined)
    .filter((t) => side === "all" || t.side === side)
    .sort((a, b) => b.created - a.created);
  const d = res?.instrument.decimals ?? 2;

  const download = () => {
    if (!res) return;
    const blob = new Blob([tradesCsv(rows, tz)], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `backtest-${res.symbol}-${res.tf}-${res.from}_${res.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/60 p-3" onPointerDown={onClose}>
      <div
        role="dialog"
        aria-label="Backtest"
        className="flex h-[94vh] w-full max-w-[1500px] flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 text-slate-200 shadow-2xl"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div>
            <div className="text-base font-semibold">Backtest</div>
            <div className="text-[11px] text-slate-500">Replays the strategy candle by candle and lists every entry between the two dates (IST).</div>
          </div>
          <button onClick={onClose} title="Close (Esc)" className="grid h-8 w-8 place-items-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100">
            ✕
          </button>
        </div>

        {/* form */}
        <div className="border-b border-slate-800 px-5 py-4">
          <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-4 xl:grid-cols-8">
            <label className={field}>
              Symbol
              <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className={input}>
                {symbols.map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={`${field} xl:col-span-2`}>
              Strategy
              <select value={strategy} onChange={(e) => setStrategy(e.target.value)} className={input}>
                {STRATEGIES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={field}>
              Timeframe
              <input value={strat.tf} disabled title="Each strategy has fixed timeframes" className={`${input} opacity-70`} />
            </label>
            <label className={field}>
              From
              <input type="date" value={from} min={minDate} max={to} onChange={(e) => pickFrom(e.target.value)} className={input} />
            </label>
            <label className={field}>
              To
              <input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className={input} />
            </label>
            <label className={field}>
              Target (R:R)
              <select value={rr} onChange={(e) => setRr(Number(e.target.value))} className={input} title="One target at this reward-to-risk; the stop stays the same">
                {[1, 2, 3, 4, 5].map((r) => (
                  <option key={r} value={r}>
                    1:{r}{r === 3 ? " (live)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              onClick={start}
              disabled={busy || !from || !to}
              className="flex h-[34px] items-center justify-center gap-2 rounded-md bg-sky-600 px-4 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
            >
              {busy ? (
                <>
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> Scanning…
                </>
              ) : (
                <>▶ Start backtest</>
              )}
            </button>
          </div>
          {notice && <p className="mt-2.5 rounded-md bg-sky-500/10 px-3 py-1.5 text-xs text-sky-300">ⓘ {notice}</p>}
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <span>Quick range:</span>
            {[
              [7, "7 days"],
              [14, "14 days"],
              ...(ict
                ? ([
                    [30, "30 days"],
                    [59, "60 days"],
                  ] as [number, string][])
                : ([[29, "30 days"]] as [number, string][])),
              ...(hist
                ? ([
                    [91, "3 months"],
                    [182, "6 months"],
                    [365, "1 year"],
                  ] as [number, string][])
                : []),
              ...(minDate <= "2025-01-01" ? ([[Math.round((Date.parse(today) - Date.parse("2025-01-01")) / 86400000), "Since Jan 2025"]] as [number, string][]) : []),
            ].map(([n, l]) => (
              <button key={l as string} onClick={() => preset(n as number)} className="rounded-full border border-slate-700 px-2.5 py-0.5 hover:bg-slate-800 hover:text-slate-200">
                {l}
              </button>
            ))}
            <span className="ml-auto flex items-center gap-2" title="Stop trading for the rest of the day (IST) after this many losing trades">
              Daily stop
              <select value={lossStop} onChange={(e) => setLossStop(Number(e.target.value))} className={`${input} py-0.5`}>
                {[0, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n ? `after ${n} losses` : "off"}
                  </option>
                ))}
              </select>
            </span>
            <span className="flex items-center gap-2">
              Max loss per trade $
              <input type="number" min={1} value={risk} onChange={(e) => setRisk(Number(e.target.value))} className={`${input} w-24 py-0.5`} />
            </span>
          </div>
        </div>

        {/* results */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {err && <p className="mb-3 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{err}</p>}
          {!res && !err && !busy && (
            <div className="grid h-full place-items-center text-center text-sm text-slate-500">
              <div>
                Choose the dates and press <b className="text-slate-300">Start backtest</b>.
                <div className="mt-1 text-[11px]">The last {strat.days + 1} days use live Yahoo candles. Older ranges use the downloaded 1-minute history{hist ? ` (on disk: ${fmtDay(hist.from)} to ${fmtDay(hist.to)})` : " (none downloaded yet)"}.</div>
              </div>
            </div>
          )}
          {busy && !res && <p className="text-sm text-slate-400">Loading candles and replaying the strategy…</p>}
          {res && (
            <div className={busy ? "opacity-50" : ""}>
              <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="font-semibold text-slate-100">
                  {symbols.find((s) => s.symbol === res.symbol)?.label ?? res.symbol} · {STRATEGIES.find((x) => x.id === ranStrategy)?.label.split(" (")[0] ?? "SMC"} · {res.tf}
                </span>
                <span className="text-slate-400">
                  {fmtDay(res.from)} → {fmtDay(res.to)}
                </span>
                <span className="text-[11px] text-slate-500">data: {res.source}</span>
              </div>
              {res.coverage.from > addDays(res.from, 2) && (
                <p className="mb-3 rounded-md bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300">
                  Candles start on {fmtDay(res.coverage.from)}; nothing before that is tested (free 1-minute history is about 30 days, 5-minute 60 days).
                </p>
              )}
              {res.note && <p className="mb-3 text-[11px] text-slate-500">{res.note}</p>}
              {res.lossStop !== undefined && (
                <p className="mb-3 text-xs text-slate-400">
                  Target: <span className="text-slate-200">1:{res.rr ?? 3}</span> ·{" "}
                  {res.lossStop ? (
                    <>
                      Daily stop after {res.lossStop} losses in a day:{" "}
                      {res.lockedDays?.length ? (
                        <span className="text-red-300" title={res.lockedDays.map(fmtDay).join(", ")}>
                          ⛔ hit on {res.lockedDays.length} day{res.lockedDays.length > 1 ? "s" : ""}
                        </span>
                      ) : (
                        <span className="text-emerald-300">never hit</span>
                      )}
                    </>
                  ) : (
                    "Daily stop off."
                  )}
                </p>
              )}

              <TradeSummary rows={rows} extended />

              <div className="mt-4 mb-2 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                <span className="font-semibold tracking-wide text-slate-300 uppercase">Entry list</span>
                <span>{rows.length} rows</span>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={filledOnly} onChange={(e) => setFilledOnly(e.target.checked)} className="accent-sky-500" /> filled entries only
                </label>
                <span className="flex overflow-hidden rounded-md border border-slate-700">
                  {(["all", "long", "short"] as const).map((s) => (
                    <button key={s} onClick={() => setSide(s)} className={`px-2.5 py-0.5 ${side === s ? "bg-slate-700 text-slate-100" : "hover:bg-slate-800"}`}>
                      {s === "all" ? "All" : s === "long" ? "BUY" : "SELL"}
                    </button>
                  ))}
                </span>
                <button onClick={download} disabled={!rows.length} className="ml-auto rounded-md border border-slate-700 px-2.5 py-1 hover:bg-slate-800 disabled:opacity-40">
                  ⬇ Download CSV
                </button>
              </div>
              {rows.length ? (
                <TradesTable rows={rows} d={d} tz={tz} inst={res.instrument} maxH="max-h-none" sym={symbols.find((s) => s.symbol === res.symbol)?.label ?? res.symbol} />
              ) : (
                <p className="text-sm text-slate-500">No entries in this range{filledOnly ? " that were filled" : ""}.</p>
              )}
              <p className="mt-2 text-[11px] text-slate-500">
                A limit fills when a candle touches the entry; entry and stop in the same candle counts as a loss. Result: −1R at the stop, +{res.rr ?? 3}R at the target (1:{res.rr ?? 3}). Entries only in the London and New York sessions (no Asia). No spread, slippage or commission. Past results do not predict future ones. Times in IST.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
