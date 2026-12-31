"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import BacktestDialog from "./BacktestDialog";
import { DEFAULT_LOSS_STOP } from "@/lib/dailystop";
import { fmtDay, TradeSummary, TradesTable, type TradeRow } from "./TradesTable";
import TradingChart, { type ChartHandle, type ChartLine, type ChartMarker } from "./TradingChart";
import { useLiveTicks, type Tick } from "./useLiveTicks";
import { useHydrated, useStored } from "./useStored";
import { clock, fmtDateTime, fmtMoney, fmtNum, fmtP, fmtPct, fmtTime, tzCity } from "@/lib/format";
import type { DailyAnalysis } from "@/lib/indicators";
import { cleanSymbol, instrumentFor, PRESETS } from "@/lib/markets";
import type { Bar, Instrument, Session, Signal, StopRule, Direction } from "@/lib/types";
import type { Headline } from "@/lib/yahoo";
import { STRATEGY_LABEL, type SetupState, type SmcSetup, type StrategyId } from "@/lib/smcsetup";
import { local } from "@/lib/tz";

type AnalyzeResp = {
  symbol: string;
  instrument: Instrument;
  session: Session;
  serverTime: number;
  source: { intraday: "biquote" | "yahoo"; daily: "biquote" | "yahoo"; note: string | null };
  quote: { price: number; bid: number | null; ask: number | null; prevClose: number | null; change: number | null; changePct: number | null; marketTime: number; name: string };
  intraday: { bars: Bar[] };
  daily: { analysis: DailyAnalysis | null; bars: Bar[]; ma20: { t: number; v: number }[]; ma50: { t: number; v: number }[]; ma200: { t: number; v: number }[] };
  signal: Signal;
  smc: SmcSetup | null;
  smcError: string | null;
};
type ScanRow = { symbol: string; instrument?: Instrument; name?: string; price?: number; marketTime?: number; analysis?: DailyAnalysis | null; error?: string };
type Settings = { strategy?: StrategyId; dailyStop?: number; session: string; or: number; stop: StopRule; atrk: number; target: number; dir: Direction; account: number; risk: number; date: string };

/** Pairs the user dropped: hidden even if an old browser setting still lists them. Gold only (2026-12-28). */
const REMOVED = new Set(["EURUSD=X", "GBPUSD=X"]);
const DEFAULT_WATCH = PRESETS.map((p) => p.symbol).filter((s) => !REMOVED.has(s));
const DEFAULT_SYMBOL = ["GC=F"];
const DEFAULTS: Settings = { session: "", or: 15, stop: "or-mid", atrk: 1.5, target: 2, dir: "both", account: 5000, risk: 50, date: "" };
const REFRESH_MS = 10_000;
// Every time on the page is shown in Indian Standard Time.
const DISPLAY_TZ = "Asia/Kolkata";
const ALL_STRATEGIES: { id: StrategyId; label: string }[] = [
  { id: "smc", label: "SMC 4H → 15M → 1M (OB/FVG · CHoCH/IFVG · 1:3)" },
  { id: "ict5m", label: "ICT 5M liquidity (sweep · CHoCH · FVG/OB · 1:3)" },
];
/** Strategies offered in the app. The user chose ICT only (2026-12-28); SMC is hidden, its code kept. */
const SHOWN: StrategyId[] = ["ict5m"];
const STRATEGIES = ALL_STRATEGIES.filter((s) => SHOWN.includes(s.id));

const labelFor = (sym: string, scan?: ScanRow) => PRESETS.find((p) => p.symbol === sym)?.label ?? scan?.instrument?.label ?? sym;


/* ---------------------------------------------------------------- small UI bits */

function Card({ title, right, children, className = "" }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-800 bg-slate-900/60 ${className}`}>
      <header className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
        <h2 className="text-[13px] font-semibold tracking-wide text-slate-300 uppercase">{title}</h2>
        {right}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function Row({ k, v, tone }: { k: ReactNode; v: ReactNode; tone?: "up" | "down" | "muted" }) {
  const c = tone === "up" ? "text-emerald-400" : tone === "down" ? "text-red-400" : tone === "muted" ? "text-slate-500" : "text-slate-100";
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="text-slate-400">{k}</span>
      <span className={`font-mono tabular-nums ${c}`}>{v}</span>
    </div>
  );
}

function Badge({ children, tone }: { children: ReactNode; tone: "green" | "red" | "amber" | "blue" | "gray" | "violet" }) {
  const m = {
    green: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
    red: "bg-red-500/15 text-red-300 ring-red-500/30",
    amber: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
    blue: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
    violet: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
    gray: "bg-slate-500/15 text-slate-300 ring-slate-500/30",
  }[tone];
  return <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ${m}`}>{children}</span>;
}

const toneOf = (x: number | null | undefined) => (x == null ? undefined : x > 0 ? "up" : x < 0 ? "down" : undefined);
const setupTone = (b: string) => (b === "bull" ? "green" : b === "bear" ? "red" : "amber") as "green" | "red" | "amber";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-medium tracking-wide text-slate-400 uppercase">
      {label}
      {children}
    </label>
  );
}
const inputCls = "rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 outline-none focus:border-sky-500 normal-case tracking-normal font-normal";

/* ---------------------------------------------------------------- dashboard */

