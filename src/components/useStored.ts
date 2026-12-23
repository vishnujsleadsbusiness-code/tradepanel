"use client";

import { useCallback, useSyncExternalStore } from "react";

// Settings live in localStorage, read through useSyncExternalStore (server render = defaults).
const storeListeners = new Set<() => void>();
const storeCache = new Map<string, { raw: string | null; value: unknown }>();

function subscribeStore(cb: () => void) {
  storeListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    storeListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

function readStored<T>(key: string, def: T): T {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {}
  const hit = storeCache.get(key);
  if (hit && hit.raw === raw) return hit.value as T;
  let value: T = def;
  try {
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(def)) value = (Array.isArray(parsed) && parsed.length ? parsed : def) as T;
      else value = { ...(def as object), ...(parsed as object) } as T;
    }
  } catch {}
  storeCache.set(key, { raw, value });
  return value;
}

/** `def` must be a stable (module-level) value. */
export function useStored<T>(key: string, def: T): [T, (v: T | ((p: T) => T)) => void] {
  const value = useSyncExternalStore(subscribeStore, () => readStored(key, def), () => def);
  const set = useCallback(
    (x: T | ((p: T) => T)) => {
      const next = typeof x === "function" ? (x as (p: T) => T)(readStored(key, def)) : x;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {}
      storeListeners.forEach((l) => l());
    },
    [key, def],
  );
  return [value, set];
}

const noopSubscribe = () => () => {};
export const useHydrated = () => useSyncExternalStore(noopSubscribe, () => true, () => false);
