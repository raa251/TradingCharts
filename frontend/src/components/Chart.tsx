"use client";

import {
  crosshairTimeFormatter,
  getTzMode,
  subscribeTz,
  tickMarkFormatter,
} from "@/lib/timezone";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { ApiError, api } from "@/lib/api";
import { formatCountdown } from "@/lib/format";
import { saveCanvas, screenshotName } from "@/lib/screenshot";
import { applyCandleUpdate, prependOlder } from "@/lib/candles";
import type { ChartTheme } from "@/lib/chartTheme";
import { IndicatorLayers } from "@/lib/indicatorLayers";
import type { Drawing, DrawingType } from "@/lib/drawings";
import {
  TradeLinesLayer,
  type TradeLinesCallbacks,
} from "@/lib/tradeLinesLayer";
import type { Account, ContractInfo } from "@/lib/risk";
import { DrawingsLayer, type DrawingsCallbacks } from "@/lib/drawingsLayer";
import type {
  Candle,
  ReplayState,
  ReplayTrade,
  IndicatorMeta,
  IndicatorResult,
  OhlcBar,
  Timeframe,
} from "@/lib/types";

/** Ein im Chart darzustellender Indikator (Ergebnis kann noch fehlen, solange berechnet wird). */
export interface IndicatorRenderItem {
  uid: string;
  meta: IndicatorMeta;
  params: Record<string, unknown>;
  result: IndicatorResult | null;
  visible: boolean;
}

export interface ChartHandle {
  /** Live-Update für die laufende/neue Kerze */
  applyCandle(candle: Candle): void;
  /** Chart als PNG lokal speichern (Name: Symbol_Datum_Uhrzeit_Timeframe) */
  screenshot(): Promise<void>;
}

export interface LoadState {
  loading: boolean;
  error: string | null;
  /** Fehler ist vorübergehend (Backend/MT5 nicht erreichbar) -> automatisch erneut versuchen */
  retryable: boolean;
}

interface Props {
  symbol: string | null;
  timeframe: Timeframe;
  digits: number;
  /** Erhöhen, um die Historie neu zu laden (z. B. nach Reconnect) */
  reloadKey: number;
  indicators: IndicatorRenderItem[];
  theme: ChartTheme;
  /** Backtest-Sitzung: Kerzen kommen dann vom Replay statt live (endet am Replay-Zeitpunkt) */
  replayId?: string | null;
  /** Zeichnungen dieses Symbols und Zeichenwerkzeug */
  drawings: Drawing[];
  drawTool: DrawingType | null;
  selectedDrawingId: string | null;
  drawStyle: { color: string; width: number };
  /** Kontraktdaten + Konto für die Gewinn-/Verlustanzeige der Positionszeichnungen */
  contract: ContractInfo;
  account: Account;
  drawingCallbacks: DrawingsCallbacks;
  /** Backtest-Zustand: offene Positionen werden mit SL/TP-Linien gezeichnet */
  replayState?: ReplayState | null;
  replayTrades?: ReplayTrade[];
  onModifyPosition?: TradeLinesCallbacks["onModify"];
  /** Fixes Risk-Reward: TP folgt beim Ziehen dem SL */
  fixedRr?: number | null;
  /** Hintergrund während eines aktiven Trades einfärben */
  tradeBackground?: { enabled: boolean; color: string };
  /** Chart zu diesem Zeitpunkt scrollen (n erhöhen, um erneut zu springen) */
  focus?: { time: number; n: number } | null;
  /** Bei Symbol-/Timeframe-Wechsel die Auto-Skalierung dauerhaft einschalten */
  autoScaleOnChange?: boolean;
  /** Gesetzt = Auswahlmodus: ein Klick meldet die Öffnungszeit der angeklickten Kerze */
  onPickCandle?: ((time: number) => void) | null;
  /** Erhöhen, damit nach dem nächsten Neuladen an die letzte Kerze gescrollt wird */
  jumpCount?: number;
  onHover: (bar: OhlcBar | null) => void;
  onLastCandle: (candle: Candle | null) => void;
  onLoadState: (state: LoadState) => void;
  ref?: Ref<ChartHandle>;
}