export default function Dashboard() {
  const [watchStored, setWatch] = useStored<string[]>("tw.watchlist", DEFAULT_WATCH);
  const watch = useMemo(() => {
    const kept = watchStored.filter((s) => !REMOVED.has(s));
    return kept.length ? kept : DEFAULT_WATCH;
  }, [watchStored]);
  const [settings, setSettings] = useStored<Settings>("tw.settings", DEFAULTS);
  const [symbol, setSymbol] = useStored<string[]>("tw.symbol", DEFAULT_SYMBOL);
  const sym = symbol[0] && !REMOVED.has(symbol[0]) ? symbol[0] : DEFAULT_SYMBOL[0];
  const strategy: StrategyId = settings.strategy && SHOWN.includes(settings.strategy) ? settings.strategy : SHOWN[0];
  const ict = strategy === "ict5m";
  // Stop trading for the day after N losing trades (0 = off). Default 2 (user, 2026-12-28). Saved as "dailyStop";
  // the old "lossStop" field (default 3) is ignored, so earlier saved settings start at 2.
  const lossStop = settings.dailyStop ?? DEFAULT_LOSS_STOP;
  const ready = useHydrated();

  const [data, setData] = useState<AnalyzeResp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [updated, setUpdated] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const [scan, setScan] = useState<ScanRow[]>([]);
  const [scanAt, setScanAt] = useState<number | null>(null);
  const [news, setNews] = useState<Headline[] | null>(null);
  const [newsErr, setNewsErr] = useState<string | null>(null);
  const [addText, setAddText] = useState("");
  const [addErr, setAddErr] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [backtest, setBacktest] = useState(false);
  const chartRef = useRef<ChartHandle>(null);
  const liveTarget = useRef<{ stream: string | null; d: number; bucket: number }>({ stream: null, d: 2, bucket: 0 });
  const lastDir = useRef<{ price: number; dir: 1 | -1 | 0 }>({ price: 0, dir: 0 });

  // Live ticks for every streamable symbol in the watchlist (one connection).
  const streams = useMemo(() => [...new Set([...watch, sym].map((s) => instrumentFor(s).stream).filter((x): x is string => !!x))], [watch, sym]);
  const onTick = useCallback((t: Tick) => {
    const lt = liveTarget.current;
    if (!lt.stream || t.symbol !== lt.stream) return;
    const f = 10 ** lt.d;
    chartRef.current?.tick(Math.round(t.mid * f) / f, t.time);
    // A new 5-minute bar just started: the previous one closed, so re-run the signal now.
    const bucket = t.time - (t.time % 300);
    if (lt.bucket && bucket > lt.bucket) setTimeout(() => setRefreshKey((k) => k + 1), 1500);
    lt.bucket = bucket;
  }, []);
  const live = useLiveTicks(streams, onTick);

  const query = useMemo(() => {
    // Live data only: the date picker filters the setups table, it does not replay the page.
    const q = new URLSearchParams({ symbol: sym, strategy, target: String(settings.target), account: String(settings.account), risk: String(settings.risk), lossstop: String(lossStop) });
    return q.toString();
  }, [sym, strategy, settings.target, settings.account, settings.risk, lossStop]);

  // Clock for "updated Xs ago".
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  // Live analysis, every 10 s.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    let ctrl: AbortController | null = null;
    const load = async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      try {
        const r = await fetch(`/api/analyze?${query}`, { signal: ctrl.signal, cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (!r.ok) setErr(j.error || `HTTP ${r.status}`);
        else {
          setData(j);
          setErr(null);
          setUpdated(Date.now());
        }
      } catch (e) {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) setErr(String(e));
      }
    };
    load();
    const id = setInterval(() => !paused && load(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
      ctrl?.abort();
    };
  }, [ready, query, paused, refreshKey]);

  // Scanner over the watchlist, every 60 s.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/scan?symbols=${encodeURIComponent(watch.join(","))}`, { cache: "no-store" });
        const j = await r.json();
        if (alive && r.ok) {
          setScan(j.results);
          setScanAt(Date.now());
        }
      } catch {}
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [ready, watch]);

  // Headlines, every 5 minutes.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/news?symbol=${encodeURIComponent(sym)}`, { cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (r.ok) {
          setNews(j.items);
          setNewsErr(null);
        } else setNewsErr(j.error);
      } catch (e) {
        if (alive) setNewsErr(String(e));
      }
    };
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [ready, sym]);

  const choose = (s: string) => {
    if (s === sym) return;
    setSymbol([s]);
    setData(null);
    setNews(null);
    setErr(null);
  };

  const update = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setSettings((p) => ({ ...p, [k]: v }));
  };

  const addSymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const s = cleanSymbol(addText);
    if (!s) {
      setAddErr("Not a symbol. Try TSLA, AAPL, USDJPY, XAUUSD…");
      return;
    }
    if (REMOVED.has(s)) {
      setAddErr(`${labelFor(s)} was removed from this app (gold only).`);
      return;
    }
    setAddErr(null);
    setAddText("");
    if (!watch.includes(s)) setWatch([...watch, s]);
    choose(s);
  };

  const removeSymbol = (s: string) => {
    const next = watch.filter((x) => x !== s);
    if (!next.length) return;
    setWatch(next);
    if (s === sym) choose(next[0]);
  };

  /* ------------------------------------------------ derived */
  const inst = data?.instrument;
  const d = inst?.decimals ?? 2;
  const tz = DISPLAY_TZ;
  const city = tzCity(tz);

  // Ticks drive the chart only when the bars on screen come from the same feed, for today.
  const liveStream = data && data.source.intraday === "biquote" ? data.instrument.stream ?? null : null;
  useEffect(() => {
    liveTarget.current = { stream: liveStream, d, bucket: 0 };
  }, [liveStream, d]);
  const tick = liveStream ? live.ticks[liveStream] : undefined;
  const livePrice = tick && data && tick.time >= data.quote.marketTime ? tick.mid : data?.quote.price;
  const prevClose = data?.quote.prevClose ?? null;
  const change = livePrice != null && prevClose ? livePrice - prevClose : null;
  const changePct = livePrice != null && prevClose ? (livePrice / prevClose - 1) * 100 : null;
  const bid = tick?.bid ?? data?.quote.bid ?? null;
  const ask = tick?.ask ?? data?.quote.ask ?? null;
  const lastTickAgo = tick && now ? Math.max(0, (now - tick.at) / 1000) : null;
  const [tickDir, setTickDir] = useState<1 | -1 | 0>(0);
  useEffect(() => {
    if (livePrice == null) return;
    const ld = lastDir.current;
    if (ld.price && livePrice !== ld.price) {
      const dir = livePrice > ld.price ? 1 : -1;
      lastDir.current = { price: livePrice, dir };
      const id = setTimeout(() => setTickDir(dir), 0);
      return () => clearTimeout(id);
    }
    lastDir.current = { ...ld, price: livePrice };
  }, [livePrice]);

  const smcSet = data?.smc ?? null;
  const setupLines = useMemo<ChartLine[]>(() => {
    const s = smcSet;
    if (!s) return [];
    const hz: ChartLine[] = s.htfZone
      ? [
          { price: s.htfZone.hi, color: "#a78bfa", title: `15M ${s.htfZone.kind === "Order block" ? "OB" : "FVG"} top`, dashed: true },
          { price: s.htfZone.lo, color: "#a78bfa", title: `15M ${s.htfZone.kind === "Order block" ? "OB" : "FVG"} bottom`, dashed: true },
        ]
      : [];
    if (s.entry == null || s.stop == null || s.tp1 == null || s.tp2 == null) return hz;
    const long = s.side === "long";
    return [
      ...hz,
      { price: s.entry, color: "#e2e8f0", title: long ? "BUY entry" : "SELL entry" },
      { price: s.stop, color: "#ef4444", title: "SL" },
      ...(s.single
        ? [{ price: s.tp1, color: "#22c55e", title: `TP ${s.tp2Label}` }]
        : [
            { price: s.tp1, color: "#22c55e", title: `TP1 ${s.tp1R}R` },
            { price: s.tp2, color: "#22c55e", title: `TP2 ${s.tp2Label}`, dashed: true },
          ]),
      ...(s.sweep ? [{ price: s.sweep.price, color: "#a78bfa", title: `swept ${s.sweep.label.replace("5M swing ", "")}`, dashed: true }] : []),
    ];
  }, [smcSet]);
  const setupMarkers = useMemo<ChartMarker[]>(() => {
    const s = smcSet;
    const out: ChartMarker[] = [];
    if (!s) return out;
    const long = s.side === "long";
    if (s.sweep) out.push({ t: s.sweep.t, color: "#a78bfa", text: `sweep ${s.sweep.label.replace("5M swing ", "")}`, position: long ? "belowBar" : "aboveBar", shape: "circle" });
    if (s.htfZone?.tapT) out.push({ t: s.htfZone.tapT, color: "#a78bfa", text: "15M retest", position: long ? "belowBar" : "aboveBar", shape: "circle" });
    if (s.confirm && s.zone) out.push({ t: s.zone.t, color: "#38bdf8", text: s.confirm, position: long ? "aboveBar" : "belowBar", shape: "square" });
    else if (s.mss) out.push({ t: s.mss.t, color: "#38bdf8", text: "CHoCH", position: long ? "aboveBar" : "belowBar", shape: "square" });
    if (!s.entryTime) return out.sort((a, b) => a.t - b.t);
    out.push({ t: s.entryTime, color: long ? "#22c55e" : "#ef4444", text: long ? "BUY" : "SELL", position: long ? "belowBar" : "aboveBar", shape: long ? "arrowUp" : "arrowDown" });
    if (s.tp1Time) out.push({ t: s.tp1Time, color: "#22c55e", text: "TP1", position: long ? "aboveBar" : "belowBar", shape: "circle" });
    if (s.exitTime && s.state !== "tp1") out.push({ t: s.exitTime, color: s.state === "stopped" ? "#ef4444" : s.state === "tp2" || s.state === "target" ? "#22c55e" : "#94a3b8", text: s.state === "stopped" ? "SL" : s.state === "tp2" ? "TP2" : s.state === "target" ? "TP 1:3" : "BE", position: "inBar", shape: "circle" });
    return out.sort((a, b) => a.t - b.t);
  }, [smcSet]);

  const ago = updated && now ? Math.max(0, Math.round((now - updated) / 1000)) : null;
  const scanBy = new Map(scan.map((r) => [r.symbol, r]));

  return (
    <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-4 p-4">
      {/* header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-sky-500/15 text-lg text-sky-300 ring-1 ring-sky-500/30">◢</div>
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Trader Web</h1>
            <p className="text-xs text-slate-500">Scanner · entry timer · exit planner · time machine · news</p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-400">
          {liveStream ? (
            <span className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-emerald-300">
              <span className={`h-2 w-2 rounded-full ${live.state === "live" ? "animate-pulse bg-emerald-400" : live.state === "error" ? "bg-red-500" : "bg-amber-400"}`} />
              {live.state === "live" ? "STREAMING" : live.state === "reconnecting" ? "reconnecting…" : live.state === "error" ? "stream down" : "connecting…"} · biquote ·{" "}
              {live.rate} ticks/10s{lastTickAgo !== null && ` · last tick ${lastTickAgo.toFixed(1)}s ago`}
            </span>
          ) : (
            <span className="flex items-center gap-2 rounded-md border border-slate-700 px-2 py-1">
              <span className="h-2 w-2 rounded-full bg-slate-500" />
              polling Yahoo every 10 s (no live stream for this symbol)
            </span>
          )}
          <span className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${err ? "bg-red-500" : paused ? "bg-slate-500" : "bg-sky-400"}`} />
            {err ? "data error" : paused ? "signals paused" : "signals"} {ago !== null && `· updated ${ago}s ago`}
          </span>
          <button onClick={() => setBacktest(true)} className="flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1 font-medium text-white hover:bg-violet-500">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5">
              <path d="M3 3v18h18M7 15l4-4 3 3 5-6" />
            </svg>
            Backtest
          </button>
          <button onClick={() => setPaused((p) => !p)} className="rounded-md border border-slate-700 px-2 py-1 text-slate-300 hover:bg-slate-800">
            {paused ? "Resume" : "Pause"}
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[290px_1fr]">
        {/* watchlist */}
        <aside className="flex flex-col gap-4">
          <Card title="Watchlist" right={<span className="text-[11px] text-slate-500">{scanAt ? "scan " + clock(new Date(scanAt), DISPLAY_TZ) : "…"}</span>}>
            <form onSubmit={addSymbol} className="mb-3 flex gap-2">
              <input value={addText} onChange={(e) => setAddText(e.target.value)} placeholder="Add: TSLA, USDJPY, XAUUSD" className={`${inputCls} min-w-0 flex-1`} />
              <button className="rounded-md bg-sky-600 px-3 text-sm font-medium text-white hover:bg-sky-500">Add</button>
            </form>
            {addErr && <p className="mb-2 text-xs text-red-400">{addErr}</p>}
            <ul className="flex flex-col gap-1.5">
              {watch.map((s) => {
                const r = scanBy.get(s);
                const a = r?.analysis;
                const active = s === sym;
                const st = instrumentFor(s).stream;
                const lt = st ? live.ticks[st] : undefined;
                const base = r?.price != null && a?.change1d != null ? r.price / (1 + a.change1d / 100) : null;
                const wPrice = lt?.mid ?? r?.price;
                const wChg = wPrice != null && base ? (wPrice / base - 1) * 100 : a?.change1d;
                return (
                  <li key={s}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => choose(s)}
                      onKeyDown={(e) => e.key === "Enter" && choose(s)}
                      className={`group cursor-pointer rounded-lg border px-3 py-2 transition ${active ? "border-sky-500/60 bg-sky-500/10" : "border-slate-800 hover:border-slate-700 hover:bg-slate-800/50"}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-slate-100">{labelFor(s, r)}</div>
                          <div className="text-[11px] text-slate-500">{st ?? s}</div>
                        </div>
                        <div className="text-right">
                          <div className="flex items-center justify-end gap-1.5 font-mono text-sm text-slate-100 tabular-nums">
                            {lt && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="streaming" />}
                            {wPrice != null ? fmtP(wPrice, r?.instrument?.decimals ?? instrumentFor(s).decimals) : "…"}
                          </div>
                          <div className={`font-mono text-[11px] tabular-nums ${wChg != null && wChg < 0 ? "text-red-400" : "text-emerald-400"}`}>{fmtPct(wChg)}</div>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSymbol(s);
                          }}
                          className="ml-1 hidden text-slate-500 group-hover:block hover:text-red-400"
                          title="Remove"
                        >
                          ×
                        </button>
                      </div>
                      {a && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          <span className="text-[11px] text-slate-500">RSI {a.rsi?.toFixed(1)}</span>
                          {a.setups.map((t) => (
                            <Badge key={t.key} tone={setupTone(t.bias)}>
                              {t.label}
                            </Badge>
                          ))}
                        </div>
                      )}
                      {r?.error && <div className="mt-1 text-[11px] text-red-400">{r.error}</div>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card title={`Rules · ${STRATEGY_LABEL[strategy]}`}>
            {ict ? (
            <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-slate-400">
              <li>
                <b className="text-slate-300">Flows</b> (5M chart only): SELL reversal = HH → HL → sweep of the HH → close below the HL. SELL continuation = LL → LH → sweep of the LH → close below the LL. BUY reversal = LL → LH → sweep of the LL → close above the LH. BUY continuation = HH → HL → sweep of the HL → close above the HH. SELL inside swing = HH → HL → a small swing high forms below the HH → sweep of it → close below the HL. BUY inside swing = LL → LH → a small swing low forms above the LL → sweep of it → close above the LH (the HL / LH must not be broken before the sweep). In continuation flows the swept LH / HL must be confirmed (price made a lower low / higher high after it); a newer pullback is not the LH / HL. The latest LL is the lowest low made after that LH (the latest HH: the highest high after the HL), not a smaller pullback swing. Then FVG touch → entry.
              </li>
              <li>
                <b className="text-slate-300">Sweep</b>: price trades beyond liquidity and a 5M candle closes back inside, on the same candle or within 5 candles (still beyond after 5 = real break). Liquidity = 5M swing highs and lows only.
              </li>
              <li>
                <b className="text-slate-300">CHoCH</b>: within 1 hour, a 5M candle <i>closes</i> above the last swing high before the sweep, the LH (SELL: below the last swing low, the HL). A wick does not count.
              </li>
              <li>
                <b className="text-slate-300">Entry</b>: the FVGs of the move through the CHoCH on back-to-back candles (up to 3) are joined into one FVG box; limit at the box 50%, filled when price comes back and touches it. If the 50% was already touched before the order, no trade. No FVG: the order block edge. If a CHoCH the other way forms first (BUY: a 5M close below the swing low made after the buy CHoCH), the setup is cancelled.
              </li>
              <li>
                <b className="text-slate-300">Stop</b> just beyond the FVG box (above it for SELL, below for BUY) or the order block; <b className="text-slate-300">target 1:3</b>. No partials. Unfilled after 2 h = expired.
              </li>
              <SessionRule hours={smcSet?.htf?.hours} />
              <DailyStopRule n={lossStop} />
              <li>All times are Indian Standard Time (IST).</li>
              <li>Not financial advice. Nothing here places an order.</li>
            </ul>
            ) : (
            <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-slate-400">
              <li>
                <b className="text-slate-300">4H direction</b>: last 4H break of structure. Bullish = BUY trades only, bearish = SELL only.
              </li>
              <li>
                <b className="text-slate-300">15M direction</b> must match the 4H. Then mark the 15M order blocks and FVGs in that direction.
              </li>
              <li>
                <b className="text-slate-300">Retest</b>: price comes back into a 15M OB/FVG. Switch to the 1M chart (60 min to confirm).
              </li>
              <li>
                <b className="text-slate-300">Confirmation 1</b>: 1M CHoCH, then a limit at the edge of the 1M FVG (or OB) of that move.
              </li>
              <li>
                <b className="text-slate-300">Confirmation 2</b>: a 1M FVG against you is closed through (IFVG), then a limit at the IFVG edge when price retraces.
              </li>
              <li>
                <b className="text-slate-300">Stop</b> beyond the 1M swing low/high of the retest; <b className="text-slate-300">target 1:3</b>. Unfilled after 60 min = expired.
              </li>
              <SessionRule hours={smcSet?.htf?.hours} />
              <DailyStopRule n={lossStop} />
              <li>All times are Indian Standard Time (IST).</li>
              <li>FX and gold stream live spot prices from biquote; stocks use Yahoo (polled, can lag). Not financial advice. Nothing here places an order.</li>
            </ul>
            )}
          </Card>
        </aside>

        {/* main */}
        <main className="flex min-w-0 flex-col gap-4">
          {/* quote + settings */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex flex-col gap-4">
              <div>
                <div className="text-sm text-slate-400">
                  {data?.quote.name ?? labelFor(sym)} <span className="text-slate-600">· {liveStream ?? sym}</span>
                </div>
                <div className="mt-1 flex items-baseline gap-3">
                  <span
                    className={`font-mono text-4xl font-semibold tabular-nums transition-colors duration-300 ${
                      liveStream && tickDir === 1 ? "text-emerald-300" : liveStream && tickDir === -1 ? "text-red-300" : "text-slate-50"
                    }`}
                  >
                    {livePrice != null ? fmtP(livePrice, d) : "…"}
                  </span>
                  {data && (
                    <span className={`font-mono text-lg tabular-nums ${(change ?? 0) < 0 ? "text-red-400" : "text-emerald-400"}`}>
                      {change != null ? `${change > 0 ? "+" : ""}${change.toFixed(d)}` : ""} ({fmtPct(changePct)})
                    </span>
                  )}
                  {bid != null && ask != null && (
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      bid {fmtP(bid, d)} · ask {fmtP(ask, d)} · spread {inst?.pip ? `${((ask - bid) / inst.pip).toFixed(1)} pips` : fmtP(ask - bid, d)}
                    </span>
                  )}
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {data
                    ? `${tick ? `Last tick ${fmtDateTime(tick.time, tz)}` : `Last quote ${fmtDateTime(data.quote.marketTime, tz)}`} ${city} time · prev close ${fmtP(prevClose, d)} · data: ${
                        data.source.intraday === "biquote" ? "biquote spot (streaming)" : "Yahoo"
                      }`
                    : err
                      ? ""
                      : "Loading…"}
                </div>
                {data?.source.note && <div className="mt-1 text-xs text-amber-300/80">{data.source.note}</div>}
                {err && <div className="mt-2 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{err}</div>}
              </div>
              <div className="grid w-full grid-cols-2 items-end gap-3 sm:grid-cols-4 xl:grid-cols-7">
                <Field label="Strategy">
                  <select value={strategy} onChange={(e) => update("strategy", e.target.value as StrategyId)} className={inputCls}>
                    {STRATEGIES.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Target (fixed)">
                  <input value="3R (1:3)" disabled title="Both strategies use one target at 1:3" className={`${inputCls} opacity-70`} />
                </Field>
                <Field label="Account $">
                  <input type="number" min={0} value={settings.account} onChange={(e) => update("account", Number(e.target.value))} className={inputCls} />
                </Field>
                <Field label="Max loss $">
                  <input type="number" min={0} value={settings.risk} onChange={(e) => update("risk", Number(e.target.value))} className={inputCls} />
                </Field>
                <Field label="Daily stop">
                  <select value={lossStop} onChange={(e) => update("dailyStop", Number(e.target.value))} className={inputCls} title="Stop trading for the rest of the day (IST) after this many losing trades">
                    {[0, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n ? `after ${n} losses` : "off"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Date (IST) · scan setups">
                  <input type="date" value={settings.date} max={now ? local(Math.floor(now / 1000), DISPLAY_TZ).date : undefined} onChange={(e) => update("date", e.target.value)} className={inputCls} />
                </Field>
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium tracking-wide text-slate-400 uppercase">Mode</span>
                  {settings.date ? (
                    <button onClick={() => update("date", "")} className="flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-white" /> Back to live
                    </button>
                  ) : (
                    <span className="flex items-center justify-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-300">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" /> LIVE
                    </span>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* chart */}
          {data ? (
            <TradingChart
              key={sym}
              symbol={sym}
              title={`${data.quote.name} · ${liveStream ?? sym}`}
              decimals={d}
              pip={inst?.pip}
              tz={tz}
              streaming={!!liveStream && live.state === "live"}
              bid={liveStream ? bid : null}
              ask={liveStream ? ask : null}
              orbLines={setupLines}
              orbMarkers={setupMarkers}
              setup={smcSet}
              handleRef={chartRef}
            />
          ) : (
            <div className="grid h-[640px] place-items-center rounded-xl border border-slate-800 text-sm text-slate-500">{err ? "No chart" : "Loading chart…"}</div>
          )}

          {/* SMC entry / exit / size / status (live) */}
          {(
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-4">
              <SmcEntryCard s={data ? data.smc : undefined} err={data?.smcError} d={d} tz={tz} city={city} />
              <SmcExitCard s={data ? data.smc : undefined} d={d} />
              <SmcSizeCard s={data ? data.smc : undefined} inst={inst} risk={settings.risk} />
              <SmcStatusCard s={data ? data.smc : undefined} d={d} tz={tz} city={city} livePrice={liveStream ? livePrice : undefined} />
            </div>
          )}

          <SetupsTable nowMs={now} strategy={strategy} lossStop={lossStop} sym={sym} target={settings.target} account={settings.account} risk={settings.risk} date={settings.date} d={d} tz={tz} inst={inst} onLive={() => update("date", "")} />

          <DailyCard a={data?.daily.analysis ?? null} d={d} />

          <ScannerTable rows={scan} active={sym} onPick={choose} />

          <Card title={`News · ${labelFor(sym)}`} right={<span className="text-[11px] text-slate-500">Yahoo Finance headlines · leads, not facts</span>}>
            {newsErr && <p className="text-sm text-red-400">{newsErr}</p>}
            {!news && !newsErr && <p className="text-sm text-slate-500">Loading…</p>}
            {news && news.length === 0 && <p className="text-sm text-slate-500">No headlines for this symbol right now.</p>}
            {news && news.length > 0 && (
              <ul className="divide-y divide-slate-800">
                {news.slice(0, 12).map((n, i) => (
                  <li key={i} className="py-2">
                    <a href={n.link} target="_blank" rel="noreferrer" className="text-sm text-slate-200 hover:text-sky-300">
                      {n.title}
                    </a>
                    <div className="text-[11px] text-slate-500">
                      {fmtDateTime(n.time, tz)} {city} · {n.source}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <p className="pb-6 text-center text-[11px] text-slate-600">
            Education and tooling, not financial advice. Live FX and gold: market data by <a className="underline hover:text-slate-400" href="https://biquote.io" target="_blank" rel="noreferrer">biquote</a> (free, unofficial, sampled ticks; no uptime guarantee). Stocks, news and the time machine&apos;s 60-day replay pool: Yahoo Finance. Your broker&apos;s price is the one that fills. Nothing on this page places an order.
          </p>
        </main>
      </div>
      {backtest && now && (
        <BacktestDialog
          symbols={watch.map((x) => ({ symbol: x, label: labelFor(x, scanBy.get(x)) }))}
          defaultSymbol={sym}
          defaultStrategy={strategy}
          account={settings.account}
          risk={settings.risk}
          lossStop={lossStop}
          tz={tz}
          today={local(Math.floor(now / 1000), tz).date}
          onClose={() => setBacktest(false)}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- cards */


/* ---------------------------------------------------------------- SMC setup cards */

const STATE_BADGE: Record<SetupState, { tone: "green" | "red" | "amber" | "blue" | "gray" | "violet"; text: string }> = {
  pending: { tone: "amber", text: "limit order waiting" },
  active: { tone: "blue", text: "trade active" },
  tp1: { tone: "green", text: "TP1 hit · runner open" },
  tp2: { tone: "green", text: "TP2 hit · done" },
  breakeven: { tone: "gray", text: "closed at breakeven" },
  stopped: { tone: "red", text: "stopped out" },
  target: { tone: "green", text: "target 1:3 hit" },
  none: { tone: "gray", text: "no setup" },
};
function SessionRule({ hours }: { hours?: string }) {
  return (
    <li>
      <b className="text-slate-300">Sessions</b>: every step, from the setup to the fill, must happen inside one session. At most one trade in London and one in New York (2 a day); no trades in Asia ({hours ?? "London 13:30–16:30 · New York 18:30–21:30 IST"}).
    </li>
  );
}

function DailyStopRule({ n }: { n: number }) {
  return n ? (
    <li>
      <b className="text-slate-300">Daily stop</b>: after the {n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`} losing trade of the day (IST), unfilled orders are cancelled and no new trades are taken until the next day. Wins in between do not reset the count.
    </li>
  ) : (
    <li>Daily stop is off.</li>
  );
}

const stratName = (s?: SmcSetup | null) => STRATEGY_LABEL[s?.strategy ?? "smc"];

function SmcEntryCard({ s, err, d, tz, city }: { s?: SmcSetup | null; err?: string | null; d: number; tz: string; city: string }) {
  const long = s?.side === "long";
  const badge = !s ? null : s.state === "none" ? <Badge tone={s.sweep || s.badge?.startsWith("retest") ? "violet" : s.badge === "daily stop" ? "red" : "gray"}>{s.sweep ? "sweep · waiting CHoCH" : (s.badge ?? "no setup")}</Badge> : <Badge tone={long ? "green" : "red"}>{long ? "BUY" : "SELL"} · {s.tf}</Badge>;
  return (
    <Card title={`Entry signal · ${stratName(s)}`} right={badge}>
      {err ? (
        <p className="text-sm text-red-400">{err}</p>
      ) : !s ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <p className="mb-3 text-sm leading-relaxed text-slate-200">{s.message}</p>
          {s.entry != null && (
            <div className={`mb-3 rounded-lg px-3 py-2 ring-1 ${long ? "bg-emerald-500/10 ring-emerald-500/30" : "bg-red-500/10 ring-red-500/30"}`}>
              <div className={`text-[11px] font-semibold tracking-wide uppercase ${long ? "text-emerald-300" : "text-red-300"}`}>{long ? "Buy limit" : "Sell limit"} · entry point</div>
              <div className="font-mono text-2xl text-slate-50 tabular-nums">{fmtP(s.entry, d)}</div>
            </div>
          )}
          {s.htf?.h4 ? (
            <>
              <Row k="4H trend" v={s.htf.h4} tone={s.htf.h4 === "bullish" ? "up" : s.htf.h4 === "bearish" ? "down" : "muted"} />
              <Row k="15M trend" v={s.htf.m15 ?? "none"} tone={s.htf.m15 === "bullish" ? "up" : s.htf.m15 === "bearish" ? "down" : "muted"} />
            </>
          ) : (
            <Row k="Trend" v={s.trend} tone={s.trend === "bullish" ? "up" : s.trend === "bearish" ? "down" : "muted"} />
          )}
          {s.htf && <Row k="Session" v={s.htf.session ? `${s.htf.session} open` : "closed (no new trades)"} tone={s.htf.session ? "up" : "muted"} />}
          {s.lastBreak && <Row k={`Last ${s.lastBreak.kind}`} v={`${fmtP(s.lastBreak.price, d)} · ${fmtTime(s.lastBreak.t, tz)} ${city}`} />}
          {s.sweep && <Row k={`Liquidity swept (${s.sweep.label})`} v={`${fmtP(s.sweep.price, d)} · ${fmtTime(s.sweep.t, tz)} ${city}`} />}
          {s.htfZone && <Row k={`15M ${s.htfZone.kind}`} v={`${fmtP(s.htfZone.lo, d)} – ${fmtP(s.htfZone.hi, d)}${s.htfZone.tapT ? ` · retest ${fmtTime(s.htfZone.tapT, tz)}` : ""}`} />}
          {s.confirm && <Row k="Confirmation" v={s.confirm} />}
          {s.zone && (!s.htfZone || s.confirm) && <Row k={s.confirm ? `1M ${s.zone.kind}` : s.zone.kind} v={`${fmtP(s.zone.lo, d)} – ${fmtP(s.zone.hi, d)}`} />}
          <Row k="Price now" v={fmtP(s.lastPrice, d)} tone="muted" />
          {s.entry != null && s.state === "pending" && <Row k="Distance to entry" v={`${fmtP(Math.abs(s.lastPrice - s.entry), d)} (${((Math.abs(s.lastPrice - s.entry) / s.lastPrice) * 100).toFixed(2)}%)`} tone="muted" />}
          {s.entryTime && <Row k="Filled" v={`${fmtTime(s.entryTime, tz)} ${city}`} tone="muted" />}
          {s.reasons.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[11px] text-slate-500">
              {s.reasons.map((r) => (
                <li key={r}>• {r}</li>
              ))}
            </ul>
          )}
          {s.others > 0 && <p className="mt-1 text-[11px] text-slate-500">+{s.others} more zone{s.others === 1 ? "" : "s"} further away.</p>}
        </>
      )}
    </Card>
  );
}

