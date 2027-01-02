"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { DEFAULT_SPEED, describeClosed, stepPlan } from "@/lib/replay";
import type { BuiltOrder } from "@/lib/ticket";
import type {
  Candle,
  ReplayStartInput,
  ReplayState,
  ReplayStats,
  ReplayTrade,
  SavedBacktest,
  Timeframe,
} from "@/lib/types";

const STORAGE_KEY = "tc-replay-id";
const UNSAVED_KEY = "tc-replay-unsaved";

interface Options {
  timeframe: Timeframe;
  /** Geänderte Kerzen des gewählten Timeframes (die laufende und ggf. neue) -> in den Chart übernehmen */
  onCandles: (candles: Candle[]) => void;
  /** Nach Take-Profit/Stop-Loss anhalten (Standard: ja) */
  pauseOnClose?: boolean;
  /** Indikatoren, deren Pause-Marker die Wiedergabe anhalten (leer = aus) */
  watch?: { id: string; params: Record<string, unknown> }[];
  /** Startgeschwindigkeit */
  defaultSpeed?: number;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Backtest-Sitzung: starten, Schritte, Wiedergabe (Play/Pause mit Geschwindigkeit) und Beenden.
 * Anfragen laufen strikt nacheinander, auch bei schneller Wiedergabe; Fehler (fehlende Daten, abgelaufene
 * Sitzung) stoppen die Wiedergabe und werden als Text gemeldet, nie als Absturz.
 */
export function useReplay({
  timeframe,
  onCandles,
  pauseOnClose = true,
  watch,
  defaultSpeed,
}: Options) {
  const [state, setState] = useState<ReplayState | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(DEFAULT_SPEED);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tradesInfo, setTradesInfo] = useState<{
    trades: ReplayTrade[];
    stats: ReplayStats;
  } | null>(null);
  const [rewindCount, setRewindCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  // erhöht sich je Sprung: der Chart scrollt dann an die neue letzte Kerze
  const [jumpCount, setJumpCount] = useState(0);
  // Review-Modus: gespeicherten Backtest ansehen, ohne ihn fortzusetzen (Schritte/Handel gesperrt)
  const [reviewing, setReviewing] = useState(false);
  const reviewRef = useRef(false);
  reviewRef.current = reviewing;
  // Sprung des Charts zu einem Zeitpunkt (Trade anklicken); n erzwingt erneutes Springen zur selben Zeit
  const [focus, setFocus] = useState<{ time: number; n: number } | null>(null);
  const focusTime = useCallback(
    (time: number) => setFocus((f) => ({ time, n: (f?.n ?? 0) + 1 })),
    [],
  );

  const idRef = useRef<string | null>(null);
  // Ungespeicherte Handelsänderungen (überlebt ein Neuladen der Seite)
  const [dirty, setDirtyState] = useState(false);
  const setDirty = useCallback((v: boolean) => {
    setDirtyState(v);
    try {
      if (v && idRef.current) sessionStorage.setItem(UNSAVED_KEY, idRef.current);
      else sessionStorage.removeItem(UNSAVED_KEY);
    } catch {
      /* sessionStorage nicht verfügbar */
    }
  }, []);
  // Aktion, die den laufenden Backtest beenden würde und auf die Rückfrage wartet
  const [pendingEnd, setPendingEnd] = useState<{ run: () => void } | null>(null);
  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;
  const onCandlesRef = useRef(onCandles);
  onCandlesRef.current = onCandles;
  const stepping = useRef(false);
  const pauseOnCloseRef = useRef(pauseOnClose);
  pauseOnCloseRef.current = pauseOnClose;
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const speedInit = useRef(false);
  useEffect(() => {
    if (defaultSpeed && !speedInit.current) {
      speedInit.current = true;
      setSpeed(defaultSpeed);
    }
  }, [defaultSpeed]);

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
        try {
          setDirtyState(sessionStorage.getItem(UNSAVED_KEY) === s.id);
        } catch {
          /* ignorieren */
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) remember(null);
        void e;
      });
    return () => controller.abort();
  }, []);

  const start = useCallback(
    async (input: ReplayStartInput): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const previous = idRef.current;
        const s = await api.createReplay(input);
        if (previous) api.deleteReplay(previous).catch(() => {});
        remember(s.id);
        setDirty(false);
        setPlaying(false);
        setReviewing(false);
        setState(s);
        return true;
      } catch (e) {
        setError(message(e, "Backtest konnte nicht gestartet werden"));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const resume = useCallback(
    async (
      runId: number,
      opts?: { review?: boolean; focus?: number },
    ): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const previous = idRef.current;
        const s = await api.resumeBacktest(runId);
        if (previous) api.deleteReplay(previous).catch(() => {});
        remember(s.id);
        setDirty(false);
        setPlaying(false);
        setState(s);
        setReviewing(opts?.review === true);
        if (opts?.focus !== undefined) focusTime(opts.focus);
        return true;
      } catch (e) {
        setError(message(e, "Backtest konnte nicht fortgesetzt werden"));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const stop = useCallback(() => {
    setReviewing(false);
    const id = idRef.current;
    remember(null);
    setDirty(false);
    setPlaying(false);
    setState(null);
    setError(null);
    if (id) api.deleteReplay(id).catch(() => {});
  }, []);

  const step = useCallback(async (unit: "m1" | "candle", steps = 1) => {
    const id = idRef.current;
    if (!id || stepping.current || reviewRef.current) return null;
    stepping.current = true;
    const requestedTf = timeframeRef.current;
    try {
      const res = await api.stepReplay(id, {
        steps,
        unit,
        timeframe: requestedTf,
        watch: watchRef.current?.length ? watchRef.current : undefined,
      });
      if (idRef.current !== id) return null; // inzwischen beendet oder ersetzt
      setState(res.state);
      // Nur übernehmen, wenn der Timeframe inzwischen nicht gewechselt wurde (sonst lädt der Chart neu)
      if (requestedTf === timeframeRef.current && res.candles.length > 0)
        onCandlesRef.current(res.candles);
      if (res.state.ended) setPlaying(false);
      if (res.closed.length > 0) {
        setToast(
          res.closed
            .map((t) => describeClosed(t, res.state.currency))
            .join(" · "),
        );
        // Stopp/Ziel getroffen: Wiedergabe anhalten (einstellbar), damit man den Trade ansehen kann
        if (pauseOnCloseRef.current) setPlaying(false);
      }
      if (res.pauses && res.pauses.length > 0 && watchRef.current?.length) {
        setToast(
          `Pause: ${res.pauses[res.pauses.length - 1].text || "Indikator-Stopppunkt"}`,
        );
        setPlaying(false);
      }
      return res;
    } catch (e) {
      setPlaying(false);
      if (e instanceof ApiError && e.status === 404) {
        remember(null);
        setState(null);
        setError(
          "Die Backtest-Sitzung ist abgelaufen (Backend neu gestartet?). Bitte neu starten.",
        );
      } else {
        setError(message(e, "Schritt fehlgeschlagen"));
      }
      return null;
    } finally {
      stepping.current = false;
    }
  }, []);

  /** Zurückspringen (−1 Min / −1 Kerze); der Chart lädt die Kerzen danach neu (rewindCount). */
  const rewind = useCallback(async (unit: "m1" | "candle", steps = 1) => {
    const id = idRef.current;
    if (!id || stepping.current || reviewRef.current) return null;
    stepping.current = true;
    setPlaying(false);
    setError(null);
    try {
      const res = await api.rewindReplay(id, {
        steps,
        unit,
        timeframe: timeframeRef.current,
      });
      if (idRef.current !== id) return null;
      setState(res.state);
      setRewindCount((n) => n + 1);
      return res;
    } catch (e) {
      setError(message(e, "Zurückspringen fehlgeschlagen"));
      return null;
    } finally {
      stepping.current = false;
    }
  }, []);

  /** Zu einer im Chart angeklickten Kerze zurückspringen; sie ist danach die letzte sichtbare. */
  const jumpTo = useCallback(async (time: number) => {
    const id = idRef.current;
    if (!id || reviewRef.current) return false;
    if (stepping.current) return false;
    stepping.current = true;
    setPlaying(false);
    setError(null);
    try {
      const res = await api.rewindReplay(id, {
        unit: "to",
        to: time,
        timeframe: timeframeRef.current,
      });
      if (idRef.current !== id) return false;
      setState(res.state);
      setRewindCount((n) => n + 1);
      setJumpCount((n) => n + 1);
      return true;
    } catch (e) {
      setError(message(e, "Springen fehlgeschlagen"));
      return false;
    } finally {
      stepping.current = false;
    }
  }, []);

  // Trade-Liste und Statistik nachladen, wenn sich die Zahl der Trades oder das Startkapital ändert
  const tradesKey = state
    ? `${state.id}|${state.trades_count}|${state.initial_balance}`
    : "";
  useEffect(() => {
    if (!tradesKey) {
      setTradesInfo(null);
      return;
    }
    const controller = new AbortController();
    const id = tradesKey.split("|")[0];
    api
      .replayTrades(id)
      .then((r) => {
        if (!controller.signal.aborted)
          setTradesInfo({ trades: r.trades, stats: r.stats });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [tradesKey]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  const refresh = useCallback(async () => {
    const id = idRef.current;
    if (!id) return;
    try {
      const s = await api.replayState(id);
      if (idRef.current === id) setState(s);
    } catch {
      /* nächster Schritt meldet Probleme */
    }
  }, []);

  /** Führt eine Handelsaktion aus; Fehler (ungültiger Stopp usw.) werden als Text gemeldet. */
  const act = useCallback(
    async <T>(fn: (id: string) => Promise<T>): Promise<T | null> => {
      const id = idRef.current;
      if (!id) return null;
      if (reviewRef.current) {
        setError("Review-Modus: erst „Hier fortsetzen“ drücken.");
        return null;
      }
      setError(null);
      try {
        const res = await fn(id);
        setDirty(true);
        await refresh();
        return res;
      } catch (e) {
        setError(message(e, "Aktion fehlgeschlagen"));
        return null;
      }
    },
    [refresh],
  );

  const openPosition = useCallback(
    async (o: BuiltOrder) =>
      (await act((id) =>
        api.openPosition(id, {
          side: o.side,
          lots: o.lots,
          sl: o.sl,
          tp: o.tp,
        }),
      )) !== null,
    [act],
  );
  const modifyPosition = useCallback(
    async (pid: string, body: { sl?: number | null; tp?: number | null }) =>
      (await act((id) => api.modifyPosition(id, pid, body))) !== null,
    [act],
  );
  const closePosition = useCallback(
    async (pid: string) => {
      const t = await act((id) => api.closePosition(id, pid));
      if (t) setToast(describeClosed(t, state?.currency ?? ""));
      return t !== null;
    },
    [act, state?.currency],
  );
  const deleteTrade = useCallback(
    async (tradeId: string) => (await act((id) => api.deleteReplayTrade(id, tradeId))) !== null,
    [act],
  );
  const setBalance = useCallback(
    async (n: number) =>
      (await act((id) => api.setReplayAccount(id, n))) !== null,
    [act],
  );
  const save = useCallback(
    async (name: string): Promise<SavedBacktest | null> => {
      const saved = await act((id) => api.saveBacktest(id, { name }));
      if (saved) setDirty(false);
      return saved;
    },
    [act, setDirty],
  );

  // Speichern geht nur mit Trades oder offenen Positionen
  const unsaved =
    dirty && !!state && (state.trades_count > 0 || state.positions.length > 0);
  const unsavedRef = useRef(unsaved);
  unsavedRef.current = unsaved;
  /** Führt `run` sofort aus oder fragt vorher nach, wenn dabei Ergebnisse verloren gingen. */
  const guardEnd = useCallback((run: () => void) => {
    if (!unsavedRef.current) return run();
    setPlaying(false);
    setError(null);
    setPendingEnd({ run });
  }, []);
  const cancelEnd = useCallback(() => setPendingEnd(null), []);
  const confirmEnd = () => {
    setPendingEnd(null);
    pendingEnd?.run();
  };

  // Tab schließen / Seite neu laden
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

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

  // Fortschritt beim Nachladen fehlender Historie (solange ein Start/Fortsetzen läuft)
  const [loadingNote, setLoadingNote] = useState<string | null>(null);
  useEffect(() => {
    if (!busy) {
      setLoadingNote(null);
      return;
    }
    let alive = true;
    const poll = () =>
      api
        .historyStatus()
        .then((h) => {
          if (!alive) return;
          setLoadingNote(
            h.loading
              ? `Lade Historie für ${h.symbol ?? "Symbol"} nach … ${Math.round(h.elapsed_s)} s (max. ${Math.round(h.max_s)} s)`
              : null,
          );
        })
        .catch(() => {});
    const t = setInterval(poll, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [busy]);

  return {
    state,
    loadingNote,
    playing,
    speed,
    busy,
    error,
    toast,
    tradesInfo,
    setSpeed,
    setPlaying: (v: boolean) => {
      if (!reviewRef.current) setPlaying(v);
    },
    reviewing,
    continueFromReview: () => setReviewing(false),
    focus,
    focusTime,
    start,
    resume,
    stop,
    step,
    rewind,
    rewindCount,
    jumpTo,
    jumpCount,
    openPosition,
    modifyPosition,
    closePosition,
    deleteTrade,
    setBalance,
    save,
    unsaved,
    pendingEnd: pendingEnd !== null,
    guardEnd,
    cancelEnd,
    confirmEnd,
    setError,
    clearError: () => setError(null),
  };
}

/** Wert höchstens alle `ms` Millisekunden weitergeben (z. B. um Indikatoren bei schneller Wiedergabe zu schonen). */
export function useThrottledValue<T>(
  value: T,
  ms: number,
  enabled: boolean,
): T {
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