const TF_SECONDS: Record<Timeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};
const INITIAL_CANDLES = 1500;
const PAGE_CANDLES = 1000;
const MAX_CANDLES = 50_000;
const VISIBLE_BARS = 120;
const LOAD_MORE_THRESHOLD = 30;

const toBar = (c: Candle): CandlestickData<UTCTimestamp> => ({
  time: c.time as UTCTimestamp,
  open: c.open,
  high: c.high,
  low: c.low,
  close: c.close,
});

/** Kerzenquelle: live vom Marktdaten-Endpunkt oder – im Backtest – von der Replay-Sitzung. */
const fetchCandles = (
  replayId: string | null | undefined,
  opts: {
    symbol: string;
    timeframe: Timeframe;
    count: number;
    before?: number;
  },
  signal?: AbortSignal,
) =>
  replayId
    ? api.replayCandles(
        replayId,
        { timeframe: opts.timeframe, count: opts.count, before: opts.before },
        signal,
      )
    : api.candles(opts, signal);

/** Optionen des Charts und der Kerzenserie, abgeleitet aus der Benutzer-Darstellung. */
const chartOptions = (t: ChartTheme) => ({
  layout: {
    background: { type: ColorType.Solid, color: t.background },
    textColor: t.textColor,
  },
  grid: {
    vertLines: { color: t.gridColor, visible: t.gridVisible },
    horzLines: { color: t.gridColor, visible: t.gridVisible },
  },
  rightPriceScale: { borderColor: t.borderColor },
  timeScale: {
    borderColor: t.borderColor,
    tickMarkFormatter: (time: number, type: number) =>
      tickMarkFormatter(time, type),
  },
  localization: {
    timeFormatter: (time: number) => crosshairTimeFormatter(time),
  },
});

const seriesOptions = (t: ChartTheme) => ({
  upColor: t.upColor,
  downColor: t.downColor,
  borderUpColor: t.borderUpColor,
  borderDownColor: t.borderDownColor,
  wickUpColor: t.wickUpColor,
  wickDownColor: t.wickDownColor,
});