function SmcExitCard({ s, d }: { s?: SmcSetup | null; d: number }) {
  const ok = s && s.entry != null && s.stop != null && s.tp1 != null && s.tp2 != null && s.risk != null;
  return (
    <Card title={`Exit plan · ${stratName(s)}`} right={s && s.state !== "none" ? <Badge tone={STATE_BADGE[s.state].tone}>{STATE_BADGE[s.state].text}</Badge> : <Badge tone="gray">no levels</Badge>}>
      {!s ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : !ok ? (
        <p className="text-sm text-slate-500">Exit levels appear once there is an entry zone.</p>
      ) : (
        <>
          <Row k={s.side === "long" ? "Buy at" : "Sell at"} v={fmtP(s.entry, d)} />
          <Row k="Stop loss" v={fmtP(s.stop, d)} tone="down" />
          {s.single ? (
            <Row k={`Take profit (${s.tp2Label})`} v={fmtP(s.tp1, d)} tone="up" />
          ) : (
            <>
              <Row k={`Take profit 1 (${s.tp1R}R)`} v={fmtP(s.tp1, d)} tone="up" />
              <Row k={`Take profit 2 (${s.tp2Label}, ${s.tp2R?.toFixed(1)}R)`} v={fmtP(s.tp2, d)} tone="up" />
            </>
          )}
          <Row k="Risk per unit" v={`${fmtP(s.risk, d)}${s.pips != null ? ` · ${s.pips.toFixed(1)} pips` : ""} · ${((s.risk! / s.entry!) * 100).toFixed(2)}%`} />
          <p className="mt-2 rounded-md bg-slate-800/60 px-2 py-1.5 text-[11px] leading-snug text-slate-400">
            {s.single
              ? `Plan: one target at 1:3 for the whole position; no partial close, no breakeven move. An unfilled order expires after 2 hours.`
              : `Plan: close half at TP1 and move the stop to entry (breakeven); let the rest run to TP2. The setup is cancelled if price closes ${s.side === "long" ? "below" : "above"} the stop before filling.`}
          </p>
        </>
      )}
    </Card>
  );
}

