"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { DEFAULT_SPEED, stepPlan } from "@/lib/replay";
import type { Candle, ReplayStartInput, ReplayState, Timeframe } from "@/lib/types";

const STORAGE_KEY = "tc-replay-id";

interface Options {
  timeframe: Timeframe;
  /** Geänderte Kerzen des gewählten Timeframes (die laufende und ggf. neue) -> in den Chart übernehmen */
  onCandles: (candles: Candle[]) => void;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Backtest-Sitzung: starten, Schritte, Wiedergabe (Play/Pause mit Geschwindigkeit) und Beenden.
 * Anfragen laufen strikt nacheinander, auch bei schneller Wiedergabe; Fehler (fehlende Daten, abgelaufene
 * Sitzung) stoppen die Wiedergabe und werden als Text gemeldet, nie als Absturz.
 */
export function useReplay({ timeframe, onCandles }: Options) {
  const [state, setState] = useState<ReplayState | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(DEFAULT_SPEED);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const idRef = useRef<string | null>(null);
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const onCandlesRef = useRef(onCandles);
  onCandlesRef.current = onCandles;
  const stepping = useRef(false);

  const remember = (id: string | null) => {
    idRef.current = id;
    try {
      if (id) sessionStorage.setItem(STORAGE_KEY, id);
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* sessionStorage nicht verfügbar */
    }
  };

  // Sitzung nach einem Neuladen der Seite fortsetzen (das Backend hält sie einige Stunden)
  useEffect(() => {
    let id: string | null = null;
    try {
      id = sessionStorage.getItem(STORAGE_KEY);
    } catch {
      /* ignorieren */
    }
    if (!id) return;
    const controller = new AbortController();
    api
      .replayState(id, controller.signal)
      .then((s) => {
        remember(s.id);
        setState(s);
      })
      .catch((e) => {
        if (!controller.signal.aborted) remember(null);
        void e;
      });
    return () => controller.abort();
  }, []);

  const start = useCallback(async (input: ReplayStartInput): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const previous = idRef.current;
      const s = await api.createReplay(input);
      if (previous) api.deleteReplay(previous).catch(() => {});
      remember(s.id);
      setPlaying(false);
      setState(s);
      return true;
    } catch (e) {
      setError(message(e, "Backtest konnte nicht gestartet werden"));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const stop = useCallback(() => {
    const id = idRef.current;
    remember(null);
    setPlaying(false);
    setState(null);
    setError(null);
    if (id) api.deleteReplay(id).catch(() => {});
  }, []);

  const step = useCallback(async (unit: "m1" | "candle", steps = 1) => {
    const id = idRef.current;
    if (!id || stepping.current) return null;
    stepping.current = true;
    const requestedTf = timeframeRef.current;
    try {
      const res = await api.stepReplay(id, { steps, unit, timeframe: requestedTf });
      if (idRef.current !== id) return null; // inzwischen beendet oder ersetzt
      setState(res.state);
      // Nur übernehmen, wenn der Timeframe inzwischen nicht gewechselt wurde (sonst lädt der Chart neu)
      if (requestedTf === timeframeRef.current && res.candles.length > 0) onCandlesRef.current(res.candles);
      if (res.state.ended) setPlaying(false);
      return res;
    } catch (e) {
      setPlaying(false);
      if (e instanceof ApiError && e.status === 404) {
        remember(null);
        setState(null);
        setError("Die Backtest-Sitzung ist abgelaufen (Backend neu gestartet?). Bitte neu starten.");
      } else {
        setError(message(e, "Schritt fehlgeschlagen"));
      }
      return null;
    } finally {
      stepping.current = false;
    }
  }, []);

  // Wiedergabe: nächster Schritt erst nach der Antwort des vorherigen (kein Stau bei langsamem Backend)
  const playId = state?.id;
  useEffect(() => {
    if (!playing || !playId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { steps, delayMs } = stepPlan(speed);
    const tick = async () => {
      const t0 = performance.now();
      await step("m1", steps);
      if (cancelled) return;
      timer = setTimeout(tick, Math.max(0, delayMs - (performance.now() - t0)));
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [playing, playId, speed, step]);

  return { state, playing, speed, busy, error, setSpeed, setPlaying, start, stop, step, clearError: () => setError(null) };
}

/** Wert höchstens alle `ms` Millisekunden weitergeben (z. B. um Indikatoren bei schneller Wiedergabe zu schonen). */
export function useThrottledValue<T>(value: T, ms: number, enabled: boolean): T {
  const [throttled, setThrottled] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) {
      setThrottled(value);
      return;
    }
    const wait = Math.max(0, last.current + ms - Date.now());
    const timer = setTimeout(() => {
      last.current = Date.now();
      setThrottled(value);
    }, wait);
    return () => clearTimeout(timer);
  }, [value, ms, enabled]);
  return throttled;
}
