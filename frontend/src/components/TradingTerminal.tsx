"use client";

import { useEffect, useRef, useState } from "react";
import { Chart, type ChartHandle, type LoadState } from "@/components/Chart";
import { OhlcLegend } from "@/components/OhlcLegend";
import { PriceBox } from "@/components/PriceBox";
import { StatusBadge, describeConnection } from "@/components/StatusBadge";
import { SymbolPicker } from "@/components/SymbolPicker";
import { TimeframeBar } from "@/components/TimeframeBar";
import { useMarketStream } from "@/hooks/useMarketStream";
import { api } from "@/lib/api";
import { TIMEFRAMES, type Candle, type ConnectionState, type OhlcBar, type Tick, type Timeframe } from "@/lib/types";

const RETRY_MS = 3000;
const IDLE_LOAD: LoadState = { loading: false, error: null, retryable: false };

interface TerminalProps {
  username: string;
  authEnabled: boolean;
  onLogout: () => void;
}

export function TradingTerminal({ username, authEnabled, onLogout }: TerminalProps) {
  const [symbol, setSymbol] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>("M5");
  const [restored, setRestored] = useState(false);
  const [digits, setDigits] = useState(5);
  const [tick, setTick] = useState<Tick | null>(null);
  const [hovered, setHovered] = useState<OhlcBar | null>(null);
  const [lastCandle, setLastCandle] = useState<Candle | null>(null);
  const [load, setLoad] = useState<LoadState>(IDLE_LOAD);
  const [reloadKey, setReloadKey] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const chartRef = useRef<ChartHandle>(null);

  const { wsState, status } = useMarketStream({
    symbol,
    timeframe,
    onTick: setTick,
    onCandle: (candle) => chartRef.current?.applyCandle(candle),
    onOpen: ({ reconnect }) => {
      if (reconnect) setReloadKey((k) => k + 1); // Lücken nach Verbindungsabbruch schließen
    },
    onStreamError: (e) => setStreamError(e.message),
  });
  const providerState = status?.state;
  const connected = wsState === "open" && providerState === "connected";

  // zuletzt gewähltes Symbol/Timeframe wiederherstellen
  useEffect(() => {
    try {
      const storedSymbol = localStorage.getItem("tc-symbol");
      const storedTf = localStorage.getItem("tc-timeframe");
      if (storedSymbol) setSymbol(storedSymbol);
      if (storedTf && (TIMEFRAMES as readonly string[]).includes(storedTf)) setTimeframe(storedTf as Timeframe);
    } catch {
      /* localStorage nicht verfügbar */
    }
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!restored) return;
    try {
      if (symbol) localStorage.setItem("tc-symbol", symbol);
      localStorage.setItem("tc-timeframe", timeframe);
    } catch {
      /* ignorieren */
    }
  }, [symbol, timeframe, restored]);

  // Standard-Symbol wählen, sobald MT5 verbunden ist
  useEffect(() => {
    if (!restored || symbol || providerState !== "connected") return;
    const controller = new AbortController();
    (async () => {
      try {
        let list = await api.symbols({ visibleOnly: true, limit: 200 }, controller.signal);
        if (list.length === 0) list = await api.symbols({ limit: 200 }, controller.signal);
        const pick = list.find((s) => s.name === "EURUSD") ?? list[0];
        if (pick) {
          setSymbol(pick.name);
          setDigits(pick.digits);
        }
      } catch {
        /* nächster Statuswechsel versucht es erneut */
      }
    })();
    return () => controller.abort();
  }, [restored, symbol, providerState]);

  // Nachkommastellen des gewählten Symbols
  useEffect(() => {
    if (!symbol || providerState !== "connected") return;
    const controller = new AbortController();
    api
      .symbols({ search: symbol, limit: 20 }, controller.signal)
      .then((list) => {
        const info = list.find((s) => s.name === symbol);
        if (info) setDigits(info.digits);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [symbol, providerState]);

  // Historie neu laden, wenn MT5 nach einem Ausfall wieder verbunden ist
  const previousState = useRef<ConnectionState | undefined>(undefined);
  useEffect(() => {
    const prev = previousState.current;
    if (providerState === "connected" && prev && prev !== "connected") setReloadKey((k) => k + 1);
    previousState.current = providerState;
  }, [providerState]);

  // Vorübergehende Ladefehler automatisch wiederholen
  useEffect(() => {
    if (!load.error || !load.retryable) return;
    const timer = setTimeout(() => setReloadKey((k) => k + 1), RETRY_MS);
    return () => clearTimeout(timer);
  }, [load]);

  const changeSymbol = (name: string, newDigits: number) => {
    if (name === symbol) return;
    setSymbol(name);
    setDigits(newDigits);
    setTick(null);
    setStreamError(null);
  };

  const changeTimeframe = (tf: Timeframe) => {
    if (tf === timeframe) return;
    setTimeframe(tf);
    setStreamError(null);
  };

  const legendBar: OhlcBar | null = hovered ?? lastCandle;
  const connection = describeConnection(wsState, status);
  const overlay = !symbol
    ? { title: connected ? "Symbol wird gewählt …" : connection.label, text: connection.detail || "Bitte Symbol wählen." }
    : load.error
      ? { title: load.error, text: load.retryable ? "Neuer Versuch läuft automatisch …" : "" }
      : streamError
        ? { title: streamError, text: "" }
        : load.loading && !lastCandle
          ? { title: "Lade Kerzen …", text: "" }
          : null;

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-panel px-3">
        <span className="mr-2 text-sm font-bold tracking-tight text-accent">TradingCharts</span>
        <SymbolPicker value={symbol} enabled={connected} onSelect={(s) => changeSymbol(s.name, s.digits)} />
        <div className="mx-1 h-5 w-px bg-border" />
        <TimeframeBar value={timeframe} onChange={changeTimeframe} />
        <div className="mx-1 h-5 w-px bg-border" />
        <button
          type="button"
          disabled
          title="Indikatoren folgen in einer späteren Version"
          className="rounded px-2 py-1 text-xs text-muted opacity-60"
        >
          ƒx Indikatoren
        </button>
        <div className="ml-auto flex items-center gap-5">
          <PriceBox tick={tick} digits={digits} />
          <StatusBadge wsState={wsState} status={status} />
          {authEnabled && (
            <button
              type="button"
              onClick={onLogout}
              title={`Angemeldet als ${username}`}
              className="rounded px-2 py-1 text-xs text-muted hover:bg-hover hover:text-text"
            >
              Abmelden
            </button>
          )}
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        <Chart
          ref={chartRef}
          symbol={symbol}
          timeframe={timeframe}
          digits={digits}
          reloadKey={reloadKey}
          onHover={setHovered}
          onLastCandle={setLastCandle}
          onLoadState={setLoad}
        />
        <OhlcLegend symbol={symbol} timeframe={timeframe} bar={legendBar} digits={digits} />
        {overlay && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div
              className="pointer-events-auto max-w-md rounded-md border border-border bg-panel/95 px-5 py-4 text-center shadow-xl"
              data-testid="chart-overlay"
            >
              <div className="text-sm font-medium">{overlay.title}</div>
              {overlay.text && <div className="mt-1 text-xs text-muted">{overlay.text}</div>}
              {load.error && !load.retryable && symbol && (
                <button
                  type="button"
                  onClick={() => setReloadKey((k) => k + 1)}
                  className="mt-3 rounded bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90"
                >
                  Erneut versuchen
                </button>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