function SmcSizeCard({ s, inst, risk }: { s?: SmcSetup | null; inst?: Instrument; risk: number }) {
  const z = s?.sizing;
  const unit = inst?.kind === "fx" ? "units" : inst?.kind === "stock" ? "shares" : "oz";
  return (
    <Card title="Position size" right={<span className="text-[11px] text-slate-500">max loss {fmtMoney(risk, 0)}</span>}>
      {!s || !z || s.entry == null || s.tp1 == null || s.tp2 == null ? (
        <p className="text-sm text-slate-500">Size appears once there is a setup.</p>
      ) : (
        <>
          {z.lots != null && <Row k="Lots" v={z.lots.toFixed(2)} />}
          <Row k={unit[0].toUpperCase() + unit.slice(1)} v={fmtNum(z.units)} />
          <Row k="Notional" v={fmtMoney(z.notional)} />
          <Row k="Loss at stop" v={fmtMoney(z.maxLoss)} tone="down" />
          {s.single ? (
            <Row k="Profit at target (1:3)" v={fmtMoney(z.units * Math.abs(s.tp1 - s.entry))} tone="up" />
          ) : (
            <>
              <Row k="Profit at TP1 (all)" v={fmtMoney(z.units * Math.abs(s.tp1 - s.entry))} tone="up" />
              <Row k="Profit at TP2 (all)" v={fmtMoney(z.units * Math.abs(s.tp2 - s.entry))} tone="up" />
              <Row k="Half at TP1 + half at TP2" v={fmtMoney((z.units / 2) * (Math.abs(s.tp1 - s.entry) + Math.abs(s.tp2 - s.entry)))} tone="up" />
            </>
          )}
          {z.note && <p className="mt-1 text-[11px] text-slate-500">{z.note}</p>}
        </>
      )}
    </Card>
  );
}

