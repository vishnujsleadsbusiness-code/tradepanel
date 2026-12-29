"use client";

import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  LineSeries,
  LineStyle,
  TickMarkType,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Logical,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode, type Ref } from "react";
import { atr, smaSeries } from "@/lib/indicators";
import { clock } from "@/lib/format";
import { computeSmc, mergeSmcOptions, SMC_DEFAULTS, type OBox, type OLine, type SmcOptions, type SmcPart, type SmcSettings } from "@/lib/smc";
import SmcSettingsDialog from "./SmcSettingsDialog";
import { TIMEFRAMES, tfById } from "@/lib/timeframes";
import type { Bar } from "@/lib/types";
import { useStored } from "./useStored";
import type { SmcSetup } from "@/lib/smcsetup";

/* ------------------------------------------------------------------ types */

export type ChartLine = { price: number; color: string; title: string; dashed?: boolean };
export type ChartMarker = {
  t: number;
  color: string;
  text: string;
  position: "aboveBar" | "belowBar" | "inBar";
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
};
export type ChartHandle = { tick: (price: number, t: number) => void };

type Pt = { t: number; p: number };
type DrawType = "trend" | "ray" | "hline" | "rect" | "fib" | "text" | "long" | "short";
// Long/short position: a = entry (start time, entry price), b = (end time, stop price), tp = target price.
type Drawing = { id: string; type: DrawType; a: Pt; b?: Pt; tp?: number; text?: string; color: string; status?: string; label?: string };
type DragMode = "move" | "a" | "b" | "tp" | "end";
type Drag = { id: string; mode: DragMode; start: Pt; orig: Drawing };
type FavPos = { fx: number; fy: number };
const isPos = (d: Drawing) => d.type === "long" || d.type === "short";
type Tool = "cursor" | DrawType | "measure";
type Ind = SmcSettings & { ma: boolean; orb: boolean };
type Vis = { all: boolean; smc: boolean; ma: boolean; orb: boolean };
type Series = { key: string; bars: Bar[]; source: string; note: string | null };
type Api = { chart: IChartApi; candle: ISeriesApi<"Candlestick"> };

const IND_DEFAULT: Ind = { killzones: true, structure: true, orderBlocks: true, fvg: false, levels: false, swing: 5, ma: false, orb: true };
const VIS_DEFAULT: Vis = { all: true, smc: true, ma: true, orb: true };
const SMC_PARTS: [SmcPart, string][] = [
  ["killzones", "Killzones"],
  ["structure", "BOS / CHoCH"],
  ["orderBlocks", "Order blocks"],
  ["fvg", "Fair value gaps"],
  ["levels", "PDH / PDL · Asia H/L"],
];
const TF_DEFAULT = ["15m"];
const NO_DRAWINGS: Drawing[] = [];
const NO_IDS: string[] = [];
const DRAW_NAMES: Record<DrawType, string> = { trend: "Trend line", ray: "Ray", hline: "Horizontal line", rect: "Rectangle", fib: "Fib retracement", text: "Text", long: "Long position", short: "Short position" };
const NO_LINES: ChartLine[] = [];
const NO_MARKERS: ChartMarker[] = [];
const COLORS: Record<DrawType, string> = { trend: "#60a5fa", ray: "#22d3ee", hline: "#f59e0b", rect: "#a78bfa", fib: "#38bdf8", text: "#e2e8f0", long: "#22c55e", short: "#ef4444" };
// Drawing tools, in toolbar order: [tool, icon, tooltip]
const TOOL_DEFS: [Exclude<Tool, "cursor">, string, string][] = [
  ["trend", "trend", "Trend line (2 clicks)"],
  ["ray", "ray", "Ray (2 clicks)"],
  ["hline", "hline", "Horizontal line (1 click)"],
  ["rect", "rect", "Rectangle (2 clicks)"],
  ["fib", "fib", "Fib retracement (2 clicks: start, end)"],
  ["long", "long", "Long position (1 click, then drag stop / target)"],
  ["short", "short", "Short position (1 click, then drag stop / target)"],
  ["text", "text", "Text (1 click)"],
  ["measure", "measure", "Measure (2 clicks)"],
];
const FAV_DEFAULT = ["trend", "hline", "fib", "long", "short"];
const FAVPOS_DEFAULT: FavPos = { fx: 0.6, fy: 0.012 };
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COLORS = ["#94a3b8", "#ef4444", "#f59e0b", "#22c55e", "#14b8a6", "#3b82f6", "#94a3b8"];

type Props = {
  symbol: string;
  title: string;
  decimals: number;
  pip?: number;
  tz: string;
  streaming: boolean;
  bid?: number | null;
  ask?: number | null;
  orbLines?: ChartLine[];
  orbMarkers?: ChartMarker[];
  handleRef?: Ref<ChartHandle>;
  setup?: SmcSetup | null; // SMC trade setup drawn as a long/short position box
};

/* ------------------------------------------------------------------ icons */

const ICONS: Record<string, ReactNode> = {
  cursor: <path d="M12 3v18M3 12h18" />,
  trend: <path d="M4 20 20 4M4 20h.01M20 4h.01" />,
  ray: <path d="M4 18 20 6m0 0-4 .5M20 6l-.5 4" />,
  hline: <path d="M3 12h18M7 12h.01M17 12h.01" />,
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  fib: <path d="M3 5h18M3 9.5h18M3 13h18M3 16.5h18M3 20h18" />,
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  measure: <path d="M4 16 16 4l4 4L8 20zM8 12l2 2M11 9l2 2M14 6l2 2" />,
  magnet: <path d="M6 3v8a6 6 0 0 0 12 0V3h-4v8a2 2 0 0 1-4 0V3zM6 7h4M14 7h4" />,
  lock: <path d="M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3" />,
  eye: <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />,
  eyeOff: <path d="M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.2 3.8M6.6 6.6C3.7 8.4 2 12 2 12s3.5 6 10 6c1.8 0 3.3-.4 4.6-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2" />,
  gear: (
    <>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  chevDown: <path d="m6 9 6 6 6-6" />,
  chevRight: <path d="m9 6 6 6-6 6" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  shrink: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
  long: <path d="M4 4h16v16H4zM4 13h16M12 10V6m-2.5 2.5L12 6l2.5 2.5" />,
  short: <path d="M4 4h16v16H4zM4 11h16M12 14v4m-2.5-2.5L12 18l2.5-2.5" />,
  star: <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.5 2.9 1-6.1-4.4-4.3 6.1-.9z" />,
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth={3} />,
  layers: <path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5" />,
};

function Icon({ name, className = "h-[18px] w-[18px]" }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={className}>
      {ICONS[name]}
    </svg>
  );
}

function ToolBtn({ name, title, active, onClick, fav, onFav }: { name: string; title: string; active?: boolean; onClick: () => void; fav?: boolean; onFav?: () => void }) {
  const btn = (
    <button
      title={title}
      onClick={onClick}
      className={`grid h-9 w-9 place-items-center rounded-md transition ${active ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40" : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"}`}
    >
      <Icon name={name} />
    </button>
  );
  if (!onFav) return btn;
  return (
    <div className="group relative">
      {btn}
      <button
        onClick={onFav}
        title={fav ? "Remove from favourites" : "Add to favourites"}
        className={`absolute -top-0.5 -right-1 grid h-4 w-4 place-items-center rounded-full ${fav ? "text-amber-400" : "text-slate-500 opacity-0 group-hover:opacity-100 hover:text-amber-300"}`}
      >
        <Icon name="star" className={`h-3 w-3 ${fav ? "fill-amber-400" : ""}`} />
      </button>
    </div>
  );
}

