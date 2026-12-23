"use client";

// Live ticks pushed by biquote's SignalR hub (free, no key). One connection, many symbols.
// The chart is updated on every tick through `onTick`; React state is flushed 4x a second.
import { HubConnectionBuilder, HubConnectionState, LogLevel, type HubConnection } from "@microsoft/signalr";
import { useEffect, useRef, useState } from "react";

export type Tick = { symbol: string; bid: number; ask: number; mid: number; time: number; at: number };
export type StreamState = "off" | "connecting" | "live" | "reconnecting" | "error";

type RawTick = { symbol: string; bid: number; ask: number; mid?: number; timestamp: string };

const HUB = "https://biquote.io/hubs/tick";

export function useLiveTicks(symbols: string[], onTick: (t: Tick) => void) {
  const [state, setState] = useState<StreamState>("connecting");
  const [ticks, setTicks] = useState<Record<string, Tick>>({});
  const [rate, setRate] = useState(0);
  const onTickRef = useRef(onTick);
  const latest = useRef<Record<string, Tick>>({});
  const dirty = useRef(false);
  const stamps = useRef<number[]>([]);

  useEffect(() => {
    onTickRef.current = onTick;
  }, [onTick]);

  const key = [...new Set(symbols)].sort().join(",");

  useEffect(() => {
    if (!key) return;
    const list = key.split(",");
    let disposed = false;
    const conn: HubConnection = new HubConnectionBuilder()
      .withUrl(HUB, { withCredentials: false }) // biquote needs no cookies; with them the browser blocks it (CORS)
      .withAutomaticReconnect([0, 1000, 3000, 5000, 10000, 20000])
      .configureLogging(LogLevel.None)
      .build();

    conn.on("ReceiveTick", (r: RawTick) => {
      if (!(r.bid > 0) || !(r.ask > 0)) return;
      const t: Tick = {
        symbol: r.symbol,
        bid: r.bid,
        ask: r.ask,
        mid: r.mid ?? (r.bid + r.ask) / 2,
        time: Math.floor(Date.parse(r.timestamp) / 1000),
        at: Date.now(),
      };
      latest.current[t.symbol] = t;
      dirty.current = true;
      stamps.current.push(t.at);
      onTickRef.current(t);
    });
    conn.on("ReceiveSubscriptionState", () => {});
    conn.onreconnecting(() => !disposed && setState("reconnecting"));
    conn.onreconnected(async () => {
      if (disposed) return;
      await conn.invoke("Subscribe", list).catch(() => {});
      setState("live");
    });
    conn.onclose(() => !disposed && setState("error"));

    conn
      .start()
      .then(() => conn.invoke("Subscribe", list))
      .then(() => !disposed && setState("live"))
      .catch(() => !disposed && setState("error"));

    const flush = setInterval(() => {
      const now = Date.now();
      stamps.current = stamps.current.filter((x) => now - x < 10_000);
      setRate(stamps.current.length);
      if (dirty.current) {
        dirty.current = false;
        setTicks({ ...latest.current });
      }
    }, 250);

    return () => {
      disposed = true;
      clearInterval(flush);
      if (conn.state !== HubConnectionState.Disconnected) conn.stop().catch(() => {});
    };
  }, [key]);

  return { state: key ? state : ("off" as StreamState), ticks, rate };
}
