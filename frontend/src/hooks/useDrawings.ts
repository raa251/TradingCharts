"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { MAX_DRAWINGS_PER_SYMBOL, sanitizeDrawingsMap, type Drawing } from "@/lib/drawings";

const SETTINGS_KEY = "drawings";
const LOCAL_KEY = "tc-drawings";
const SAVE_DEBOUNCE_MS = 800;

/** Zeichnungen je Symbol; lokal sofort verfügbar und geräteübergreifend in den Benutzer-Einstellungen gespeichert. */
export function useDrawings(symbol: string | null) {
  const [map, setMap] = useState<Record<string, Drawing[]>>({});
  const [loaded, setLoaded] = useState(false);
  const dirty = useRef(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (raw) setMap(sanitizeDrawingsMap(JSON.parse(raw)));
    } catch {
      /* ignorieren */
    }
    const controller = new AbortController();
    api
      .settings(controller.signal)
      .then((s) => {
        if (!controller.signal.aborted && s[SETTINGS_KEY] !== undefined && !dirty.current) setMap(sanitizeDrawingsMap(s[SETTINGS_KEY]));
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!loaded || !dirty.current) return;
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(map));
    } catch {
      /* ignorieren */
    }
    const timer = setTimeout(() => {
      api.putSetting(SETTINGS_KEY, map).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [map, loaded]);

  const update = useCallback(
    (fn: (list: Drawing[]) => Drawing[]) => {
      if (!symbol) return;
      dirty.current = true;
      setMap((m) => {
        const next = fn(m[symbol] ?? []).slice(-MAX_DRAWINGS_PER_SYMBOL);
        const copy = { ...m };
        if (next.length > 0) copy[symbol] = next;
        else delete copy[symbol];
        return copy;
      });
    },
    [symbol],
  );

  const list = symbol ? (map[symbol] ?? EMPTY) : EMPTY;
  return {
    drawings: list,
    add: useCallback((d: Drawing) => update((l) => [...l, d]), [update]),
    replaceAll: useCallback((next: Drawing[]) => update(() => next), [update]),
    remove: useCallback((id: string) => update((l) => l.filter((d) => d.id !== id)), [update]),
    clear: useCallback(() => update(() => []), [update]),
  };
}

const EMPTY: Drawing[] = [];
