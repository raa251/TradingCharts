"use client";

import { getTzMode, loadTzMode, setTzMode } from "@/lib/timezone";
import { PREFERRED_SYMBOL, pickDefaultSymbol } from "@/lib/defaultSymbol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chart, type ChartHandle, type LoadState } from "@/components/Chart";
import { OhlcLegend } from "@/components/OhlcLegend";
import { PriceBox } from "@/components/PriceBox";
import { StatusBadge, describeConnection } from "@/components/StatusBadge";
import { SymbolPicker } from "@/components/SymbolPicker";
import { TimeframeBar } from "@/components/TimeframeBar";
import { AlertsPanel } from "@/components/AlertsPanel";
import { IndicatorPanel } from "@/components/IndicatorPanel";
import { SettingsPanel } from "@/components/SettingsPanel";
import { usePrefs } from "@/hooks/usePrefs";
import { useUsageHeartbeat } from "@/hooks/useUsageHeartbeat";
import { DrawingToolbar } from "@/components/DrawingToolbar";
import { PositionDialog } from "@/components/PositionDialog";
import { ReplayBar } from "@/components/ReplayBar";
import { ReplayPanel } from "@/components/ReplayPanel";
import { EndReplayDialog } from "@/components/EndReplayDialog";
import { IndicatorLegend } from "@/components/IndicatorLegend";
import { useChartTheme } from "@/hooks/useChartTheme";
import { useDrawings } from "@/hooks/useDrawings";
import { useFavorites } from "@/hooks/useFavorites";
import { useIndicators } from "@/hooks/useIndicators";
import { useMarketStream } from "@/hooks/useMarketStream";
import { useRiskAccount } from "@/hooks/useRiskAccount";
import { useReplay, useThrottledValue } from "@/hooks/useReplay";
import { api } from "@/lib/api";
import { lotsForRisk, type ContractInfo } from "@/lib/risk";
import type { ReplayState } from "@/lib/types";
import { tpFromRr, withFixedRr } from "@/lib/rr";
import { DEFAULT_TICKET, buildOrder, type Ticket } from "@/lib/ticket";
import {
  DEFAULT_DRAW_COLOR,
  type Drawing,
  type DrawingType,
} from "@/lib/drawings";
import {
  TIMEFRAMES,
  type Candle,
  type ConnectionState,
  type OhlcBar,
  type Tick,
  type Timeframe,
} from "@/lib/types";

type PanelName = "indicators" | "alerts" | "appearance" | "backtest";
const PANEL_TITLES: Record<PanelName, string> = {
  indicators: "Indikatoren",
  alerts: "Alarme",
  appearance: "Einstellungen",
  backtest: "Backtest",
};

const RETRY_MS = 3000;
const IDLE_LOAD: LoadState = { loading: false, error: null, retryable: false };

interface TerminalProps {
  username: string;
  authEnabled: boolean;
  onLogout: () => void;
}