function LegendRow({ label, sub, visible, dim, indent, hideLabel, onEye, onGear, open, onOpen }: { label: string; sub?: string; visible: boolean; dim?: boolean; indent?: boolean; hideLabel?: boolean; onEye: () => void; onGear?: () => void; open?: boolean; onOpen?: () => void }) {
  return (
    <div className={`group flex h-6 items-center gap-1 rounded border border-transparent px-1.5 hover:border-slate-700 hover:bg-slate-900/80 ${indent ? "ml-4" : ""}`}>
      {onOpen && (
        <button onClick={onOpen} title={open ? "Hide parts" : "Show parts"} className="text-slate-500 hover:text-slate-200">
          <Icon name={open ? "chevDown" : "chevRight"} className="h-3.5 w-3.5" />
        </button>
      )}
      {!hideLabel && <span className={`${visible ? "text-slate-200" : "text-slate-500 line-through decoration-slate-600"} ${dim ? "opacity-60" : ""}`}>{label}</span>}
      {sub && !hideLabel && <span className="text-slate-500">{sub}</span>}
      <button onClick={onEye} title={visible ? `Hide ${label}` : `Show ${label}`} className={`ml-1 grid h-5 w-5 place-items-center rounded hover:bg-slate-700 ${visible ? "text-slate-400 hover:text-slate-100" : "text-amber-400"}`}>
        <Icon name={visible ? "eye" : "eyeOff"} className="h-3.5 w-3.5" />
      </button>
      {onGear && (
        <button onClick={onGear} title={`${label} settings`} className="grid h-5 w-5 place-items-center rounded text-slate-400 hover:bg-slate-700 hover:text-slate-100">
          <Icon name="gear" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

const fmtCountdown = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
};

/* ------------------------------------------------------------------ component */

export default function TradingChart({ symbol, title, decimals: d, pip, tz, streaming, bid, ask, orbLines = NO_LINES, orbMarkers = NO_MARKERS, handleRef, setup = null }: Props) {
  const [tfArr, setTfArr] = useStored<string[]>("tw.tf", TF_DEFAULT);
  const tf = tfById(tfArr[0]);
  const step = tf.sec;
  const [ind, setInd] = useStored<Ind>("tw.ind2", IND_DEFAULT);
  const [drawings, setDrawings] = useStored<Drawing[]>(`tw.draw.${symbol}`, NO_DRAWINGS);
  const [vis, setVis] = useStored<Vis>("tw.vis", VIS_DEFAULT);
  const [smcStored, setSmcStored] = useStored<SmcOptions>("tw.smc", SMC_DEFAULTS);
  const opts = useMemo(() => mergeSmcOptions(smcStored), [smcStored]);
  const [deletedIds, setDeletedIds] = useStored<string[]>(`tw.smcdel.${symbol}`, NO_IDS);
  const [dlg, setDlg] = useState(false);
  const [favs, setFavs] = useStored<string[]>("tw.fav", FAV_DEFAULT);
  const [favBar, setFavBar] = useStored<boolean>("tw.favbar", true);
  const [favPos, setFavPos] = useStored<FavPos>("tw.favpos", FAVPOS_DEFAULT);
  const [favDrag, setFavDrag] = useState<FavPos | null>(null);
  const favRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dragDr, setDragDr] = useState<Drawing | null>(null);
  const [legendOpen, setLegendOpen] = useState(true);
  const [smcOpen, setSmcOpen] = useState(false);
  // What is actually drawn: the indicator is switched on AND not hidden by an eye.
  const smcOn = vis.all && vis.smc;
  const maOn = ind.ma && vis.all && vis.ma;
  const orbOn = ind.orb && vis.all && vis.orb;
  const smcEff = useMemo<SmcSettings>(() => {
    const on = (p: SmcPart) => ind[p] && smcOn && opts.vis[p].includes(tf.id);
    return { ...ind, killzones: on("killzones"), structure: on("structure"), orderBlocks: on("orderBlocks"), fvg: on("fvg"), levels: on("levels") };
  }, [ind, smcOn, opts.vis, tf.id]);

  const [series, setSeries] = useState<Series | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [api, setApi] = useState<Api | null>(null);
  const [view, setView] = useState({ w: 0, h: 0, sw: 0, v: 0 });
  const [tool, setTool] = useState<Tool>("cursor");
  const [pending, setPending] = useState<Pt | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const [measure, setMeasure] = useState<{ a: Pt; b: Pt; done: boolean } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [magnet, setMagnet] = useState(true);
  const [locked, setLocked] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [fs, setFs] = useState<"off" | "native" | "css">("off");
  const [menu, setMenu] = useState(false);
  const [legendBar, setLegendBar] = useState<Bar | null>(null);
  const [liveBar, setLiveBar] = useState<Bar | null>(null);
  const [nowSec, setNowSec] = useState(0);

  const wrapRef = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const live = useRef<Bar | null>(null);
  const stepRef = useRef(step);
  const fittedKey = useRef("");
  const maRefs = useRef<ISeriesApi<"Line">[]>([]);
  const priceLines = useRef<IPriceLine[]>([]);
  const markersApi = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const key = `${symbol}|${tf.id}`;
  const bars = useMemo(() => (series && series.key === key ? series.bars : []), [series, key]);

  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  /* ---------------- clock */
  useEffect(() => {
    const t = () => setNowSec(Date.now() / 1000);
    const id = setInterval(t, 1000);
    const first = setTimeout(t, 0);
    return () => {
      clearInterval(id);
      clearTimeout(first);
    };
  }, []);

  /* ---------------- data */
  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const load = async () => {
      try {
        const r = await fetch(`/api/bars?symbol=${encodeURIComponent(symbol)}&tf=${tf.id}`, { signal: ctrl.signal, cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (!r.ok) return setErr(j.error || `HTTP ${r.status}`);
        setErr(null);
        setSeries({ key: `${symbol}|${tf.id}`, bars: j.bars, source: j.source, note: j.note });
      } catch (e) {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) setErr(String(e));
      }
    };
    load();
    const id = setInterval(load, tf.sec <= 900 ? 20_000 : 60_000);
    return () => {
      alive = false;
      clearInterval(id);
      ctrl.abort();
    };
  }, [symbol, tf.id, tf.sec]);

  /* ---------------- chart */
  useEffect(() => {
    if (!el.current) return;
    const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", o);
    const tick = { format: (x: Date) => clock(x, tz) };
    const day = fmt({ timeZone: tz, day: "2-digit", month: "short" });
    const dayUtc = fmt({ timeZone: "UTC", day: "2-digit", month: "short" });
    const month = fmt({ timeZone: "UTC", month: "short", year: "2-digit" });
    const fullDate = fmt({ timeZone: tz, weekday: "short", day: "2-digit", month: "short", year: "2-digit" });
    const full = { format: (x: Date) => `${fullDate.format(x)}, ${clock(x, tz)}` };
    const fullDay = fmt({ timeZone: "UTC", weekday: "short", day: "2-digit", month: "short", year: "numeric" });
    const toDate = (t: Time) => new Date((t as number) * 1000);
    const daily = () => stepRef.current >= 86400;
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#94a3b8", fontSize: 11 },
      grid: { vertLines: { color: "#152033" }, horzLines: { color: "#152033" } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#283548" },
      timeScale: {
        borderColor: "#283548",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 12,
        tickMarkFormatter: (t: Time, type: TickMarkType) =>
          type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds
            ? tick.format(toDate(t))
            : type === TickMarkType.DayOfMonth
              ? (daily() ? dayUtc : day).format(toDate(t))
              : month.format(toDate(t)),
      },
      localization: { timeFormatter: (t: Time) => (daily() ? fullDay : full).format(toDate(t)), priceFormatter: (p: number) => p.toFixed(d) },
    });
    const candle = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
      priceFormat: { type: "price", precision: d, minMove: 1 / 10 ** d },
    });
    markersApi.current = createSeriesMarkers(candle, []);
    chart.subscribeCrosshairMove((param) => {
      const sd = param.seriesData.get(candle) as CandlestickData<Time> | undefined;
      if (sd && "open" in sd && param.time !== undefined) setLegendBar({ t: param.time as number, o: sd.open, h: sd.high, l: sd.low, c: sd.close, v: 0 });
      else setLegendBar(null);
    });
    const raf = requestAnimationFrame(() => setApi({ chart, candle }));
    fittedKey.current = "";
    return () => {
      cancelAnimationFrame(raf);
      chart.remove();
      maRefs.current = [];
      priceLines.current = [];
      markersApi.current = null;
      setApi(null);
    };
  }, [tz, d]);

  // Redraw the overlay whenever the view moves (pan, zoom, autoscale, resize).
  useEffect(() => {
    if (!api) return;
    let raf = 0;
    let sig = "";
    const loop = () => {
      const ts = api.chart.timeScale();
      const r = ts.getVisibleLogicalRange();
      const box = el.current;
      if (box) {
        const w = ts.width();
        const h = Math.max(0, box.clientHeight - ts.height());
        const sw = api.chart.priceScale("right").width();
        const y1 = api.candle.coordinateToPrice(10);
        const y2 = api.candle.coordinateToPrice(h - 10);
        const s = `${r?.from.toFixed(2)}|${r?.to.toFixed(2)}|${w}|${h}|${sw}|${y1}|${y2}`;
        if (s !== sig) {
          sig = s;
          setView((v) => ({ w, h, sw, v: v.v + 1 }));
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [api]);

  useEffect(() => {
    api?.chart.applyOptions({ timeScale: { timeVisible: step < 86400 } });
  }, [api, step]);

  /* ---------------- candles */
  useEffect(() => {
    if (!api || !bars.length) return;
    api.candle.setData(bars.map((b) => ({ time: b.t as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));
    const last = bars[bars.length - 1];
    const prev = live.current;
    let next: Bar = { ...last };
    if (prev && prev.t === last.t) next = { ...last, h: Math.max(last.h, prev.h), l: Math.min(last.l, prev.l), c: prev.c };
    else if (prev && prev.t > last.t && prev.t - last.t <= step) next = prev;
    live.current = next;
    if (next.t !== last.t || next.c !== last.c || next.h !== last.h || next.l !== last.l)
      api.candle.update({ time: next.t as UTCTimestamp, open: next.o, high: next.h, low: next.l, close: next.c });
    const id = setTimeout(() => setLiveBar(next), 0);
    if (fittedKey.current !== key) {
      fittedKey.current = key;
      api.chart.timeScale().setVisibleLogicalRange({ from: bars.length - 170, to: bars.length + 10 });
    }
    return () => clearTimeout(id);
  }, [api, bars, key, step]);

  // Live tick: move only the last candle, or open a new one when the timeframe bucket rolls over.
  useImperativeHandle(
    handleRef,
    () => ({
      tick(price: number, t: number) {
        const last = live.current;
        if (!api || !last || !(price > 0)) return;
        const st = stepRef.current;
        const bucket = t - (t % st);
        if (bucket < last.t) return;
        const bar: Bar =
          bucket === last.t
            ? { ...last, h: Math.max(last.h, price), l: Math.min(last.l, price), c: price }
            : { t: bucket, o: last.c, h: Math.max(last.c, price), l: Math.min(last.c, price), c: price, v: 0 };
        live.current = bar;
        api.candle.update({ time: bar.t as UTCTimestamp, open: bar.o, high: bar.h, low: bar.l, close: bar.c });
        if (!liveTimer.current)
          liveTimer.current = setTimeout(() => {
            liveTimer.current = null;
            setLiveBar(live.current);
          }, 200);
      },
    }),
    [api],
  );

  /* ---------------- indicators */
  const smcAll = useMemo(() => computeSmc(bars, step, smcEff, opts), [bars, step, smcEff, opts]);
  // Boxes / lines the user deleted from the chart stay deleted (per symbol) until restored.
  const smc = useMemo(() => {
    if (!deletedIds.length) return smcAll;
    const gone = new Set(deletedIds);
    return { ...smcAll, boxes: smcAll.boxes.filter((b) => !gone.has(b.id)), lines: smcAll.lines.filter((l) => !gone.has(l.id)) };
  }, [smcAll, deletedIds]);

  useEffect(() => {
    if (!api) return;
    for (const s of maRefs.current) api.chart.removeSeries(s);
    maRefs.current = [];
    if (!maOn || !bars.length) return;
    maRefs.current = (
      [
        [20, "#f59e0b"],
        [50, "#38bdf8"],
        [200, "#a78bfa"],
      ] as const
    ).map(([n, color]) => {
      const s = api.chart.addSeries(LineSeries, { color, lineWidth: 1, title: `MA${n}`, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      s.setData(smaSeries(bars, n).map((p) => ({ time: p.t as UTCTimestamp, value: p.v })));
      return s;
    });
  }, [api, bars, maOn]);

  useEffect(() => {
    if (!api) return;
    for (const l of priceLines.current) api.candle.removePriceLine(l);
    const all = [...(orbOn ? orbLines : []), ...smc.levels.map((l) => ({ price: l.price, color: l.color, title: l.title, dashed: true }))];
    priceLines.current = all.map((l) =>
      api.candle.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true, title: l.title }),
    );
  }, [api, orbLines, smc.levels, orbOn]);

  useEffect(() => {
    if (!markersApi.current) return;
    const snap = (t: number) => {
      let lo = 0, hi = bars.length - 1, ans = -1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (bars[m].t <= t) {
          ans = m;
          lo = m + 1;
        } else hi = m - 1;
      }
      return ans >= 0 ? bars[ans].t : null;
    };
    const ms: SeriesMarker<Time>[] = [];
    if (orbOn)
      for (const m of orbMarkers) {
        const t = snap(m.t);
        if (t !== null) ms.push({ time: t as UTCTimestamp, position: m.position, color: m.color, shape: m.shape, text: m.text });
      }
    ms.sort((a, b) => (a.time as number) - (b.time as number));
    markersApi.current.setMarkers(ms);
  }, [api, bars, orbMarkers, orbOn]);

  /* ---------------- fullscreen (phones: turn to landscape) */
  const [phone, setPhone] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [rotateHint, setRotateHint] = useState(true);
  useEffect(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const port = window.matchMedia("(orientation: portrait)");
    const sync = () => {
      setPhone(coarse.matches && Math.min(window.screen.width, window.screen.height) < 600);
      setPortrait(port.matches);
    };
    sync();
    port.addEventListener("change", sync);
    return () => port.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    const on = () => {
      if (!document.fullscreenElement) setFs((f) => (f === "native" ? "off" : f));
    };
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  type Lockable = ScreenOrientation & { lock?: (o: "landscape") => Promise<void> };
  const toggleFs = async () => {
    if (fs !== "off") {
      try {
        window.screen.orientation?.unlock?.();
      } catch {}
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      setFs("off");
      return;
    }
    const node = wrapRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    try {
      if (node?.requestFullscreen) await node.requestFullscreen();
      else if (node?.webkitRequestFullscreen) await node.webkitRequestFullscreen();
      else throw new Error("no fullscreen");
      setFs("native");
    } catch {
      setFs("css"); // iPhone Safari: no element full screen, so cover the page instead
    }
    // Phones: turn the chart to landscape. Android allows this once in full screen; iPhone does not,
    // so there a hint asks to turn the phone sideways (the chart then fills the landscape screen).
    setRotateHint(true);
    try {
      await (window.screen.orientation as Lockable | undefined)?.lock?.("landscape");
    } catch {}
  };

  /** Delete a drawing, or an indicator box/line (id "smc:…"). */
  const removeItem = (id: string) => {
    if (id.startsWith("smc:")) {
      const sid = id.slice(4);
      setDeletedIds((all) => (all.includes(sid) ? all : [...all, sid].slice(-500)));
    } else setDrawings((all) => all.filter((x) => x.id !== id));
  };

  /* ---------------- keyboard */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        setPending(null);
        setMeasure(null);
        setTool("cursor");
        setSelected(null);
        setFs((f) => (f === "css" ? "off" : f));
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected && !locked) {
        removeItem(selected);
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });


  /* ---------------- coordinates: (time, price) <-> pixels, any zoom, past or future */
  const n = bars.length;
  const idxOf = (t: number): number => {
    if (!n) return 0;
    if (t <= bars[0].t) return (t - bars[0].t) / step;
    if (t >= bars[n - 1].t) return n - 1 + (t - bars[n - 1].t) / step;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (bars[m].t <= t) lo = m;
      else hi = m;
    }
    return lo + (t - bars[lo].t) / (bars[hi].t - bars[lo].t);
  };
  const timeOf = (i: number): number => {
    if (!n) return 0;
    if (i <= 0) return bars[0].t + i * step;
    if (i >= n - 1) return bars[n - 1].t + (i - (n - 1)) * step;
    const lo = Math.floor(i);
    return bars[lo].t + (i - lo) * (bars[lo + 1].t - bars[lo].t);
  };
  // logicalToCoordinate() only maps whole bar indexes (it returns 0 for a fractional one),
  // so interpolate between the two neighbouring bars.
  const X = (t: number): number | null => {
    if (!api) return null;
    const ts = api.chart.timeScale();
    const i = idxOf(t), f = Math.floor(i);
    const c0 = ts.logicalToCoordinate(f as Logical);
    if (c0 === null || i === f) return c0;
    const c1 = ts.logicalToCoordinate((f + 1) as Logical);
    return c1 === null ? c0 : c0 + (i - f) * (c1 - c0);
  };
  const Y = (p: number) => (api ? api.candle.priceToCoordinate(p) : null);

  const pointFrom = (e: RPointerEvent<SVGSVGElement>): Pt | null => pointAt(e.clientX, e.clientY, magnet);
  const pointAt = (clientX: number, clientY: number, snap: boolean): Pt | null => {
    if (!api || !svgRef.current || !n) return null;
    const r = svgRef.current.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    const logical = api.chart.timeScale().coordinateToLogical(x);
    const price = api.candle.coordinateToPrice(y);
    if (logical === null || price === null) return null;
    let pt: Pt = { t: timeOf(logical), p: price };
    if (snap) {
      const i = Math.round(logical);
      const b = bars[i];
      if (b) {
        const best = [b.o, b.h, b.l, b.c].map((p) => ({ p, dy: Math.abs((Y(p) ?? 1e9) - y) })).sort((a, z) => a.dy - z.dy)[0];
        pt = { t: b.t, p: best.dy < 26 ? best.p : price };
      }
    }
    return pt;
  };

  /* ---------------- drawing interaction */
  const add = (dr: Omit<Drawing, "id" | "color">) => {
    setDrawings((all) => [...all, { ...dr, id: `${Date.now()}-${Math.round(Math.random() * 1e6)}`, color: COLORS[dr.type] }]);
    setHidden(false);
  };
  /** A long/short position placed at pt: stop 1.5 ATR away, target 2R, 25 bars wide. */
  const makePosition = (type: "long" | "short", pt: Pt): Omit<Drawing, "id" | "color"> => {
    const dist = (atr(bars.slice(-200)) ?? 0) * 1.5 || pt.p * 0.002;
    const sgn = type === "long" ? 1 : -1;
    return { type, a: pt, b: { t: timeOf(idxOf(pt.t) + 25), p: pt.p - sgn * dist }, tp: pt.p + sgn * 2 * dist };
  };
  const onDown = (e: RPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || tool === "cursor") return;
    const pt = pointFrom(e);
    if (!pt) return;
    if (tool === "long" || tool === "short") {
      const id = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
      setDrawings((all) => [...all, { ...makePosition(tool, pt), id, color: COLORS[tool] }]);
      setHidden(false);
      setTool("cursor");
      setSelected(id);
      return;
    }
    if (tool === "measure") {
      setMeasure((m) => (!m || m.done ? { a: pt, b: pt, done: false } : { ...m, b: pt, done: true }));
      return;
    }
    if (tool === "hline") {
      add({ type: "hline", a: pt });
      setTool("cursor");
      return;
    }
    if (tool === "text") {
      const text = window.prompt("Text for the chart:");
      if (text) add({ type: "text", a: pt, text });
      setTool("cursor");
      return;
    }
    if (!pending) setPending(pt);
    else {
      add({ type: tool, a: pending, b: pt });
      setPending(null);
      setTool("cursor");
    }
  };
  const onMove = (e: RPointerEvent<SVGSVGElement>) => {
    if (tool === "cursor") return;
    const pt = pointFrom(e);
    setHover(pt);
    if (pt && measure && !measure.done) setMeasure({ ...measure, b: pt });
  };
  /* ---------------- dragging drawings (move the whole thing, or one handle) */
  const shiftT = (t: number, di: number) => timeOf(idxOf(t) + di);
  const applyDrag = (g: Drag, pt: Pt): Drawing => {
    const o = g.orig;
    switch (g.mode) {
      case "move": {
        const di = idxOf(pt.t) - idxOf(g.start.t), dp = pt.p - g.start.p;
        return { ...o, a: { t: shiftT(o.a.t, di), p: o.a.p + dp }, b: o.b && { t: shiftT(o.b.t, di), p: o.b.p + dp }, tp: o.tp === undefined ? undefined : o.tp + dp };
      }
      case "a":
        return { ...o, a: pt };
      case "b":
        return isPos(o) && o.b ? { ...o, b: { t: o.b.t, p: pt.p } } : { ...o, b: pt };
      case "tp":
        return { ...o, tp: pt.p };
      case "end":
        return o.b ? { ...o, b: { t: Math.max(pt.t, o.a.t + step), p: o.b.p } } : o;
    }
  };
  useEffect(() => {
    if (!drag) return;
    const mv = (e: PointerEvent) => {
      const pt = pointAt(e.clientX, e.clientY, drag.mode !== "move" && magnet);
      if (pt) setDragDr(applyDrag(drag, pt));
    };
    const up = () => {
      if (dragDr) setDrawings((all) => all.map((x) => (x.id === dragDr.id ? dragDr : x)));
      setDrag(null);
      setDragDr(null);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
    };
  });

  const pickTool = (t: Tool) => {
    setTool((cur) => (cur === t ? "cursor" : t));
    setPending(null);
    setMeasure(null);
    setSelected(null);
  };

  /* ---------------- overlay rendering */
  const W = view.w, H = view.h;
  const renderBox = (b: OBox, k: string) => {
    const x1 = X(b.t1), x2 = b.t2 === null ? W : X(b.t2), y1 = Y(b.p1), y2 = Y(b.p2);
    if (x1 === null || x2 === null || y1 === null || y2 === null) return null;
    const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.max(1, Math.abs(x2 - x1)), h = Math.max(1, Math.abs(y2 - y1));
    if (x > W || x + w < 0) return null;
    const sid = `smc:${b.id}`, isSel = selected === sid;
    const pick = { onPointerDown: sel(sid), onContextMenu: del(sid), style: { pointerEvents: (hit ? "stroke" : "none") as "stroke" | "none", cursor: "pointer" } };
    return (
      <g key={k}>
        <rect x={x} y={y} width={w} height={h} fill={b.fill} stroke={isSel ? "#f8fafc" : b.stroke} strokeWidth={isSel ? 2 : 1} strokeDasharray={b.dashed ? "4 3" : undefined} />
        <rect x={x} y={y} width={w} height={h} fill="none" stroke="transparent" strokeWidth={8} {...pick} />
        {b.label && w > 36 && (
          <text x={x + 4} y={y + 11} fill={b.stroke} fontSize={10} fontWeight={600} {...pick} style={{ ...pick.style, pointerEvents: hit ? "all" : "none" }}>
            {b.label}
          </text>
        )}
      </g>
    );
  };
  const renderSmcLine = (l: OLine, k: string) => {
    const x1 = X(l.t1), x2 = X(l.t2), y = Y(l.p1);
    if (x1 === null || x2 === null || y === null) return null;
    const sid = `smc:${l.id}`, isSel = selected === sid;
    const pick = { onPointerDown: sel(sid), onContextMenu: del(sid), style: { pointerEvents: (hit ? "stroke" : "none") as "stroke" | "none", cursor: "pointer" } };
    return (
      <g key={k}>
        <line x1={x1} x2={x2} y1={y} y2={y} stroke={l.color} strokeWidth={isSel ? 2.5 : 1} strokeDasharray={l.dashed ? "4 3" : undefined} />
        <line x1={x1} x2={x2} y1={y} y2={y} stroke="transparent" strokeWidth={8} {...pick} />
        {l.label && (
          <text x={(x1 + x2) / 2} y={l.labelPos === "below" ? y + 12 : y - 4} fill={l.color} fontSize={10} fontWeight={600} textAnchor="middle" {...pick} style={{ ...pick.style, pointerEvents: hit ? "all" : "none" }}>
            {l.label}
          </text>
        )}
      </g>
    );
  };

  const hit = tool === "cursor" && !locked;
  const sel = (id: string) => (e: React.PointerEvent) => {
    if (!hit) return;
    e.stopPropagation();
    setSelected(id);
  };
  /** Press on a drawing: select it and start dragging (whole drawing or one handle). */
  const grab = (id: string, mode: DragMode) => (e: React.PointerEvent) => {
    if (!hit || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setSelected(id);
    const dr = drawings.find((x) => x.id === id);
    const pt = pointAt(e.clientX, e.clientY, false);
    if (dr && pt) setDrag({ id, mode, start: pt, orig: dr });
  };
  const del = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    if (locked) return;
    removeItem(id);
    if (selected === id) setSelected(null);
  };
  // What is selected, for the floating delete bar.
  const selInfo = (() => {
    if (!selected) return null;
    if (selected.startsWith("smc:")) {
      const id = selected.slice(4);
      const it = smc.boxes.find((b) => b.id === id) ?? smc.lines.find((l) => l.id === id);
      return it ? { name: it.kind, smc: true } : null;
    }
    const dr = drawings.find((x) => x.id === selected);
    return dr ? { name: DRAW_NAMES[dr.type], smc: false } : null;
  })();

  /** How a long/short position has played out on the bars so far. */
  const outcome = (dr: Drawing): "waiting" | "open" | "target" | "stop" => {
    if (!dr.b || dr.tp === undefined) return "waiting";
    const long = dr.type === "long";
    let entered = false;
    for (let i = Math.max(0, Math.floor(idxOf(dr.a.t))); i < n; i++) {
      const b = bars[i];
      if (b.t < dr.a.t) continue;
      if (b.t > dr.b.t) break;
      if (!entered) {
        if (b.l <= dr.a.p && b.h >= dr.a.p) entered = true;
        else continue;
      }
      if (long ? b.l <= dr.b.p : b.h >= dr.b.p) return "stop";
      if (long ? b.h >= dr.tp : b.l <= dr.tp) return "target";
    }
    return entered ? "open" : "waiting";
  };
  const fmtMove = (v: number, ref: number) => `${v.toFixed(d)} (${((v / ref) * 100).toFixed(2)}%)${pip ? ` ${(v / pip).toFixed(1)} pips` : ""}`;

  const renderDrawing = (dr: Drawing, preview = false) => {
    const isSel = selected === dr.id;
    const sw = isSel ? 2 : 1.4;
    const ax = X(dr.a.t), ay = Y(dr.a.p);
    if (ax === null || ay === null) return null;
    const bx = dr.b ? X(dr.b.t) : null, by = dr.b ? Y(dr.b.p) : null;
    const live = hit && !preview;
    const common = { onPointerDown: grab(dr.id, "move"), onContextMenu: del(dr.id), style: { pointerEvents: (live ? "stroke" : "none") as "stroke" | "none", cursor: "move" } };
    const handle = (x: number, y: number, mode: DragMode, cursor = "grab", square = false) =>
      square ? (
        <rect key={mode} x={x - 4} y={y - 4} width={8} height={8} fill="#0b1220" stroke={dr.color} strokeWidth={1.5} onPointerDown={grab(dr.id, mode)} style={{ pointerEvents: live ? "all" : "none", cursor }} />
      ) : (
        <circle key={mode} cx={x} cy={y} r={5} fill="#0b1220" stroke={dr.color} strokeWidth={1.5} onPointerDown={grab(dr.id, mode)} style={{ pointerEvents: live ? "all" : "none", cursor }} />
      );
    const handles = isSel ? (
      <>
        {handle(ax, ay, "a")}
        {bx !== null && by !== null && handle(bx, by, "b")}
      </>
    ) : null;
    switch (dr.type) {
      case "hline":
        return (
          <g key={dr.id}>
            <line x1={0} x2={W} y1={ay} y2={ay} stroke={dr.color} strokeWidth={sw} />
            <line x1={0} x2={W} y1={ay} y2={ay} stroke="transparent" strokeWidth={10} {...common} style={{ ...common.style, cursor: "ns-resize" }} />
            <text x={W - 6} y={ay - 4} fill={dr.color} fontSize={10} textAnchor="end">
              {dr.a.p.toFixed(d)}
            </text>
          </g>
        );
      case "text":
        return (
          <g key={dr.id}>
            <text x={ax} y={ay} fill={dr.color} fontSize={13} fontWeight={600} stroke={isSel ? "#38bdf8" : "none"} strokeWidth={0.4} {...common} style={{ ...common.style, pointerEvents: live ? "all" : "none" }}>
              {dr.text}
            </text>
          </g>
        );
      case "trend":
      case "ray": {
        if (bx === null || by === null) return null;
        let ex: number = bx, ey: number = by;
        if (dr.type === "ray" && bx !== ax) {
          ex = bx > ax ? W : 0;
          ey = ay + ((by - ay) * (ex - ax)) / (bx - ax);
        }
        return (
          <g key={dr.id}>
            <line x1={ax} y1={ay} x2={ex} y2={ey} stroke={dr.color} strokeWidth={sw} />
            <line x1={ax} y1={ay} x2={ex} y2={ey} stroke="transparent" strokeWidth={10} {...common} />
            {handles}
          </g>
        );
      }
      case "rect": {
        if (bx === null || by === null) return null;
        const x = Math.min(ax, bx), y = Math.min(ay, by), w = Math.abs(bx - ax), h = Math.abs(by - ay);
        return (
          <g key={dr.id}>
            <rect x={x} y={y} width={w} height={h} fill="rgba(167,139,250,0.12)" stroke={dr.color} strokeWidth={sw} />
            <rect x={x} y={y} width={w} height={h} fill="none" stroke="transparent" strokeWidth={10} {...common} />
            {handles}
          </g>
        );
      }
      case "fib": {
        if (bx === null || by === null || !dr.b) return null;
        const x1 = Math.min(ax, bx), x2 = Math.max(ax, bx, x1 + 40);
        const b = dr.b;
        return (
          <g key={dr.id}>
            <line x1={ax} y1={ay} x2={bx} y2={by} stroke="#64748b" strokeWidth={1} strokeDasharray="3 3" />
            {FIB.map((lv, i) => {
              const price = b.p + (dr.a.p - b.p) * lv;
              const y = Y(price);
              if (y === null) return null;
              return (
                <g key={lv}>
                  <line x1={x1} x2={x2} y1={y} y2={y} stroke={FIB_COLORS[i]} strokeWidth={isSel ? 1.6 : 1} />
                  <line x1={x1} x2={x2} y1={y} y2={y} stroke="transparent" strokeWidth={8} {...common} />
                  <text x={x1 - 4} y={y + 3} fill={FIB_COLORS[i]} fontSize={10} textAnchor="end">
                    {lv} ({price.toFixed(d)})
                  </text>
                </g>
              );
            })}
            {handles}
          </g>
        );
      }
      case "long":
      case "short": {
        if (bx === null || by === null || !dr.b || dr.tp === undefined) return null;
        const yT = Y(dr.tp);
        if (yT === null) return null;
        const x1 = ax, x2 = Math.max(bx, ax + 12), w = x2 - x1, cx = (x1 + x2) / 2;
        const entry = dr.a.p, stop = dr.b.p, tp = dr.tp;
        const risk = Math.abs(entry - stop), reward = Math.abs(tp - entry);
        const rr = risk > 0 ? reward / risk : 0;
        const res = outcome(dr);
        const status = dr.status ?? { waiting: "waiting for entry", open: "open", target: "target hit ✓", stop: "stop hit ✗" }[res];
        const tAbove = yT < ay;
        const zone = { ...common, style: { pointerEvents: (live ? "all" : "none") as "all" | "none", cursor: "move" } };
        const tag = (x0: number, y: number, text: string, bg: string) => {
          const tw = text.length * 6 + 12;
          const x = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, x0)); // keep labels on screen
          return (
            <g style={{ pointerEvents: "none" }}>
              <rect x={x - tw / 2} y={y - 9} width={tw} height={17} rx={3} fill={bg} />
              <text x={x} y={y + 3} fill="#fff" fontSize={10.5} fontWeight={600} textAnchor="middle">
                {text}
              </text>
            </g>
          );
        };
        const showTags = isSel || preview || w > 70;
        return (
          <g key={dr.id}>
            <rect x={x1} y={Math.min(ay, yT)} width={w} height={Math.max(1, Math.abs(yT - ay))} fill={res === "target" ? "rgba(34,197,94,0.32)" : "rgba(34,197,94,0.18)"} stroke={isSel ? "#22c55e" : "none"} {...zone} />
            <rect x={x1} y={Math.min(ay, by)} width={w} height={Math.max(1, Math.abs(by - ay))} fill={res === "stop" ? "rgba(239,68,68,0.32)" : "rgba(239,68,68,0.18)"} stroke={isSel ? "#ef4444" : "none"} {...zone} />
            <line x1={x1} x2={x2} y1={ay} y2={ay} stroke="#cbd5e1" strokeWidth={1.2} style={{ pointerEvents: "none" }} />
            {showTags && (
              <>
                {tag(cx, tAbove ? yT - 12 : yT + 12, `Target: ${tp.toFixed(d)}  ${fmtMove(reward, entry)}`, "#16a34a")}
                {tag(cx, tAbove ? by + 12 : by - 12, `Stop: ${stop.toFixed(d)}  ${fmtMove(risk, entry)}`, "#dc2626")}
                {tag(cx, ay, `${dr.label ?? (dr.type === "long" ? "Long" : "Short")} ${entry.toFixed(d)} · R:R ${rr.toFixed(2)} · ${status}`, "#334155")}
              </>
            )}
            {isSel && (
              <>
                {handle(x1, ay, "a", "move")}
                {handle(x1, yT, "tp", "ns-resize", true)}
                {handle(x1, by, "b", "ns-resize", true)}
                {handle(x2, ay, "end", "ew-resize", true)}
              </>
            )}
          </g>
        );
      }
    }
  };

  const renderMeasure = () => {
    if (!measure) return null;
    const ax = X(measure.a.t), ay = Y(measure.a.p), bx = X(measure.b.t), by = Y(measure.b.p);
    if (ax === null || ay === null || bx === null || by === null) return null;
    const dp = measure.b.p - measure.a.p;
    const up = dp >= 0;
    const c = up ? "56,189,248" : "248,113,113";
    const nBars = Math.round(idxOf(measure.b.t) - idxOf(measure.a.t));
    const secs = Math.abs(measure.b.t - measure.a.t);
    const dur = secs >= 86400 ? `${Math.floor(secs / 86400)}d ${Math.floor((secs % 86400) / 3600)}h` : `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
    const lines = [`${dp >= 0 ? "+" : ""}${dp.toFixed(d)} (${((dp / measure.a.p) * 100).toFixed(2)}%)${pip ? ` · ${(dp / pip).toFixed(1)} pips` : ""}`, `${nBars} bars · ${dur}`];
    const x = Math.min(ax, bx), y = Math.min(ay, by);
    const lx = (ax + bx) / 2, ly = up ? Math.min(ay, by) - 40 : Math.max(ay, by) + 8;
    return (
      <g>
        <rect x={x} y={y} width={Math.abs(bx - ax)} height={Math.abs(by - ay)} fill={`rgba(${c},0.15)`} stroke={`rgba(${c},0.7)`} />
        <line x1={ax} y1={ay} x2={bx} y2={by} stroke={`rgba(${c},0.9)`} strokeDasharray="4 3" />
        <rect x={lx - 92} y={ly} width={184} height={34} rx={4} fill={`rgba(${c},0.92)`} />
        {lines.map((t, i) => (
          <text key={i} x={lx} y={ly + 14 + i * 13} fill="#0b1220" fontSize={11} fontWeight={600} textAnchor="middle">
            {t}
          </text>
        ))}
      </g>
    );
  };

  const preview: Drawing | null =
    tool !== "cursor" && tool !== "measure" && hover
      ? tool === "long" || tool === "short"
        ? { ...makePosition(tool, hover), id: "preview", color: COLORS[tool] }
        : tool === "hline" || tool === "text"
        ? { id: "preview", type: tool, a: hover, text: tool === "text" ? "Text" : undefined, color: COLORS[tool] }
        : pending
          ? { id: "preview", type: tool, a: pending, b: hover, color: COLORS[tool] }
          : null
      : null;

  // The SMC setup as a read-only position box, from when its zone formed to a little past now (or its exit).
  const setupDr: Drawing | null = (() => {
    const s = setup;
    if (!s || !s.side || s.entry == null || s.stop == null || s.tp1 == null || !s.zone || !n) return null;
    const STATUS: Record<string, string> = { pending: "limit waiting", active: "active", tp1: "TP1 hit · runner", tp2: "TP2 hit", breakeven: "closed at BE", stopped: "stopped", target: "target hit ✓" };
    const done = s.exitTime && s.state !== "tp1" && s.state !== "active";
    const name = s.strategy === "ict5m" ? "ICT" : "SMC";
    const end = done ? s.exitTime! : bars[n - 1].t + 12 * step;
    return { id: "smc-setup", type: s.side, a: { t: s.zone.born, p: s.entry }, b: { t: Math.max(end, s.zone.born + 4 * step), p: s.stop }, tp: s.tp1, color: COLORS[s.side], status: STATUS[s.state] ?? s.state, label: `${name} ${s.side === "long" ? "BUY" : "SELL"}` };
  })();

  /* ---------------- legend, bid/ask, countdown */
  const shown = legendBar ?? liveBar ?? (n ? bars[n - 1] : null);
  const prevClose = (() => {
    if (!shown || !n) return null;
    const i = Math.round(idxOf(shown.t));
    return bars[i - 1]?.c ?? null;
  })();
  const chg = shown && prevClose ? shown.c - prevClose : null;
  const lastBar = liveBar ?? (n ? bars[n - 1] : null);
  const remaining = lastBar ? lastBar.t + step - nowSec : -1;
  const cdY = lastBar ? Y(lastBar.c) : null;
  const spread = bid != null && ask != null ? (pip ? ((ask - bid) / pip).toFixed(1) : (ask - bid).toFixed(d)) : null;
  const meta = series && series.key === key ? series : null;

  const IND_ITEMS: [keyof Ind, string][] = [
    ["killzones", "ICT killzones (Asia, London, NY AM, NY PM)"],
    ["structure", "Market structure (BOS / CHoCH)"],
    ["orderBlocks", "Order blocks"],
    ["fvg", "Fair value gaps"],
    ["levels", "Key levels (PDH / PDL, Asia high / low)"],
    ["ma", "Moving averages 20 / 50 / 200"],
    ["orb", "Trade setup (entry, stop, targets)"],
  ];

  return (
    <div
      ref={wrapRef}
      className={`relative flex flex-col overflow-hidden bg-[#0a101c] ${fs === "off" ? "h-[640px] rounded-xl border border-slate-800" : fs === "css" ? "fixed inset-0 z-50 h-[100dvh]" : "h-full w-full"}`}
    >
      {fs !== "off" && phone && portrait && rotateHint && (
        <div className="absolute inset-x-0 bottom-10 z-40 mx-auto flex w-fit max-w-[90%] items-center gap-2 rounded-lg bg-slate-900/95 px-3 py-2 text-xs text-slate-200 shadow-lg ring-1 ring-slate-700">
          <span className="text-lg">⟳</span>
          Turn your phone sideways to see the chart in landscape.
          <button onClick={() => setRotateHint(false)} className="ml-1 rounded px-1.5 text-slate-400 hover:bg-slate-800" aria-label="Hide hint">
            ✕
          </button>
        </div>
      )}
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 px-2 py-1.5">
        <span className="mr-2 truncate text-sm font-semibold text-slate-200">{title}</span>
        {TIMEFRAMES.map((t) => (
          <button
            key={t.id}
            onClick={() => setTfArr([t.id])}
            className={`rounded px-2 py-1 text-xs font-medium ${t.id === tf.id ? "bg-sky-600 text-white" : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"}`}
          >
            {t.label}
          </button>
        ))}
        <div className="relative ml-1">
          <button onClick={() => setMenu((m) => !m)} className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs ${menu ? "bg-slate-800 text-slate-100" : "text-slate-300 hover:bg-slate-800"}`}>
            <Icon name="layers" className="h-4 w-4" /> Indicators
          </button>
          {menu && (
            <div className="absolute top-8 left-0 z-30 w-80 rounded-lg border border-slate-700 bg-slate-900 p-3 shadow-xl">
              <div className="mb-2 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">SMC + ICT</div>
              {IND_ITEMS.map(([k, label]) => (
                <label key={k} className="flex cursor-pointer items-center gap-2 py-1 text-sm text-slate-200">
                  <input type="checkbox" checked={!!ind[k]} onChange={(e) => setInd((p) => ({ ...p, [k]: e.target.checked }))} className="accent-sky-500" />
                  {label}
                </label>
              ))}
              <button
                onClick={() => {
                  setMenu(false);
                  setDlg(true);
                }}
                className="mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-slate-700 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
              >
                <Icon name="gear" className="h-4 w-4" /> SMC settings (times, OB, colours…)
              </button>
              <label className="mt-2 flex items-center justify-between gap-2 text-sm text-slate-300">
                Swing length (structure, OB)
                <select value={ind.swing} onChange={(e) => setInd((p) => ({ ...p, swing: Number(e.target.value) }))} className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-sm">
                  {[3, 5, 8, 10, 15].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <p className="mt-2 text-[11px] leading-snug text-slate-500">Click any box, line or drawing on the chart to select it, then delete it (Delete key, the bin button, or right-click).</p>
            </div>
          )}
        </div>
        <button
          onClick={() => setFavBar((v) => !v)}
          title={favBar ? "Hide favourites toolbar" : "Show favourites toolbar"}
          className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs ${favBar ? "text-amber-300 hover:bg-slate-800" : "text-slate-400 hover:bg-slate-800"}`}
        >
          <Icon name="star" className={`h-4 w-4 ${favBar ? "fill-amber-400 text-amber-400" : ""}`} /> Favourites
        </button>
        <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-500">
          {err ? <span className="text-red-400">{err}</span> : meta ? <span title={meta.note ?? undefined}>{meta.source}{meta.note ? " · adjusted history" : ""}</span> : <span>loading…</span>}
          <button onClick={toggleFs} title={fs === "off" ? "Full screen" : "Exit full screen (Esc)"} className="grid h-7 w-7 place-items-center rounded text-slate-300 hover:bg-slate-800">
            <Icon name={fs === "off" ? "expand" : "shrink"} className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* drawing tools */}
        <div className="flex w-11 shrink-0 flex-col items-center gap-0.5 border-r border-slate-800 py-1.5">
          <ToolBtn name="cursor" title="Crosshair / select (Esc)" active={tool === "cursor"} onClick={() => pickTool("cursor")} />
          {TOOL_DEFS.map(([t, icon, title]) => (
            <ToolBtn key={t} name={icon} title={title} active={tool === t} onClick={() => pickTool(t)} fav={favs.includes(t)} onFav={() => setFavs((f) => (f.includes(t) ? f.filter((x) => x !== t) : [...f, t]))} />
          ))}
          <div className="my-1 h-px w-6 bg-slate-800" />
          <ToolBtn name="magnet" title={`Magnet: snap to open/high/low/close (${magnet ? "on" : "off"})`} active={magnet} onClick={() => setMagnet((m) => !m)} />
          <ToolBtn name="lock" title={`Lock drawings (${locked ? "on" : "off"})`} active={locked} onClick={() => setLocked((m) => !m)} />
          <ToolBtn name="eye" title={hidden ? "Show drawings" : "Hide drawings"} active={hidden} onClick={() => setHidden((m) => !m)} />
          <ToolBtn
            name="trash"
            title="Delete all drawings"
            onClick={() => {
              if (drawings.length && window.confirm(`Delete all ${drawings.length} drawings on ${symbol}?`)) setDrawings([]);
            }}
          />
        </div>

        {/* chart area */}
        <div
          className="relative min-w-0 flex-1"
          onPointerDown={() => {
            if (menu) setMenu(false);
            if (selected) setSelected(null);
          }}
        >
          <div ref={el} className="absolute inset-0" />

          <svg
            ref={svgRef}
            width={W}
            height={H}
            className="absolute top-0 left-0 z-[5]"
            style={{ pointerEvents: tool === "cursor" ? "none" : "all", cursor: tool === "cursor" ? "default" : "crosshair" }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onContextMenu={(e) => {
              if (tool !== "cursor") {
                e.preventDefault();
                setPending(null);
                setTool("cursor");
              }
            }}
          >
            {api && n > 0 && (
              <>
                {smc.boxes.map((b, i) => renderBox(b, `b${i}`))}
                {smc.lines.map((l, i) => renderSmcLine(l, `l${i}`))}
                {setupDr && orbOn && renderDrawing(setupDr, true)}
                {!hidden && drawings.map((dr) => renderDrawing(dragDr && dragDr.id === dr.id ? dragDr : dr))}
                {preview && renderDrawing(preview, true)}
                {renderMeasure()}
              </>
            )}
          </svg>

          {/* legend */}
          <div className="pointer-events-none absolute top-2 left-2 z-10 flex flex-col gap-1.5">
            {shown && (
              <div className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] tabular-nums">
                <span className="font-sans text-slate-300">{tf.label}</span>
                {(["o", "h", "l", "c"] as const).map((k) => (
                  <span key={k} className="text-slate-500">
                    {k.toUpperCase()}
                    <span className={shown.c >= shown.o ? "text-emerald-400" : "text-red-400"}>{shown[k].toFixed(d)}</span>
                  </span>
                ))}
                {chg !== null && prevClose && (
                  <span className={chg >= 0 ? "text-emerald-400" : "text-red-400"}>
                    {chg >= 0 ? "+" : ""}
                    {chg.toFixed(d)} ({((chg / prevClose) * 100).toFixed(2)}%)
                  </span>
                )}
              </div>
            )}
            {/* indicator list with eye toggles (like TradingView) */}
            <div className="pointer-events-auto flex flex-col items-start gap-0.5 text-[11px]">
              {legendOpen && (
                <>
                  <LegendRow
                    label="SMC + ICT KZs"
                    sub={`swing ${ind.swing}`}
                    hideLabel={!opts.legend}
                    visible={smcOn}
                    onEye={() => setVis((v) => ({ ...v, smc: !v.smc, all: true }))}
                    onGear={() => setDlg(true)}
                    open={smcOpen}
                    onOpen={() => setSmcOpen((o) => !o)}
                  />
                  {smcOpen &&
                    SMC_PARTS.map(([k, label]) => (
                      <LegendRow key={k} indent label={label} visible={smcOn && ind[k]} dim={!smcOn} onEye={() => (smcOn ? setInd((p) => ({ ...p, [k]: !p[k] })) : (setVis((v) => ({ ...v, smc: true, all: true })), setInd((p) => ({ ...p, [k]: true }))))} />
                    ))}
                  {smcOpen && deletedIds.length > 0 && (
                    <button onClick={() => setDeletedIds([])} className="ml-5 rounded px-1.5 py-0.5 text-amber-300 hover:bg-slate-800">
                      ↺ Restore {deletedIds.length} deleted box{deletedIds.length === 1 ? "" : "es"}
                    </button>
                  )}
                  {ind.ma && <LegendRow label="MA 20 · 50 · 200" visible={maOn} onEye={() => setVis((v) => ({ ...v, ma: !v.ma, all: true }))} onGear={() => setMenu(true)} />}
                  {ind.orb && orbLines.length > 0 && <LegendRow label={setup ? `${setup.strategy === "ict5m" ? "ICT 5M" : "SMC"} setup` : "ORB plan"} sub="entry · SL · TP" visible={orbOn} onEye={() => setVis((v) => ({ ...v, orb: !v.orb, all: true }))} onGear={() => setMenu(true)} />}
                  {drawings.length > 0 && <LegendRow label={`Drawings (${drawings.length})`} visible={!hidden} onEye={() => setHidden((h) => !h)} />}
                </>
              )}
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setLegendOpen((o) => !o)}
                  title={legendOpen ? "Collapse indicator list" : "Show indicator list"}
                  className="grid h-5 w-5 place-items-center rounded border border-slate-700 bg-slate-900/80 text-slate-400 hover:text-slate-200"
                >
                  <Icon name={legendOpen ? "chevDown" : "chevRight"} className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => {
                    const next = !vis.all;
                    setVis((v) => ({ ...v, all: next }));
                    setHidden(!next);
                  }}
                  title={vis.all ? "Hide all indicators and drawings" : "Show all indicators and drawings"}
                  className={`flex h-5 items-center gap-1 rounded border px-1.5 ${vis.all ? "border-slate-700 bg-slate-900/80 text-slate-400 hover:text-slate-200" : "border-amber-500/60 bg-amber-500/10 text-amber-300"}`}
                >
                  <Icon name={vis.all ? "eye" : "eyeOff"} className="h-3.5 w-3.5" />
                  {vis.all ? "Hide all" : "Show all"}
                </button>
              </div>
            </div>
            {bid != null && ask != null && (
              <div className="flex items-stretch gap-1 font-mono tabular-nums">
                <div className="rounded border border-red-500/60 bg-red-500/10 px-2 py-0.5 text-center">
                  <div className="text-[12px] text-red-300">{bid.toFixed(d)}</div>
                  <div className="text-[9px] tracking-wider text-red-400">SELL</div>
                </div>
                <div className="grid place-items-center px-0.5 text-[10px] text-slate-400">{spread}</div>
                <div className="rounded border border-sky-500/60 bg-sky-500/10 px-2 py-0.5 text-center">
                  <div className="text-[12px] text-sky-300">{ask.toFixed(d)}</div>
                  <div className="text-[9px] tracking-wider text-sky-400">BUY</div>
                </div>
              </div>
            )}
          </div>

          {/* time to candle close, under the last-price label */}
          {streaming && lastBar && cdY !== null && remaining > 0 && remaining <= step && view.sw > 0 && (
            <div
              className={`pointer-events-none absolute z-10 text-center font-mono text-[10px] leading-4 text-white tabular-nums ${lastBar.c >= lastBar.o ? "bg-emerald-600" : "bg-red-600"}`}
              style={{ left: W, top: Math.min(H - 16, cdY + 10), width: view.sw }}
            >
              {fmtCountdown(remaining)}
            </div>
          )}

          {/* favourites toolbar: drag the grip to move it anywhere on the chart */}
          {favBar && W > 0 && (() => {
            const pos = favDrag ?? favPos;
            const tools = TOOL_DEFS.filter(([t]) => favs.includes(t));
            // Size from the content (grip + buttons + close) so it can be kept inside the chart.
            const bw = tools.length ? 20 + tools.length * 34 + 30 : 260, bh = 38;
            const left = Math.max(0, Math.min(W - bw, pos.fx * W)), top = Math.max(0, Math.min(H - bh, pos.fy * H));
            return (
              <div
                ref={favRef}
                className="absolute z-20 flex items-center gap-0.5 rounded-lg border border-slate-700 bg-slate-900/95 p-0.5 shadow-xl"
                style={{ left, top }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div
                  title="Drag to move"
                  className="grid h-8 w-5 cursor-grab touch-none place-items-center text-slate-500 hover:text-slate-200 active:cursor-grabbing"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    const host = (e.currentTarget.closest(".relative.min-w-0") as HTMLElement).getBoundingClientRect();
                    const box = favRef.current!.getBoundingClientRect();
                    const ox = e.clientX - box.left, oy = e.clientY - box.top;
                    let last: FavPos = pos;
                    const mv = (ev: PointerEvent) => {
                      last = { fx: Math.max(0, Math.min(1, (ev.clientX - ox - host.left) / host.width)), fy: Math.max(0, Math.min(1, (ev.clientY - oy - host.top) / host.height)) };
                      setFavDrag(last);
                    };
                    const up = () => {
                      window.removeEventListener("pointermove", mv);
                      window.removeEventListener("pointerup", up);
                      setFavPos(last);
                      setFavDrag(null);
                    };
                    window.addEventListener("pointermove", mv);
                    window.addEventListener("pointerup", up);
                  }}
                >
                  <Icon name="grip" className="h-4 w-4" />
                </div>
                {tools.length === 0 && <span className="px-2 text-[11px] text-slate-500">Star a tool on the left to add it here</span>}
                {tools.map(([t, icon, title]) => (
                  <button
                    key={t}
                    title={title}
                    onClick={() => pickTool(t)}
                    className={`grid h-8 w-8 place-items-center rounded-md ${tool === t ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40" : "text-slate-300 hover:bg-slate-800"}`}
                  >
                    <Icon name={icon} />
                  </button>
                ))}
                <button onClick={() => setFavBar(false)} title="Hide favourites toolbar" className="grid h-8 w-6 place-items-center rounded text-xs text-slate-500 hover:bg-slate-800 hover:text-slate-200">
                  ✕
                </button>
              </div>
            );
          })()}

          {/* floating bar for the selected drawing / box */}
          {selInfo && selected && (
            <div
              className="absolute top-2 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2 py-1 text-xs text-slate-200 shadow-xl"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <span className="px-1 font-medium">{selInfo.name}</span>
              {selInfo.smc && (
                <button onClick={() => setDlg(true)} title="Indicator settings" className="grid h-7 w-7 place-items-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100">
                  <Icon name="gear" className="h-4 w-4" />
                </button>
              )}
              <button
                onClick={() => {
                  removeItem(selected);
                  setSelected(null);
                }}
                disabled={locked}
                title={locked ? "Drawings are locked" : "Delete (Del)"}
                className="flex h-7 items-center gap-1 rounded px-2 text-red-300 hover:bg-red-500/15 disabled:opacity-40"
              >
                <Icon name="trash" className="h-4 w-4" /> Delete
              </button>
              <button onClick={() => setSelected(null)} title="Deselect (Esc)" className="grid h-7 w-7 place-items-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100">
                ✕
              </button>
            </div>
          )}

          {tool !== "cursor" && (
            <div className="pointer-events-none absolute bottom-10 left-1/2 z-10 -translate-x-1/2 rounded bg-slate-900/90 px-3 py-1 text-xs text-slate-300 ring-1 ring-slate-700">
              {tool === "measure"
                ? "Click start, then end · Esc to stop"
                : pending
                  ? "Click the second point · right-click or Esc to cancel"
                  : tool === "hline" || tool === "text"
                    ? "Click to place · Esc to cancel"
                    : "Click the first point"}
            </div>
          )}
        </div>
      </div>
      {dlg && (
        <SmcSettingsDialog
          flags={ind}
          opts={opts}
          hiddenCount={deletedIds.length}
          onRestoreHidden={() => setDeletedIds([])}
          onApply={(fl, o) => {
            setInd((p) => ({ ...p, ...fl }));
            setSmcStored(o);
            setVis((v) => ({ ...v, smc: true, all: true }));
          }}
          onClose={() => setDlg(false)}
        />
      )}
    </div>
  );
}