function SmcStatusCard({ s, d, tz, city, livePrice }: { s?: SmcSetup | null; d: number; tz: string; city: string; livePrice?: number }) {
  if (!s || s.state === "none" || s.entry == null || s.risk == null) {
    return (
      <Card title="Trade status" right={<Badge tone="gray">no trade</Badge>}>
        <p className="text-sm text-slate-500">When price fills the entry, this card follows the trade until the stop, TP1 (then breakeven) and TP2.</p>
      </Card>
    );
  }
  const dir = s.side === "long" ? 1 : -1;
  const price = livePrice ?? s.lastPrice;
  const half = (s.tp1R ?? 2) / 2;
  // Follow the streaming price while the trade is open.
  const rNow = s.state === "active" ? ((price - s.entry) * dir) / s.risk : s.state === "tp1" ? half + ((price - s.entry) * dir) / s.risk / 2 : s.rNow;
  const money = rNow != null && s.sizing ? rNow * s.sizing.maxLoss : null;
  const b = STATE_BADGE[s.state];
  return (
    <Card title="Trade status" right={<Badge tone={b.tone}>{b.text}</Badge>}>
      {s.state === "pending" ? (
        <>
          <p className="mb-2 text-sm text-slate-200">Not filled yet. Place the limit order or set an alert at the entry.</p>
          <Row k="Entry" v={fmtP(s.entry, d)} />
          <Row k="Price now" v={fmtP(price, d)} />
          <Row k="Needs to move" v={`${fmtP(Math.abs(price - s.entry), d)} ${price > s.entry ? "down" : "up"}`} tone="muted" />
        </>
      ) : (
        <>
          <div className={`mb-2 font-mono text-3xl tabular-nums ${(rNow ?? 0) > 0 ? "text-emerald-400" : (rNow ?? 0) < 0 ? "text-red-400" : "text-slate-200"}`}>
            {(rNow ?? 0) > 0 ? "+" : ""}
            {(rNow ?? 0).toFixed(2)}R
          </div>
          <Row k="Result at suggested size" v={fmtMoney(money)} tone={toneOf(money)} />
          <Row k="Entry" v={`${fmtP(s.entry, d)}${s.entryTime ? ` · ${fmtTime(s.entryTime, tz)} ${city}` : ""}`} />
          {s.tp1Time && <Row k="TP1 hit" v={`${fmtP(s.tp1, d)} · ${fmtTime(s.tp1Time, tz)}`} tone="up" />}
          {s.state === "active" || s.state === "tp1" ? (
            <>
              <Row k="Last price" v={fmtP(price, d)} />
              <Row k="Distance to stop" v={fmtP(Math.abs(price - (s.state === "tp1" ? s.entry : s.stop!)), d)} tone="muted" />
              <Row k={s.single ? "Distance to target" : s.state === "tp1" ? "Distance to TP2" : "Distance to TP1"} v={fmtP(Math.abs((s.state === "tp1" ? s.tp2! : s.tp1!) - price), d)} tone="muted" />
            </>
          ) : (
            <Row k="Exit" v={`${fmtP(s.exitPrice, d)}${s.exitTime ? ` · ${fmtTime(s.exitTime, tz)} ${city}` : ""}`} />
          )}
        </>
      )}
    </Card>
  );
}