export function TradingTerminal({
  username,
  authEnabled,
  onLogout,
}: TerminalProps) {
  const [symbol, setSymbol] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>("M5");
  const [restored, setRestored] = useState(false);
  const [digits, setDigits] = useState(5);
  const [contractInfo, setContractInfo] = useState<ContractInfo | null>(null);
  const { account, setAccount } = useRiskAccount();
  const [positionDialog, setPositionDialog] = useState<string | null>(null);
  const [tick, setTick] = useState<Tick | null>(null);
  const [hovered, setHovered] = useState<OhlcBar | null>(null);
  const [lastCandle, setLastCandle] = useState<Candle | null>(null);
  const [load, setLoad] = useState<LoadState>(IDLE_LOAD);
  const [reloadKey, setReloadKey] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const chartRef = useRef<ChartHandle>(null);
  const { favorites, toggle: toggleFavorite } = useFavorites();
  const { theme, setTheme, reset: resetTheme } = useChartTheme();

  const dr = useDrawings(symbol);
  const contract: ContractInfo = useMemo(
    () => contractInfo ?? { digits },
    [contractInfo, digits],
  );
  const [drawTool, setDrawTool] = useState<DrawingType | null>(null);
  const [selectedDrawing, setSelectedDrawing] = useState<string | null>(null);
  const [drawToolsVisible, setDrawToolsVisible] = useState(true);
  useEffect(() => {
    loadTzMode();
    setTzMode(getTzMode()); // Abonnenten (Chart) nach dem Laden benachrichtigen
  }, []);
  useEffect(() => {
    try {
      if (localStorage.getItem("tc-draw-tools") === "0")
        setDrawToolsVisible(false);
    } catch {
      /* ignorieren */
    }
  }, []);
  const toggleDrawTools = () => {
    const next = !drawToolsVisible;
    setDrawToolsVisible(next);
    if (!next) setDrawTool(null);
    try {
      localStorage.setItem("tc-draw-tools", next ? "1" : "0");
    } catch {
      /* ignorieren */
    }
  };
  const [drawStyle, setDrawStyle] = useState({
    color: DEFAULT_DRAW_COLOR,
    width: 2,
  });
  const {
    add: addDrawing,
    replaceAll: replaceDrawings,
    remove: removeDrawing,
  } = dr;
  const drawingCallbacks = useMemo(
    () => ({
      onCreate: (d: Drawing) => {
        addDrawing(d);
        setSelectedDrawing(d.id);
      },
      onChange: (list: Drawing[]) => replaceDrawings(list),
      onSelect: setSelectedDrawing,
      onToolDone: () => setDrawTool(null),
      onDelete: (id: string) => {
        removeDrawing(id);
        setSelectedDrawing(null);
      },
      askText: () => window.prompt("Text:"),
      onActivate: (id: string) => setPositionDialog(id),
    }),
    [addDrawing, replaceDrawings, removeDrawing],
  );
  useEffect(() => {
    setSelectedDrawing(null);
    setDrawTool(null);
    setPositionDialog(null);
    setContractInfo(null);
  }, [symbol]);
  const pickColor = useCallback(
    (color: string) => {
      setDrawStyle((s) => ({ ...s, color }));
      if (selectedDrawing)
        replaceDrawings(
          dr.drawings.map((d) =>
            d.id === selectedDrawing ? { ...d, color } : d,
          ),
        );
    },
    [selectedDrawing, replaceDrawings, dr.drawings],
  );

  const { prefs, setPrefs } = usePrefs();
  const [watchList, setWatchList] = useState<
    { id: string; params: Record<string, unknown> }[]
  >([]);
  const replay = useReplay({
    timeframe,
    pauseOnClose: prefs.pauseOnClose,
    defaultSpeed: prefs.defaultSpeed,
    watch: prefs.pauseOnIndicator ? watchList : undefined,
    onCandles: (cs) => cs.forEach((c) => chartRef.current?.applyCandle(c)),
  });
  const [ticket, setTicket] = useState<Ticket>(DEFAULT_TICKET);
  // Entwurf (Chart-Modus): SL/TP werden VOR dem Entern im Chart gezogen, die Lotsize folgt live aus dem SL
  const [draft, setDraft] = useState<{ side: "long" | "short"; sl: number; tp: number } | null>(null);
  const balanceNow = replay.tradesInfo?.stats.final_balance ?? replay.state?.initial_balance ?? 0;
  const draftLots = (d: { sl: number }): number | null => {
    const st = replay.state;
    if (!st) return null;
    if (!ticket.autoLots) return ticket.lots > 0 ? ticket.lots : null;
    return lotsForRisk({ balance: balanceNow, riskPct: account.riskPct, currency: "" }, Math.abs(st.price - d.sl), contract);
  };
  // bei fixem RR ergibt sich das Ziel des Entwurfs immer aus dessen Stopp
  const draftTp = (d: { side: "long" | "short"; sl: number; tp: number }): number =>
    (replay.state && tpFromRr(d.side, replay.state.price, d.sl, prefs.fixedRr, replay.state.digits)) ?? d.tp;
  const confirmDraft = async () => {
    if (!draft) return;
    const lots = draftLots(draft);
    if (lots === null || !(lots > 0)) return replay.setError("Lotsize konnte nicht berechnet werden (SL-Abstand prüfen).");
    if (await replay.openPosition({ side: draft.side, lots, sl: draft.sl, tp: draftTp(draft) })) setDraft(null);
  };
  const replayIdForDraft = replay.state?.id ?? null;
  useEffect(() => setDraft(null), [replayIdForDraft, symbol]);
  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDraft(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft]);
  const chartState: ReplayState | null = useMemo(() => {
    const st = replay.state;
    if (!st || !draft) return st;
    const lots = draftLots(draft) ?? 0;
    return {
      ...st,
      positions: [
        ...st.positions,
        { id: "__draft", side: draft.side, lots, entry_time: st.now_time, entry_price: st.price, sl: draft.sl, tp: draftTp(draft), price: st.price, pnl: 0, pips: 0 },
      ],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay.state, draft, ticket.autoLots, ticket.lots, account.riskPct, balanceNow, contract, prefs.fixedRr]);

  const placeOrder = (side: "long" | "short") => {
    const st = replay.state;
    if (!st) return;
    const balance =
      replay.tradesInfo?.stats.final_balance ?? st.initial_balance;
    const order = buildOrder(
      side,
      { ...ticket, rr: prefs.fixedRr },
      st.price,
      st.pip_size,
      st.digits,
      contract,
      balance,
      account.riskPct,
    );
    if ("error" in order) replay.setError(order.error);
    else if (ticket.slTpMode === "chart" && order.sl !== null && order.tp !== null) setDraft({ side, sl: order.sl, tp: order.tp });
    else void replay.openPosition(order);
  };
  const modifyLevels = (pid: string, change: { sl?: number | null; tp?: number | null }) => {
    const st = replay.state;
    const pos = st?.positions.find((p) => p.id === pid);
    if (st && pos) void replay.modifyPosition(pid, withFixedRr(pos, change, prefs.fixedRr, st.price, st.digits));
  };
  const replayId = replay.state?.id ?? null;
  const replayActive = replayId !== null;
  // "Zu Kerze springen": nächster Klick im Chart wählt das Ziel
  const [picking, setPicking] = useState(false);
  const startPicking = (on: boolean) => {
    setPicking(on);
    if (on) {
      replay.setPlaying(false);
      replay.clearError();
      setDrawTool(null);
      setDraft(null);
    }
  };
  // Wiedergabe, Review, Ende oder Symbolwechsel brechen die Auswahl ab
  useEffect(() => setPicking(false), [replayId, symbol, replay.playing, replay.reviewing]);
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPicking(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);
  useUsageHeartbeat(replayActive ? "backtest" : "chart", replayId, replay.playing);
  const replayActiveRef = useRef(false);
  replayActiveRef.current = replayActive;

  const { wsState, status } = useMarketStream({
    symbol,
    timeframe,
    onTick: setTick,
    onCandle: (candle) => {
      if (!replayActiveRef.current) chartRef.current?.applyCandle(candle); // im Backtest keine Live-Kerzen
    },
    onOpen: ({ reconnect }) => {
      if (reconnect) setReloadKey((k) => k + 1); // Lücken nach Verbindungsabbruch schließen
    },
    onStreamError: (e) => setStreamError(e.message),
  });
  const providerState = status?.state;
  const connected = wsState === "open" && providerState === "connected";

  // Bei schneller Wiedergabe Indikatoren höchstens alle 800 ms neu berechnen
  const replayBarKey = useThrottledValue(
    replay.state?.cursor_time ?? null,
    800,
    replayActive,
  );

  const ind = useIndicators({
    symbol,
    timeframe,
    connected: connected || replayActive,
    barKey: replayActive ? replayBarKey : (lastCandle?.time ?? null),
    reloadKey,
    replayId,
  });

  // Sichtbare Indikatoren, deren Pause-Marker den Backtest anhalten können (der Server prüft nur Marker mit pause)
  const watchKey = JSON.stringify(
    ind.items
      .filter((i) => i.visible)
      .slice(0, 5)
      .map((i) => [i.id, i.params]),
  );
  useEffect(() => {
    setWatchList(
      (JSON.parse(watchKey) as [string, Record<string, unknown>][]).map(
        ([id, params]) => ({ id, params }),
      ),
    );
  }, [watchKey]);

  // zuletzt gewähltes Symbol/Timeframe wiederherstellen
  useEffect(() => {
    try {
      const storedSymbol = localStorage.getItem("tc-symbol");
      const storedTf = localStorage.getItem("tc-timeframe");
      if (storedSymbol) setSymbol(storedSymbol);
      if (storedTf && (TIMEFRAMES as readonly string[]).includes(storedTf))
        setTimeframe(storedTf as Timeframe);
    } catch {
      /* localStorage nicht verfügbar */
    }
    try {
      const params = new URLSearchParams(window.location.search);
      const qSymbol = params.get("symbol");
      const qTf = params.get("tf");
      if (qSymbol && /^[\w.#+\-]{1,32}$/.test(qSymbol)) setSymbol(qSymbol);
      if (qTf && (TIMEFRAMES as readonly string[]).includes(qTf))
        setTimeframe(qTf as Timeframe);
      if (qSymbol || qTf)
        window.history.replaceState(null, "", window.location.pathname);
    } catch {
      /* ignorieren */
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
        // Gold bevorzugt – auch wenn es nicht im Market Watch sichtbar ist, deshalb gezielt suchen
        const gold = await api.symbols(
          { search: PREFERRED_SYMBOL, limit: 20 },
          controller.signal,
        );
        let list = gold;
        if (
          !pickDefaultSymbol(gold)
            ?.name.toUpperCase()
            .startsWith(PREFERRED_SYMBOL)
        ) {
          list = await api.symbols(
            { visibleOnly: true, limit: 200 },
            controller.signal,
          );
          if (list.length === 0)
            list = await api.symbols({ limit: 200 }, controller.signal);
        }
        const pick = pickDefaultSymbol(list, favorites);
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
        if (info) {
          setDigits(info.digits);
          setContractInfo(info);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [symbol, providerState]);

  // Historie neu laden, wenn MT5 nach einem Ausfall wieder verbunden ist
  const previousState = useRef<ConnectionState | undefined>(undefined);
  useEffect(() => {
    const prev = previousState.current;
    if (providerState === "connected" && prev && prev !== "connected")
      setReloadKey((k) => k + 1);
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
    const apply = () => {
      if (replayActive) replay.stop(); // Backtest gehört zu einem Symbol
      setSymbol(name);
      setDigits(newDigits);
      setTick(null);
      setStreamError(null);
    };
    replay.guardEnd(apply);
  };

  const changeTimeframe = (tf: Timeframe) => {
    if (tf === timeframe) return;
    setTimeframe(tf);
    setStreamError(null);
  };

  const legendBar: OhlcBar | null = hovered ?? lastCandle;
  const connection = describeConnection(wsState, status);
  const overlay = !symbol
    ? {
        title: connected ? "Symbol wird gewählt …" : connection.label,
        text: connection.detail || "Bitte Symbol wählen.",
      }
    : load.error
      ? {
          title: load.error,
          text: load.retryable ? "Neuer Versuch läuft automatisch …" : "",
        }
      : streamError
        ? { title: streamError, text: "" }
        : load.loading && !lastCandle
          ? { title: "Lade Kerzen …", text: "" }
          : null;

  const togglePanel = (name: PanelName) =>
    setPanel((p) => (p === name ? null : name));
  const screenshotButton = (
    <button
      type="button"
      title="Screenshot des Charts lokal speichern"
      aria-label="Screenshot"
      onClick={() => void chartRef.current?.screenshot().catch(() => replay.setError("Screenshot fehlgeschlagen"))}
      className="shrink-0 rounded px-2 py-1 text-xs text-muted hover:bg-hover hover:text-text"
    >
      📷
    </button>
  );
  const panelButton = (name: PanelName, label: string, badge?: number) => (
    <button
      type="button"
      onClick={() => togglePanel(name)}
      aria-pressed={panel === name}
      className={`shrink-0 rounded px-2 py-1 text-xs ${panel === name ? "bg-accent/20 text-accent" : "text-text hover:bg-hover"}`}
    >
      {label}
      {badge ? <span className="ml-1 text-muted">{badge}</span> : null}
    </button>
  );

  return (
    <div className="flex h-dvh flex-col">
      <header className="shrink-0 border-b border-border bg-panel pt-[env(safe-area-inset-top)]">
        <div className="flex h-11 items-center gap-2 px-3 md:h-12">
          <span className="mr-1 hidden text-sm font-bold tracking-tight text-accent sm:inline">
            TradingCharts
          </span>
          <SymbolPicker
            value={symbol}
            enabled={connected}
            onSelect={(s) => changeSymbol(s.name, s.digits)}
            favorites={favorites}
            onToggleFavorite={toggleFavorite}
          />
          <div className="hidden h-5 w-px bg-border md:block" />
          <div className="hidden md:block">
            <TimeframeBar value={timeframe} onChange={changeTimeframe} />
          </div>
          <div className="hidden h-5 w-px bg-border md:block" />
          <div className="hidden md:flex md:gap-1">
            {panelButton(
              "indicators",
              "ƒx Indikatoren",
              ind.items.length || undefined,
            )}
            {panelButton("alerts", "🔔 Alarme")}
            {panelButton("backtest", "⏪ Backtest")}
            {screenshotButton}
          </div>
          <div className="ml-auto flex items-center gap-3 md:gap-5">
            <PriceBox tick={replayActive ? null : tick} digits={digits} />
            <StatusBadge wsState={wsState} status={status} />
            <div className="hidden md:block">
              {panelButton("appearance", "⚙ Einstellungen")}
            </div>
            {authEnabled && (
              <button
                type="button"
                onClick={() => replay.guardEnd(onLogout)}
                title={`Angemeldet als ${username}`}
                className="hidden rounded px-2 py-1 text-xs text-muted hover:bg-hover hover:text-text md:block"
              >
                Abmelden
              </button>
            )}
          </div>
        </div>
        {/* Mobil: zweite Zeile mit Timeframes und Panels, seitlich scrollbar */}
        <div className="flex items-center gap-2 overflow-x-auto border-t border-border px-3 py-1 md:hidden">
          <TimeframeBar value={timeframe} onChange={changeTimeframe} />
          <div className="h-5 w-px shrink-0 bg-border" />
          {panelButton("indicators", "ƒx", ind.items.length || undefined)}
          {panelButton("alerts", "🔔")}
          {panelButton("appearance", "⚙")}
          {panelButton("backtest", "⏪")}
          {screenshotButton}
          {authEnabled && (
            <button
              type="button"
              onClick={() => replay.guardEnd(onLogout)}
              className="shrink-0 rounded px-2 py-1 text-xs text-muted"
            >
              Abmelden
            </button>
          )}
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Chart-Bereich: schrumpft, wenn rechts/unten ein Panel angedockt ist (Preisachse bleibt sichtbar) */}
        <div className="relative min-h-0 min-w-0 flex-1">
          <Chart
            ref={chartRef}
            symbol={symbol}
            timeframe={timeframe}
            digits={digits}
            reloadKey={reloadKey + replay.rewindCount}
            onHover={setHovered}
            onLastCandle={setLastCandle}
            onLoadState={setLoad}
            indicators={ind.renderItems}
            theme={theme}
            replayId={replayId}
            replayState={chartState}
            replayTrades={replay.tradesInfo?.trades}
            focus={replay.focus}
            jumpCount={replay.jumpCount}
            onPickCandle={
              picking
                ? (time) => {
                    // bei ungültiger Wahl bleibt der Modus aktiv, die Meldung steht in der Steuerleiste
                    void replay.jumpTo(time).then((ok) => ok && setPicking(false));
                  }
                : null
            }
            autoScaleOnChange={prefs.autoScaleOnChange}
            tradeBackground={{
              enabled: prefs.tradeBg,
              color: prefs.tradeBgColor,
            }}
            onModifyPosition={(pid, field, price) =>
              pid === "__draft"
                ? setDraft((d) => (d ? { ...d, [field]: price } : d))
                : modifyLevels(pid, { [field]: price })
            }
            fixedRr={prefs.fixedRr}
            drawings={dr.drawings}
            drawTool={drawTool}
            selectedDrawingId={selectedDrawing}
            drawStyle={drawStyle}
            contract={contract}
            account={account}
            drawingCallbacks={drawingCallbacks}
          />
          {symbol && (
            <DrawingToolbar
              tool={drawTool}
              color={drawStyle.color}
              width={drawStyle.width}
              hasSelection={selectedDrawing !== null}
              count={dr.drawings.length}
              visible={drawToolsVisible}
              onToggleVisible={toggleDrawTools}
              onTool={setDrawTool}
              onColor={pickColor}
              onWidth={(width) => setDrawStyle((s) => ({ ...s, width }))}
              onDeleteSelected={() => {
                if (selectedDrawing) drawingCallbacks.onDelete(selectedDrawing);
              }}
              onClear={() => {
                dr.clear();
                setSelectedDrawing(null);
              }}
            />
          )}
          <OhlcLegend
            symbol={symbol}
            timeframe={timeframe}
            bar={legendBar}
            digits={digits}
          >
            <IndicatorLegend
              items={ind.renderItems}
              errors={ind.errors}
              onToggle={ind.toggle}
              onRemove={ind.remove}
              onOpenPanel={() => setPanel("indicators")}
            />
          </OhlcLegend>
          {positionDialog &&
            dr.drawings.find((d) => d.id === positionDialog) && (
              <PositionDialog
                drawing={dr.drawings.find((d) => d.id === positionDialog)!}
                account={account}
                contract={contract}
                onSave={setAccount}
                onDelete={() => {
                  drawingCallbacks.onDelete(positionDialog);
                  setPositionDialog(null);
                }}
                onClose={() => setPositionDialog(null)}
              />
            )}
          {draft && replay.state && (
            <div className="absolute left-1/2 top-2 z-30 flex max-w-[95%] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-lg border border-border bg-panel/95 px-3 py-1.5 text-xs shadow-xl" data-testid="draft-bar">
              <span className={draft.side === "long" ? "font-semibold text-emerald-400" : "font-semibold text-red-400"}>
                {draft.side === "long" ? "Long" : "Short"}
              </span>
              <span>
                {draftLots(draft) ?? "–"} Lots
                {ticket.autoLots && ` · Risiko ${account.riskPct} %`}
              </span>
              <span className="text-muted">SL/TP im Chart ziehen</span>
              <button type="button" className="rounded bg-accent px-2 py-1 font-medium text-white hover:opacity-90" onClick={() => void confirmDraft()}>
                Position eröffnen
              </button>
              <button type="button" className="rounded px-2 py-1 text-muted hover:bg-hover" onClick={() => setDraft(null)}>
                Abbrechen (Esc)
              </button>
            </div>
          )}
          {picking && (
            <div
              className="absolute left-1/2 top-2 z-30 flex max-w-[95%] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg border border-accent bg-panel/95 px-3 py-1.5 text-xs shadow-xl"
              data-testid="pick-bar"
            >
              <span>Kerze im Chart anklicken</span>
              <button type="button" className="rounded px-2 py-1 text-muted hover:bg-hover" onClick={() => setPicking(false)}>
                Abbrechen (Esc)
              </button>
            </div>
          )}
          {replay.state && (
            <ReplayBar
              state={replay.state}
              playing={replay.playing}
              speed={replay.speed}
              timeframe={timeframe}
              error={replay.error}
              onPlaying={replay.setPlaying}
              onSpeed={replay.setSpeed}
              onStep={(unit) => void replay.step(unit, 1)}
              onRewind={(unit) => void replay.rewind(unit, 1)}
              onStop={() => replay.guardEnd(replay.stop)}
              picking={picking}
              onPicking={startPicking}
              review={replay.reviewing}
              onContinue={replay.continueFromReview}
              toast={replay.toast}
            />
          )}
          {overlay && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
              <div
                className="pointer-events-auto max-w-md rounded-md border border-border bg-panel/95 px-5 py-4 text-center shadow-xl"
                data-testid="chart-overlay"
              >
                <div className="text-sm font-medium">{overlay.title}</div>
                {overlay.text && (
                  <div className="mt-1 text-xs text-muted">{overlay.text}</div>
                )}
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
        </div>

        {panel && (
          <aside
            aria-label={PANEL_TITLES[panel]}
            className="z-30 flex h-[48%] shrink-0 flex-col border-t border-border bg-panel md:h-auto md:w-96 md:border-l md:border-t-0"
          >
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <h2 className="text-sm font-semibold">{PANEL_TITLES[panel]}</h2>
              <button
                type="button"
                onClick={() => setPanel(null)}
                aria-label="Schließen"
                className="rounded px-2 py-1 text-muted hover:bg-hover"
              >
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
              {panel === "indicators" ? (
                <IndicatorPanel
                  metas={ind.metas}
                  items={ind.items}
                  errors={ind.errors}
                  busy={ind.busy}
                  max={ind.max}
                  onAdd={ind.add}
                  onRemove={ind.remove}
                  onToggle={ind.toggle}
                  onParams={ind.setParams}
                  onReloaded={ind.reloadMetas}
                />
              ) : panel === "backtest" ? (
                <ReplayPanel
                  symbol={symbol}
                  replay={replay}
                  ticket={ticket}
                  onTicket={setTicket}
                  riskPct={account.riskPct}
                  onRiskPct={(riskPct) => setAccount({ ...account, riskPct })}
                  onOrder={placeOrder}
                  rr={prefs.fixedRr}
                  onRr={(fixedRr) => setPrefs({ ...prefs, fixedRr })}
                  onModify={modifyLevels}
                />
              ) : panel === "appearance" ? (
                <SettingsPanel
                  theme={theme}
                  onTheme={setTheme}
                  onResetTheme={resetTheme}
                  prefs={prefs}
                  onPrefs={setPrefs}
                />
              ) : (
                <AlertsPanel
                  symbol={symbol}
                  timeframe={timeframe}
                  lastPrice={tick?.bid ?? null}
                />
              )}
            </div>
          </aside>
        )}
      </main>
      {replay.pendingEnd && <EndReplayDialog replay={replay} />}
    </div>
  );
}
