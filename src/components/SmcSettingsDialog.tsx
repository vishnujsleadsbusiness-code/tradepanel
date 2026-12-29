"use client";

// TradingView-style settings dialog for the "SMC + ICT KZs" indicator: Inputs / Style / Visibility.
import { useEffect, useState, type ReactNode } from "react";
import { SMC_DEFAULTS, type KzDef, type SmcOptions, type SmcPart, type SmcSettings } from "@/lib/smc";

type Flags = SmcSettings;
type Tab = "inputs" | "style" | "visibility";

const TZS: [string, string][] = [
  ["America/New_York", "New York (ICT standard)"],
  ["Europe/London", "London"],
  ["UTC", "UTC"],
  ["Asia/Kolkata", "India (IST)"],
  ["Asia/Dubai", "Dubai"],
  ["Asia/Singapore", "Singapore"],
  ["Asia/Tokyo", "Tokyo"],
  ["Australia/Sydney", "Sydney"],
];
const TFS: [string, string][] = [
  ["1m", "1m"],
  ["5m", "5m"],
  ["15m", "15m"],
  ["1h", "1H"],
  ["4h", "4H"],
  ["1d", "1D"],
];
const PARTS: [SmcPart, string][] = [
  ["killzones", "Killzones"],
  ["structure", "BOS / CHoCH"],
  ["orderBlocks", "Order blocks"],
  ["fvg", "Fair value gaps"],
  ["levels", "PDH / PDL · Asia H/L"],
];

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export default function SmcSettingsDialog({
  flags,
  opts,
  hiddenCount,
  onRestoreHidden,
  onApply,
  onClose,
}: {
  flags: Flags;
  opts: SmcOptions;
  hiddenCount: number;
  onRestoreHidden: () => void;
  onApply: (flags: Flags, opts: SmcOptions) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("inputs");
  const [f, setF] = useState<Flags>(() => clone(flags));
  const [o, setO] = useState<SmcOptions>(() => clone(opts));

  // Esc closes the dialog only (capture phase, before the chart's own Esc handler).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const setKz = (i: number, patch: Partial<KzDef>) => setO((p) => ({ ...p, kz: p.kz.map((k, j) => (j === i ? { ...k, ...patch } : k)) }));
  const sec = <K extends "ob" | "fvg" | "st" | "lv">(k: K, patch: Partial<SmcOptions[K]>) => setO((p) => ({ ...p, [k]: { ...p[k], ...patch } }));
  const flag = (k: keyof Omit<Flags, "swing">, v: boolean) => setF((p) => ({ ...p, [k]: v }));
  const toggleVis = (part: SmcPart, tf: string) =>
    setO((p) => {
      const cur = p.vis[part];
      return { ...p, vis: { ...p.vis, [part]: cur.includes(tf) ? cur.filter((x) => x !== tf) : [...cur, tf] } };
    });

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/50 p-4" onPointerDown={onClose}>
      <div
        role="dialog"
        aria-label="SMC + ICT KZs settings"
        className="flex max-h-[88vh] w-[560px] max-w-full flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 text-sm text-slate-200 shadow-2xl"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3">
          <div className="text-base font-semibold">SMC + ICT KZs</div>
          <button onClick={onClose} title="Close" className="grid h-7 w-7 place-items-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100">
            ✕
          </button>
        </div>

        <div className="flex gap-1 border-b border-slate-800 px-4">
          {(["inputs", "style", "visibility"] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`-mb-px border-b-2 px-3 py-2.5 capitalize ${tab === t ? "border-sky-500 text-slate-100" : "border-transparent text-slate-400 hover:text-slate-200"}`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === "inputs" && (
            <div className="space-y-5">
              <Section title="Killzones (session times)" on={f.killzones} onToggle={(v) => flag("killzones", v)}>
                <Row label="Timezone of the times below">
                  <select value={o.tz} onChange={(e) => setO((p) => ({ ...p, tz: e.target.value }))} className={inputCls}>
                    {TZS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </Row>
                <div className="mt-1 grid grid-cols-[auto_1fr_auto_auto_auto] items-center gap-x-2 gap-y-1.5">
                  <span />
                  <span className="text-[11px] text-slate-500">Name</span>
                  <span className="text-[11px] text-slate-500">From</span>
                  <span className="text-[11px] text-slate-500">To</span>
                  <span />
                  {o.kz.map((k, i) => (
                    <KzRow key={k.id} k={k} onChange={(patch) => setKz(i, patch)} />
                  ))}
                </div>
                <p className="text-[11px] text-slate-500">A window whose end is before its start runs past midnight (e.g. 20:00 → 00:00).</p>
                <Row label="Show session boxes from">
                  <input
                    type="date"
                    value={o.kzFrom}
                    min="2025-01-01"
                    onChange={(e) => e.target.value && setO((p) => ({ ...p, kzFrom: e.target.value }))}
                    className="h-7 rounded border border-slate-700 bg-slate-900 px-1.5 text-xs text-slate-200 [color-scheme:dark]"
                  />
                </Row>
                <p className="text-[11px] text-slate-500">Boxes appear only where the chart has candles: about 10 days on 5m, 60 days on 15m, 1 year on 1H.</p>
              </Section>

              <Section title="Order blocks" on={f.orderBlocks} onToggle={(v) => flag("orderBlocks", v)}>
                <Row label="Show bullish order blocks">
                  <Check v={o.ob.bull} on={(v) => sec("ob", { bull: v })} />
                </Row>
                <Row label="Show bearish order blocks">
                  <Check v={o.ob.bear} on={(v) => sec("ob", { bear: v })} />
                </Row>
                <Row label="How many of each (most recent)">
                  <NumIn value={o.ob.count} min={1} max={20} onChange={(v) => sec("ob", { count: v })} />
                </Row>
                <Row label="Show mitigated (broken) order blocks">
                  <Check v={o.ob.broken} on={(v) => sec("ob", { broken: v })} />
                </Row>
              </Section>

              <Section title="Market structure (BOS / CHoCH)" on={f.structure} onToggle={(v) => flag("structure", v)}>
                <Row label="Swing length (also used for order blocks)">
                  <select value={f.swing} onChange={(e) => setF((p) => ({ ...p, swing: Number(e.target.value) }))} className={inputCls}>
                    {[2, 3, 5, 8, 10, 15, 20].map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </Row>
                <Row label="Show BOS">
                  <Check v={o.st.bos} on={(v) => sec("st", { bos: v })} />
                </Row>
                <Row label="Show CHoCH">
                  <Check v={o.st.choch} on={(v) => sec("st", { choch: v })} />
                </Row>
                <Row label="How many structure breaks">
                  <NumIn value={o.st.count} min={1} max={50} onChange={(v) => sec("st", { count: v })} />
                </Row>
              </Section>

              <Section title="Fair value gaps" on={f.fvg} onToggle={(v) => flag("fvg", v)}>
                <Row label="Show bullish FVGs">
                  <Check v={o.fvg.bull} on={(v) => sec("fvg", { bull: v })} />
                </Row>
                <Row label="Show bearish FVGs">
                  <Check v={o.fvg.bear} on={(v) => sec("fvg", { bear: v })} />
                </Row>
                <Row label="How many of each (unfilled)">
                  <NumIn value={o.fvg.count} min={1} max={20} onChange={(v) => sec("fvg", { count: v })} />
                </Row>
                <Row label="Minimum size (× ATR)">
                  <NumIn value={o.fvg.minAtr} min={0} max={3} step={0.05} onChange={(v) => sec("fvg", { minAtr: v })} />
                </Row>
              </Section>

              <Section title="Key levels" on={f.levels} onToggle={(v) => flag("levels", v)}>
                <Row label="Previous day high / low (PDH / PDL)">
                  <Check v={o.lv.pdh} on={(v) => sec("lv", { pdh: v })} />
                </Row>
                <Row label="Asia session high / low">
                  <Check v={o.lv.asia} on={(v) => sec("lv", { asia: v })} />
                </Row>
              </Section>

              <div className="flex items-center justify-between rounded-lg border border-slate-800 px-3 py-2">
                <span className="text-slate-300">
                  Deleted boxes / lines on this symbol: <b>{hiddenCount}</b>
                </span>
                <button disabled={!hiddenCount} onClick={onRestoreHidden} className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800 disabled:opacity-40">
                  Restore all
                </button>
              </div>
            </div>
          )}

          {tab === "style" && (
            <div className="space-y-5">
              <Section title="Killzones">
                <Row label="Box fill opacity">
                  <Range value={o.kzOpacity} onChange={(v) => setO((p) => ({ ...p, kzOpacity: v }))} />
                </Row>
                <Row label="Session labels">
                  <Check v={o.kzLabels} on={(v) => setO((p) => ({ ...p, kzLabels: v }))} />
                </Row>
              </Section>
              <Section title="Order blocks">
                <Row label="Bullish / bearish colour">
                  <Colors a={o.ob.bullColor} b={o.ob.bearColor} onA={(c) => sec("ob", { bullColor: c })} onB={(c) => sec("ob", { bearColor: c })} />
                </Row>
                <Row label="Box fill opacity">
                  <Range value={o.ob.opacity} onChange={(v) => sec("ob", { opacity: v })} />
                </Row>
                <Row label="Labels">
                  <Check v={o.ob.labels} on={(v) => sec("ob", { labels: v })} />
                </Row>
              </Section>
              <Section title="Market structure">
                <Row label="Bullish / bearish colour">
                  <Colors a={o.st.bullColor} b={o.st.bearColor} onA={(c) => sec("st", { bullColor: c })} onB={(c) => sec("st", { bearColor: c })} />
                </Row>
                <Row label="Labels (BOS / CHoCH)">
                  <Check v={o.st.labels} on={(v) => sec("st", { labels: v })} />
                </Row>
              </Section>
              <Section title="Fair value gaps">
                <Row label="Bullish / bearish colour">
                  <Colors a={o.fvg.bullColor} b={o.fvg.bearColor} onA={(c) => sec("fvg", { bullColor: c })} onB={(c) => sec("fvg", { bearColor: c })} />
                </Row>
                <Row label="Box fill opacity">
                  <Range value={o.fvg.opacity} onChange={(v) => sec("fvg", { opacity: v })} />
                </Row>
                <Row label="Labels">
                  <Check v={o.fvg.labels} on={(v) => sec("fvg", { labels: v })} />
                </Row>
              </Section>
              <Section title="Key levels">
                <Row label="PDH / PDL colour">
                  <Colors a={o.lv.pdhColor} b={o.lv.pdlColor} onA={(c) => sec("lv", { pdhColor: c })} onB={(c) => sec("lv", { pdlColor: c })} />
                </Row>
                <Row label="Asia high / low colour">
                  <input type="color" value={o.lv.asiaColor} onChange={(e) => sec("lv", { asiaColor: e.target.value })} className={colorCls} />
                </Row>
              </Section>
            </div>
          )}

          {tab === "visibility" && (
            <div className="space-y-5">
              <Section title="Legend">
                <Row label="Show indicator name on the chart">
                  <Check v={o.legend} on={(v) => setO((p) => ({ ...p, legend: v }))} />
                </Row>
              </Section>
              <Section title="Show on timeframes">
                <div className="grid grid-cols-[1fr_repeat(6,2.6rem)] items-center gap-y-1.5 text-center">
                  <span />
                  {TFS.map(([, l]) => (
                    <span key={l} className="text-[11px] text-slate-400">
                      {l}
                    </span>
                  ))}
                  {PARTS.map(([part, label]) => (
                    <PartRow key={part} label={label} vis={o.vis[part]} onToggle={(tf) => toggleVis(part, tf)} />
                  ))}
                </div>
                <p className="text-[11px] text-slate-500">Killzones never draw on 1D (a daily candle has no sessions inside it).</p>
              </Section>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3">
          <button
            onClick={() => {
              setF((p) => ({ ...p, killzones: true, structure: true, orderBlocks: true, fvg: true, levels: true, swing: 5 }));
              setO(clone(SMC_DEFAULTS));
            }}
            className="rounded border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
          >
            Defaults
          </button>
          <div className="flex gap-2">
            <button onClick={onClose} className="rounded border border-slate-700 px-4 py-1.5 text-slate-300 hover:bg-slate-800">
              Cancel
            </button>
            <button
              onClick={() => {
                onApply(f, o);
                onClose();
              }}
              className="rounded bg-sky-600 px-5 py-1.5 font-medium text-white hover:bg-sky-500"
            >
              Ok
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- small pieces */

const inputCls = "rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm text-slate-200 outline-none focus:border-sky-500";
const colorCls = "h-7 w-9 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0.5";

function Section({ title, on, onToggle, children }: { title: string; on?: boolean; onToggle?: (v: boolean) => void; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wide text-slate-400 uppercase">
        {onToggle && <input type="checkbox" checked={!!on} onChange={(e) => onToggle(e.target.checked)} className="h-4 w-4 accent-sky-500" aria-label={`Show ${title}`} />}
        {title}
        {onToggle && !on && <span className="font-normal tracking-normal text-amber-400 normal-case">hidden</span>}
      </div>
      <div className={`space-y-2 pl-1 ${onToggle && !on ? "opacity-45" : ""}`}>{children}</div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span className="text-slate-300">{label}</span>
      {children}
    </label>
  );
}

function Check({ v, on }: { v: boolean; on: (v: boolean) => void }) {
  return <input type="checkbox" checked={v} onChange={(e) => on(e.target.checked)} className="h-4 w-4 accent-sky-500" />;
}

function NumIn({ value, min, max, step = 1, onChange }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  return (
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => {
        const v = Number(e.target.value);
        if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
      }}
      className={`${inputCls} w-20 text-right`}
    />
  );
}

function Range({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <span className="flex items-center gap-2">
      <input type="range" min={0} max={60} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-32 accent-sky-500" />
      <span className="w-9 text-right text-xs text-slate-400 tabular-nums">{value}%</span>
    </span>
  );
}

function Colors({ a, b, onA, onB }: { a: string; b: string; onA: (c: string) => void; onB: (c: string) => void }) {
  return (
    <span className="flex gap-1.5">
      <input type="color" value={a} onChange={(e) => onA(e.target.value)} className={colorCls} />
      <input type="color" value={b} onChange={(e) => onB(e.target.value)} className={colorCls} />
    </span>
  );
}

function KzRow({ k, onChange }: { k: KzDef; onChange: (p: Partial<KzDef>) => void }) {
  return (
    <>
      <input type="checkbox" checked={k.on} onChange={(e) => onChange({ on: e.target.checked })} className="h-4 w-4 accent-sky-500" aria-label={`Show ${k.name}`} />
      <input value={k.name} onChange={(e) => onChange({ name: e.target.value })} className={`${inputCls} min-w-0 ${k.on ? "" : "opacity-50"}`} aria-label="Killzone name" />
      <input type="time" value={k.from} onChange={(e) => onChange({ from: e.target.value || "00:00" })} className={`${inputCls} [color-scheme:dark]`} aria-label={`${k.name} start`} />
      <input type="time" value={k.to} onChange={(e) => onChange({ to: e.target.value || "00:00" })} className={`${inputCls} [color-scheme:dark]`} aria-label={`${k.name} end`} />
      <input type="color" value={k.color} onChange={(e) => onChange({ color: e.target.value })} className={colorCls} aria-label={`${k.name} colour`} />
    </>
  );
}

function PartRow({ label, vis, onToggle }: { label: string; vis: string[]; onToggle: (tf: string) => void }) {
  return (
    <>
      <span className="text-left text-slate-300">{label}</span>
      {TFS.map(([tf]) => (
        <span key={tf}>
          <input type="checkbox" checked={vis.includes(tf)} onChange={() => onToggle(tf)} className="h-4 w-4 accent-sky-500" aria-label={`${label} on ${tf}`} />
        </span>
      ))}
    </>
  );
}