/* ---------------------------------------------------------------- setups table */

function SetupsTable({ nowMs, strategy, lossStop, sym, target, account, risk, date, d, tz, inst, onLive }: { nowMs: number | null; strategy: StrategyId; lossStop: number; sym: string; target: number; account: number; risk: number; date: string; d: number; tz: string; inst?: Instrument; onLive: () => void }) {
  const [res, setRes] = useState<{ key: string; trades: TradeRow[]; from: number | null; to: number | null; tf: string; lockedDays: string[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filledOnly, setFilledOnly] = useState(false);
  const key = `${strategy}|${sym}|${target}|${account}|${risk}|${lossStop}`;

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const q = new URLSearchParams({ symbol: sym, strategy, target: String(target), account: String(account), risk: String(risk), lossstop: String(lossStop) });
        const r = await fetch(`/api/setups?${q}`, { cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (!r.ok) setErr(j.error || `HTTP ${r.status}`);
        else {
          setRes({ key, trades: j.trades, from: j.from, to: j.to, tf: j.tf, lockedDays: j.lockedDays ?? [] });
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr(String(e));
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [sym, strategy, target, account, risk, lossStop, key]);

  const today = nowMs ? local(Math.floor(nowMs / 1000), tz).date : "";
  const day = date || today;
  const fresh = res && res.key === key ? res : null;
  const rows = (fresh?.trades ?? [])
    .filter((t) => local(t.created, tz).date === day || (!date && (t.status === "pending" || t.status === "active" || t.status === "tp1")))
    .filter((t) => !filledOnly || t.entryTime !== undefined)
    .sort((a, b) => b.created - a.created);
  const inRange = !fresh?.from || !fresh?.to || (day >= local(fresh.from, tz).date && day <= local(fresh.to, tz).date);
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          {STRATEGY_LABEL[strategy]} setups · {date ? fmtDay(day) : `today (${fmtDay(day)})`}
          {date && <Badge tone="violet">history</Badge>}
        </span>
      }
      right={
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <label className="flex cursor-pointer items-center gap-1.5">
            <input type="checkbox" checked={filledOnly} onChange={(e) => setFilledOnly(e.target.checked)} className="accent-sky-500" /> filled only
          </label>
          {date && (
            <button onClick={onLive} className="rounded-md bg-emerald-600 px-2 py-1 font-medium text-white hover:bg-emerald-500">
              Back to live
            </button>
          )}
        </div>
      }
    >
      {err && <p className="mb-2 text-sm text-red-400">{err}</p>}
      {!fresh && !err && <p className="text-sm text-slate-500">Scanning {res ? "with the new settings" : "the history"}…</p>}
      {fresh && (
        <>
          <div className="mb-3">
            <TradeSummary rows={rows} />
          </div>
          {fresh.lockedDays.includes(day) && (
            <p className="mb-3 rounded-md bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
              ⛔ Daily stop hit on {fmtDay(day)}: {lossStop} losing trades. Unfilled orders were cancelled and no new trades were taken for the rest of the day (IST).
            </p>
          )}
          {!inRange ? (
            <p className="text-sm text-amber-300">
              No data for {fmtDay(day)}. History covers {fmtDay(local(fresh.from!, tz).date)} to {fmtDay(local(fresh.to!, tz).date)} ({fresh.tf} candles). Use the Backtest button for older dates.
            </p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-slate-500">No SMC setups on {fmtDay(day)}{filledOnly ? " that were filled" : ""} (weekend, holiday, or no fresh zones).</p>
          ) : (
            <TradesTable rows={rows} d={d} tz={tz} inst={inst} day={day} />
          )}
          <p className="mt-2 text-[11px] text-slate-500">
            Simulated on {fresh.tf} candles: a limit fills when a candle touches the entry; if a candle touches entry and stop together it counts as a loss. Result: −1R at the stop, +3R at the target. Entries only in the London and New York sessions (no Asia). Spreads and slippage are not included. Times in IST.
          </p>
        </>
      )}
    </Card>
  );
}


function DailyCard({ a, d }: { a: DailyAnalysis | null; d: number }) {
  const vs = (m: number | null) => (m == null || !a ? "—" : a.price > m ? "above" : "below");
  return (
    <Card title="Daily analysis" right={a ? <Badge tone={a.trend === "up" ? "green" : a.trend === "down" ? "red" : "amber"}>trend {a.trend}</Badge> : null}>
      {!a ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            <div>
              <Row k="Change 1d" v={fmtPct(a.change1d)} tone={toneOf(a.change1d)} />
              <Row k="Change 5d" v={fmtPct(a.change5d)} tone={toneOf(a.change5d)} />
              <Row k="Change 20d" v={fmtPct(a.change20d)} tone={toneOf(a.change20d)} />
              <Row k="RSI 14" v={a.rsi?.toFixed(1) ?? "—"} tone={a.rsi != null && a.rsi < 30 ? "down" : a.rsi != null && a.rsi > 70 ? "up" : undefined} />
              <Row k="ATR 14" v={`${fmtP(a.atr, d)} (${a.atrPct?.toFixed(2)}%)`} />
            </div>
            <div>
              <Row k="MA20" v={`${fmtP(a.ma20, d)} · ${vs(a.ma20)}`} />
              <Row k="MA50" v={`${fmtP(a.ma50, d)} · ${vs(a.ma50)}`} />
              <Row k="MA200" v={`${fmtP(a.ma200, d)} · ${vs(a.ma200)}`} />
              <Row k="20-day range" v={`${fmtP(a.low20, d)} – ${fmtP(a.high20, d)}`} />
              <Row k="52-week range" v={`${fmtP(a.low52, d)} – ${fmtP(a.high52, d)}`} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {a.setups.length ? (
              a.setups.map((t) => (
                <Badge key={t.key} tone={setupTone(t.bias)}>
                  {t.label}
                </Badge>
              ))
            ) : (
              <span className="text-xs text-slate-500">No daily setup matched (breakout, flag, MA20 reclaim/loss, oversold/overbought).</span>
            )}
          </div>
          <p className="mt-2 text-[11px] text-slate-500">Includes today&apos;s live daily bar. A setup is a chart that matched a rule, not a prediction.</p>
        </>
      )}
    </Card>
  );
}