export function Chart({
  symbol,
  timeframe,
  digits,
  reloadKey,
  indicators,
  theme,
  replayId,
  drawings,
  drawTool,
  selectedDrawingId,
  drawStyle,
  contract,
  account,
  drawingCallbacks,
  replayState,
  replayTrades,
  onModifyPosition,
  fixedRr = null,
  tradeBackground,
  autoScaleOnChange,
  focus,
  onPickCandle,
  jumpCount = 0,
  onHover,
  onLastCandle,
  onLoadState,
  ref,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Restzeit der laufenden Kerze unter dem Kurslabel der Preisskala (wie bei TradingView)
  const [countdown, setCountdown] = useState<{ y: number; text: string } | null>(null);
  const replayNowRef = useRef<number | null>(null);
  replayNowRef.current = replayState?.now_time ?? null;
  useEffect(() => {
    const update = () => {
      const series = seriesRef.current;
      const last = candlesRef.current[candlesRef.current.length - 1];
      if (!series || !last || !loadedRef.current) return setCountdown(null);
      const now = replayNowRef.current ?? Date.now() / 1000;
      const left = last.time + TF_SECONDS[current.current.timeframe] - now;
      const y = series.priceToCoordinate(last.close);
      if (y === null || left <= 0) return setCountdown(null);
      const text = formatCountdown(left);
      setCountdown((c) => (c && c.text === text && Math.abs(c.y - y) < 0.5 ? c : { y, text }));
    };
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, []);
  const [autoScale, setAutoScale] = useState(true);
  const autoScaleRef = useRef(true);
  const autoScaleOnChangeRef = useRef(false);
  autoScaleOnChangeRef.current = autoScaleOnChange ?? false;
  const changeAutoScale = (on: boolean) => {
    autoScaleRef.current = on;
    setAutoScale(on);
    chartRef.current?.priceScale("right").applyOptions({ autoScale: on });
    try {
      localStorage.setItem("tc-autoscale", on ? "1" : "0");
    } catch {
      /* ignorieren */
    }
  };
  useEffect(() => {
    try {
      if (localStorage.getItem("tc-autoscale") === "0") {
        autoScaleRef.current = false;
        setAutoScale(false);
        chartRef.current
          ?.priceScale("right")
          .applyOptions({ autoScale: false });
      }
    } catch {
      /* ignorieren */
    }
    // Manuelles Ziehen/Zoomen der Preisskala schaltet die Automatik in der Bibliothek ab -> Checkbox nachziehen
    const el = containerRef.current;
    const sync = () => {
      const on = chartRef.current?.priceScale("right").options().autoScale;
      if (on !== undefined && on !== autoScaleRef.current) {
        autoScaleRef.current = on;
        setAutoScale(on);
      }
    };
    el?.addEventListener("pointerup", sync);
    el?.addEventListener("wheel", sync, { passive: true });
    return () => {
      el?.removeEventListener("pointerup", sync);
      el?.removeEventListener("wheel", sync);
    };
  }, []);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const layersRef = useRef<IndicatorLayers | null>(null);
  const drawRef = useRef<DrawingsLayer | null>(null);
  const drawingsRef = useRef<Drawing[]>([]);
  const linesRef = useRef<TradeLinesLayer | null>(null);
  const modifyRef = useRef(onModifyPosition);
  modifyRef.current = onModifyPosition;

  const candlesRef = useRef<Candle[]>([]);
  const pendingRef = useRef<Candle[]>([]);
  const loadedRef = useRef(false);
  const requestRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const noMoreRef = useRef(false);
  const shownKeyRef = useRef<string | null>(null);

  const callbacks = useRef({ onHover, onLastCandle, onLoadState });
  callbacks.current = { onHover, onLastCandle, onLoadState };
  const current = useRef({ symbol, timeframe });
  current.current = { symbol, timeframe };
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const drawCbRef = useRef(drawingCallbacks);
  drawCbRef.current = drawingCallbacks;
  const replayRef = useRef(replayId);
  replayRef.current = replayId;
  const pickRef = useRef(onPickCandle);
  pickRef.current = onPickCandle;
  const jumpedRef = useRef(jumpCount);

  const applyLive = (candle: Candle) => {
    const series = seriesRef.current;
    if (!series) return;
    const list = candlesRef.current;
    const wasEmpty = list.length === 0;
    const mode = applyCandleUpdate(list, candle);
    if (mode === "ignore") return;
    if (mode === "replace-all") series.setData(list.map(toBar));
    else series.update(toBar(candle));
    callbacks.current.onLastCandle(list[list.length - 1] ?? null);
    if (wasEmpty)
      callbacks.current.onLoadState({
        loading: false,
        error: null,
        retryable: false,
      });
  };

  useImperativeHandle(
    ref,
    () => ({
      applyCandle(candle: Candle) {
        if (!loadedRef.current) {
          // Historie lädt noch: Live-Updates puffern und danach anwenden
          pendingRef.current.push(candle);
          if (pendingRef.current.length > 500) pendingRef.current.shift();
          return;
        }
        applyLive(candle);
      },
      async screenshot() {
        const chart = chartRef.current;
        const last = candlesRef.current[candlesRef.current.length - 1];
        if (!chart || !last) throw new Error("Kein Chart zum Speichern");
        const { symbol: sym, timeframe: tf } = current.current;
        await saveCanvas(chart.takeScreenshot(true, false), screenshotName(sym ?? "chart", last.time, tf));
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const loadOlder = async (): Promise<number> => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const first = candlesRef.current[0];
    const { symbol: sym, timeframe: tf } = current.current;
    if (!chart || !series || !first || !sym) return 0;
    if (loadingMoreRef.current || noMoreRef.current || !loadedRef.current)
      return 0;
    if (candlesRef.current.length >= MAX_CANDLES) {
      noMoreRef.current = true;
      return 0;
    }
    const requestId = requestRef.current;
    loadingMoreRef.current = true;
    try {
      const res = await fetchCandles(replayRef.current, {
        symbol: sym,
        timeframe: tf,
        count: PAGE_CANDLES,
        before: first.time,
      });
      if (requestId !== requestRef.current) return 0;
      const added = prependOlder(candlesRef.current, res.candles);
      if (added === 0 || res.candles.length < PAGE_CANDLES)
        noMoreRef.current = true;
      if (added > 0) {
        const range = chart.timeScale().getVisibleLogicalRange();
        series.setData(candlesRef.current.map(toBar));
        if (range)
          chart
            .timeScale()
            .setVisibleLogicalRange({
              from: range.from + added,
              to: range.to + added,
            });
      }
      return added;
    } catch {
      /* nächster Scroll versucht es erneut */
      return 0;
    } finally {
      loadingMoreRef.current = false;
    }
  };

  // Zeichnungen aus feineren Timeframes können älter sein als die geladenen Kerzen (z. B. M1 auf M15):
  // Historie nachladen, bis die älteste Zeichnung abgedeckt ist, sonst landet sie außerhalb am linken Rand.
  const coverDrawings = async () => {
    for (let i = 0; i < 20; i++) {
      const first = candlesRef.current[0];
      const list = drawingsRef.current;
      if (!first || !loadedRef.current || noMoreRef.current || list.length === 0) return;
      const oldest = Math.min(...list.flatMap((d) => d.points.map((p) => p.time)));
      if (!(oldest < first.time)) return;
      if (loadingMoreRef.current) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if ((await loadOlder()) === 0) return;
    }
  };

  // Chart einmalig erzeugen
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const base = chartOptions(themeRef.current);
    const chart = createChart(container, {
      autoSize: true,
      ...base,
      // Das TradingView-Logo ist abgeschaltet; der Lizenzhinweis steht im Darstellungs-Panel.
      layout: { ...base.layout, fontSize: 12, attributionLogo: false },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        ...base.rightPriceScale,
        scaleMargins: { top: 0.1, bottom: 0.08 },
      },
      timeScale: {
        ...base.timeScale,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
      },
    });
    const series = chart.addSeries(
      CandlestickSeries,
      seriesOptions(themeRef.current),
    );
    chartRef.current = chart;
    seriesRef.current = series;
    layersRef.current = new IndicatorLayers(chart, series, () =>
      candlesRef.current.map((c) => c.time),
    );
    // Handelslinien zuerst anlegen: ihre Ereignisse haben Vorrang vor der Zeichen-Ebene
    linesRef.current = new TradeLinesLayer(
      chart,
      series,
      container,
      { onModify: (id, field, price) => modifyRef.current?.(id, field, price) },
      () => candlesRef.current.map((c) => c.time),
      () => TF_SECONDS[current.current.timeframe],
    );
    drawRef.current = new DrawingsLayer(
      chart,
      series,
      container,
      () => candlesRef.current.map((c) => c.time),
      () => TF_SECONDS[current.current.timeframe],
      drawCbRef.current,
    );

    chart.subscribeCrosshairMove((param) => {
      const data = param.seriesData.get(series) as
        CandlestickData<UTCTimestamp> | undefined;
      if (!data || param.time === undefined) {
        callbacks.current.onHover(null);
        return;
      }
      callbacks.current.onHover({
        time: data.time as number,
        open: data.open,
        high: data.high,
        low: data.low,
        close: data.close,
      });
    });

    chart.subscribeClick((param) => {
      if (param.time !== undefined) pickRef.current?.(param.time as number);
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range && loadedRef.current && range.from < LOAD_MORE_THRESHOLD)
        void loadOlder();
    });

    return () => {
      drawRef.current?.dispose();
      drawRef.current = null;
      linesRef.current?.dispose();
      linesRef.current = null;
      layersRef.current?.dispose();
      layersRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      loadedRef.current = false;
      shownKeyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Darstellung (Farben, Hintergrund, Gitter) live übernehmen
  const tzMode = useSyncExternalStore(
    subscribeTz,
    getTzMode,
    () => "local" as const,
  );
  useEffect(() => {
    chartRef.current?.applyOptions(chartOptions(theme));
    seriesRef.current?.applyOptions(seriesOptions(theme));
  }, [theme, tzMode]);

  useEffect(() => {
    linesRef.current?.setPositions(replayState?.positions ?? [], {
      currency: replayState?.currency ?? "",
      valuePerUnitLot: replayState?.value_per_unit_lot ?? 100_000,
      digits: replayState?.digits ?? 5,
      pipSize: replayState?.pip_size ?? 0.0001,
      rr: fixedRr,
    });
  }, [replayState, fixedRr]);

  useEffect(
    () => linesRef.current?.setTrades(replayTrades ?? []),
    [replayTrades],
  );
  const bgEnabled = tradeBackground?.enabled ?? false;
  const bgColor = tradeBackground?.color ?? "#2962ff";
  useEffect(
    () => linesRef.current?.setBackground(bgEnabled, bgColor),
    [bgEnabled, bgColor],
  );

  // Zu einem Zeitpunkt springen (Trade angeklickt); fehlende ältere Kerzen werden nachgeladen
  const focusRef = useRef<{ time: number; n: number } | null>(null);
  const focusBusy = useRef(false);
  const tryFocus = async () => {
    const target = focusRef.current;
    const chart = chartRef.current;
    if (!target || !chart || !loadedRef.current || focusBusy.current) return;
    focusBusy.current = true;
    try {
      for (let i = 0; i < 40; i++) {
        const first = candlesRef.current[0];
        if (!first || first.time <= target.time || noMoreRef.current) break;
        await loadOlder();
      }
      const list = candlesRef.current;
      if (list.length === 0 || focusRef.current !== target) return;
      let idx = list.findIndex((c) => c.time > target.time) - 1;
      if (idx < 0)
        idx = list[list.length - 1].time <= target.time ? list.length - 1 : 0;
      chart
        .timeScale()
        .setVisibleLogicalRange({ from: idx - 60, to: idx + 40 });
      focusRef.current = null;
    } finally {
      focusBusy.current = false;
    }
  };
  useEffect(() => {
    focusRef.current = focus ?? null;
    void tryFocus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  // Zeichnungen und Werkzeug an die Zeichen-Ebene weitergeben
  useEffect(() => {
    drawRef.current?.setCallbacks(drawingCallbacks);
  }, [drawingCallbacks]);
  drawingsRef.current = drawings;
  useEffect(() => {
    drawRef.current?.setDrawings(drawings);
    void coverDrawings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings]);
  useEffect(() => drawRef.current?.setTool(drawTool), [drawTool]);
  useEffect(
    () => drawRef.current?.setSelected(selectedDrawingId),
    [selectedDrawingId],
  );
  useEffect(
    () => drawRef.current?.setContext(contract, account),
    [contract, account],
  );
  useEffect(
    () => drawRef.current?.setStyle(drawStyle.color, drawStyle.width),
    [drawStyle],
  );

  // Auswahlmodus: Zeichnungen/Handelslinien sperren und die senkrechte Fadenkreuzlinie hervorheben
  const picking = !!onPickCandle;
  useEffect(() => {
    if (drawRef.current) drawRef.current.locked = picking;
    if (linesRef.current) linesRef.current.locked = picking;
    chartRef.current?.applyOptions({
      crosshair: {
        vertLine: picking
          ? { color: "#2962ff", width: 2, style: LineStyle.Solid }
          : { color: "#9598A1", width: 1, style: LineStyle.LargeDashed },
      },
    });
  }, [picking]);

  // Indikatoren zeichnen: nur sichtbare mit Ergebnis; alles andere wird entfernt
  useEffect(() => {
    const layers = layersRef.current;
    if (!layers) return;
    const shown = indicators.filter((i) => i.visible && i.result);
    layers.retain(new Set(shown.map((i) => i.uid)));
    for (const item of shown)
      layers.set(item.uid, item.meta, item.result as IndicatorResult);
  }, [indicators]);

  // Preisformat folgt den Nachkommastellen des Symbols
  useEffect(() => {
    seriesRef.current?.applyOptions({
      priceFormat: {
        type: "price",
        precision: digits,
        minMove: 1 / 10 ** digits,
      },
    });
  }, [digits]);

  // Historie laden bei Symbol-/Timeframe-Wechsel oder Reload
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !symbol) return;

    const key = `${symbol}|${timeframe}|${replayId ?? ""}`;
    const isNewView = shownKeyRef.current !== key;
    const requestId = ++requestRef.current;
    const controller = new AbortController();

    loadedRef.current = false;
    loadingMoreRef.current = false;
    pendingRef.current = [];
    if (isNewView) {
      noMoreRef.current = false;
      candlesRef.current = [];
      series.setData([]);
      // Bei Symbol-/Timeframe-Wechsel wird immer einmal automatisch skaliert; optional bleibt die Automatik dauerhaft an
      if (autoScaleOnChangeRef.current && !autoScaleRef.current) {
        autoScaleRef.current = true;
        setAutoScale(true);
        try {
          localStorage.setItem("tc-autoscale", "1");
        } catch {
          /* ignorieren */
        }
      }
      chart.priceScale("right").applyOptions({ autoScale: true });
      callbacks.current.onLastCandle(null);
      callbacks.current.onHover(null);
    }
    callbacks.current.onLoadState({
      loading: true,
      error: null,
      retryable: false,
    });

    (async () => {
      try {
        const res = await fetchCandles(
          replayId,
          { symbol, timeframe, count: INITIAL_CANDLES },
          controller.signal,
        );
        if (requestId !== requestRef.current) return;
        const list = res.candles;
        candlesRef.current = list;
        noMoreRef.current = list.length < INITIAL_CANDLES;
        series.setData(list.map(toBar));
        loadedRef.current = true;
        shownKeyRef.current = key;

        // Nach "Zu Kerze springen": gewählte Kerze rechts zeigen, auch wenn vorher weit zurückgescrollt war
        if (jumpedRef.current !== jumpCount) {
          jumpedRef.current = jumpCount;
          chart.timeScale().scrollToPosition(8, false);
        }

        if (isNewView && list.length > 0) {
          const n = list.length;
          chart
            .timeScale()
            .setVisibleLogicalRange({
              from: Math.max(0, n - VISIBLE_BARS),
              to: n + 8,
            });
          // einmalige Skalierung abgeschlossen: manuell gewählten Zustand (Auto aus) wiederherstellen
          requestAnimationFrame(() => {
            if (!autoScaleRef.current) chartRef.current?.priceScale("right").applyOptions({ autoScale: false });
          });
        }

        const pending = pendingRef.current;
        pendingRef.current = [];
        for (const candle of pending) applyLive(candle);

        callbacks.current.onLastCandle(
          candlesRef.current[candlesRef.current.length - 1] ?? null,
        );
        void tryFocus();
        void coverDrawings();
        callbacks.current.onLoadState({
          loading: false,
          error:
            candlesRef.current.length === 0
              ? "Keine Kursdaten für dieses Symbol/diesen Timeframe verfügbar"
              : null,
          retryable: false,
        });
      } catch (error) {
        if (controller.signal.aborted || requestId !== requestRef.current)
          return;
        const apiError = error instanceof ApiError ? error : null;
        callbacks.current.onLoadState({
          loading: false,
          error: apiError?.message ?? "Kerzen konnten nicht geladen werden",
          retryable: apiError?.retryable ?? false,
        });
      }
    })();

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, timeframe, reloadKey, replayId]);

  return (
    <>
      <div
        ref={containerRef}
        className="absolute inset-0"
        data-testid="chart"
      />
      {countdown && (
        <div
          className="pointer-events-none absolute right-0 z-10 w-[58px] bg-panel/90 text-center text-[10px] tabular-nums text-muted"
          style={{ top: countdown.y + 11 }}
          data-testid="candle-countdown"
        >
          {countdown.text}
        </div>
      )}
      <label
        className="absolute bottom-0.5 right-1 z-10 flex h-5 cursor-pointer items-center gap-1 rounded bg-panel/80 px-1 text-[10px] text-muted hover:text-text"
        title="Preisskala automatisch an die sichtbaren Kerzen anpassen"
      >
        <input
          type="checkbox"
          className="h-3 w-3"
          checked={autoScale}
          onChange={(e) => changeAutoScale(e.target.checked)}
        />
        Auto
      </label>
    </>
  );
}
