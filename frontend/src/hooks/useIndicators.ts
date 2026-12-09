"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IndicatorRenderItem } from "@/components/Chart";
import { api } from "@/lib/api";
import type { ActiveIndicator, IndicatorMeta, IndicatorResult, Timeframe } from "@/lib/types";

const SETTINGS_KEY = "indicators";
const SAVE_DEBOUNCE_MS = 600;
const REFRESH_MS = 10_000;
const MAX_ACTIVE = 12;
const CANDLES = 1500;

interface Options {
  symbol: string | null;
  timeframe: Timeframe;
  /** Datenquelle verbunden (sonst keine Berechnung) */
  connected: boolean;
  /** Ändert sich mit jeder neuen Kerze -> Neuberechnung (Signale entstehen auf abgeschlossenen Kerzen) */
  barKey: number | null;
  /** Erhöhen, um sofort neu zu berechnen (z. B. nach Reconnect) */
  reloadKey: number;
  /** Backtest-Sitzung: Berechnung auf den Replay-Kerzen (nur Daten bis zum Replay-Zeitpunkt) */
  replayId?: string | null;
}

function defaultParams(meta: IndicatorMeta): Record<string, unknown> {
  return Object.fromEntries(meta.params.map((p) => [p.name, p.default]));
}

function newUid(): string {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

function sanitize(value: unknown): ActiveIndicator[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is ActiveIndicator => !!v && typeof v === "object" && typeof (v as ActiveIndicator).id === "string")
    .slice(0, MAX_ACTIVE)
    .map((v) => ({
      uid: typeof v.uid === "string" && v.uid ? v.uid : newUid(),
      id: v.id,
      params: v.params && typeof v.params === "object" ? v.params : {},
      visible: v.visible !== false,
    }));
}

/**
 * Aktive Indikatoren des Benutzers (geräteübergreifend gespeichert) und ihre Ergebnisse für das aktuelle
 * Symbol/Timeframe. Mehrere Timeframes holt das Backend selbst (der Indikator fordert sie an).
 */
export function useIndicators({ symbol, timeframe, connected, barKey, reloadKey, replayId = null }: Options) {
  const [metas, setMetas] = useState<IndicatorMeta[]>([]);
  const [items, setItems] = useState<ActiveIndicator[]>([]);
  const [results, setResults] = useState<Record<string, IndicatorResult>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  // Metadaten + gespeicherte Auswahl laden (einmalig)
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      const [metaList, settings] = await Promise.allSettled([api.indicators(controller.signal), api.settings(controller.signal)]);
      if (controller.signal.aborted) return;
      if (metaList.status === "fulfilled") setMetas(metaList.value);
      if (settings.status === "fulfilled") setItems(sanitize(settings.value[SETTINGS_KEY]));
      setLoaded(true);
    })();
    return () => controller.abort();
  }, []);

  // Auswahl speichern (entprellt; nicht vor dem ersten Laden, damit nichts überschrieben wird)
  const firstSave = useRef(true);
  useEffect(() => {
    if (!loaded) return;
    if (firstSave.current) {
      firstSave.current = false;
      return;
    }
    const timer = setTimeout(() => {
      api.putSetting(SETTINGS_KEY, items).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [items, loaded]);

  const metaById = useMemo(() => new Map(metas.map((m) => [m.id, m])), [metas]);

  // Ergebnisse verwerfen, wenn sich die Ansicht ändert (sie gehören zu Symbol + Timeframe)
  const viewKey = `${symbol}|${timeframe}|${replayId ?? ""}`;
  useEffect(() => {
    setResults({});
    setErrors({});
  }, [viewKey]);

  // Berechnung
  const requestRef = useRef(0);
  const signature = useMemo(
    () => JSON.stringify(items.filter((i) => i.visible).map((i) => [i.uid, i.id, i.params])),
    [items],
  );

  const compute = useCallback(async () => {
    if (!symbol || !connected) return;
    const active = items.filter((i) => i.visible && metaById.has(i.id));
    if (active.length === 0) {
      setBusy(false);
      return;
    }
    const requestId = ++requestRef.current;
    setBusy(true);
    const settled = await Promise.allSettled(
      active.map((i) =>
        replayId
          ? api.replayCompute(replayId, i.id, { timeframe, count: CANDLES, params: i.params })
          : api.computeIndicator(i.id, { symbol, timeframe, count: CANDLES, params: i.params }),
      ),
    );
    if (requestId !== requestRef.current) return; // veraltet
    const nextResults: Record<string, IndicatorResult> = {};
    const nextErrors: Record<string, string> = {};
    settled.forEach((r, idx) => {
      const uid = active[idx].uid;
      if (r.status === "fulfilled") nextResults[uid] = r.value;
      else nextErrors[uid] = r.reason instanceof Error ? r.reason.message : "Berechnung fehlgeschlagen";
    });
    // Bei einem Fehler das letzte gute Ergebnis behalten (kein Flackern bei kurzen Aussetzern)
    setResults((prev) => ({ ...prev, ...nextResults }));
    setErrors(nextErrors);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, timeframe, connected, signature, metaById, replayId]);

  useEffect(() => {
    void compute();
  }, [compute, barKey, reloadKey]);

  useEffect(() => {
    if (!connected || !symbol || replayId) return; // im Backtest rechnet nur der Replay-Zeitpunkt (barKey)
    const timer = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void compute();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [compute, connected, symbol, replayId]);

  // -- Änderungen
  const add = useCallback(
    (id: string) => {
      const meta = metaById.get(id);
      if (!meta) return;
      setItems((prev) =>
        prev.length >= MAX_ACTIVE ? prev : [...prev, { uid: newUid(), id, params: defaultParams(meta), visible: true }],
      );
    },
    [metaById],
  );
  const remove = useCallback((uid: string) => setItems((prev) => prev.filter((i) => i.uid !== uid)), []);
  const toggle = useCallback(
    (uid: string) => setItems((prev) => prev.map((i) => (i.uid === uid ? { ...i, visible: !i.visible } : i))),
    [],
  );
  const setParams = useCallback(
    (uid: string, params: Record<string, unknown>) =>
      setItems((prev) => prev.map((i) => (i.uid === uid ? { ...i, params } : i))),
    [],
  );

  const reloadMetas = useCallback(async () => {
    setMetas(await api.indicators());
  }, []);

  const renderItems: IndicatorRenderItem[] = useMemo(
    () =>
      items.flatMap((i) => {
        const meta = metaById.get(i.id);
        return meta ? [{ uid: i.uid, meta, params: i.params, result: results[i.uid] ?? null, visible: i.visible }] : [];
      }),
    [items, metaById, results],
  );

  return { metas, items, renderItems, errors, busy, loaded, add, remove, toggle, setParams, reloadMetas, max: MAX_ACTIVE };
}