function ScannerTable({ rows, active, onPick }: { rows: ScanRow[]; active: string; onPick: (s: string) => void }) {
  return (
    <Card title="Scanner · daily setups across your watchlist" right={<span className="text-[11px] text-slate-500">refreshes every 60 s</span>}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-sm">
          <thead>
            <tr className="text-left text-[11px] tracking-wide text-slate-500 uppercase">
              <th className="py-1.5 font-medium">Symbol</th>
              <th className="font-medium text-right">Price</th>
              <th className="font-medium text-right">1d</th>
              <th className="font-medium text-right">5d</th>
              <th className="font-medium text-right">20d</th>
              <th className="font-medium text-right">RSI</th>
              <th className="font-medium text-right">ATR%</th>
              <th className="pl-4 font-medium">vs MA20/50/200</th>
              <th className="font-medium">Setups</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const a = r.analysis;
              const d = r.instrument?.decimals ?? 2;
              const mark = (m: number | null | undefined) => (m == null || !a ? "·" : a.price > m ? "▲" : "▼");
              return (
                <tr key={r.symbol} onClick={() => onPick(r.symbol)} className={`cursor-pointer border-t border-slate-800 hover:bg-slate-800/40 ${r.symbol === active ? "bg-sky-500/5" : ""}`}>
                  <td className="py-2">
                    <div className="font-medium text-slate-100">{labelFor(r.symbol, r)}</div>
                    <div className="text-[11px] text-slate-500">{r.symbol}</div>
                  </td>
                  {r.error || !a ? (
                    <td colSpan={8} className="text-xs text-red-400">
                      {r.error || "not enough daily data"}
                    </td>
                  ) : (
                    <>
                      <td className="text-right font-mono tabular-nums">{fmtP(r.price, d)}</td>
                      <td className={`text-right font-mono tabular-nums ${(a.change1d ?? 0) < 0 ? "text-red-400" : "text-emerald-400"}`}>{fmtPct(a.change1d)}</td>
                      <td className={`text-right font-mono tabular-nums ${(a.change5d ?? 0) < 0 ? "text-red-400" : "text-emerald-400"}`}>{fmtPct(a.change5d)}</td>
                      <td className={`text-right font-mono tabular-nums ${(a.change20d ?? 0) < 0 ? "text-red-400" : "text-emerald-400"}`}>{fmtPct(a.change20d)}</td>
                      <td className={`text-right font-mono tabular-nums ${a.rsi != null && a.rsi < 30 ? "text-red-400" : a.rsi != null && a.rsi > 70 ? "text-emerald-400" : ""}`}>{a.rsi?.toFixed(1)}</td>
                      <td className="text-right font-mono tabular-nums">{a.atrPct?.toFixed(2)}</td>
                      <td className="pl-4 font-mono tracking-widest">
                        {[a.ma20, a.ma50, a.ma200].map((m, i) => (
                          <span key={i} className={mark(m) === "▲" ? "text-emerald-400" : "text-red-400"}>
                            {mark(m)}
                          </span>
                        ))}
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {a.setups.length ? (
                            a.setups.map((t) => (
                              <Badge key={t.key} tone={setupTone(t.bias)}>
                                {t.label}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-xs text-slate-600">—</span>
                          )}
                        </div>
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
