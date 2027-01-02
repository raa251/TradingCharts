import { apiBaseUrl } from "./config";
import type {
  AlertEventItem,
  AlertInput,
  AlertItem,
  BuildInfo,
  CandlesResponse,
  Candle,
  ConnectionStatus,
  IndicatorMeta,
  IndicatorResult,
  Me,
  PushConfig,
  ReplayStartInput,
  ReplayPosition,
  ReplayState,
  ReplayTrade,
  ReplayTrades,
  OverallStats, UsageSummary,
  SavedBacktest,
  ReplayStep,
  SymbolInfo,
  Tick,
  Timeframe,
} from "./types";

export const UNAUTHORIZED_EVENT = "tc-unauthorized";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Vorübergehende Fehler (Backend/MT5 nicht erreichbar) – Wiederholung sinnvoll. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 503;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(
  path: string,
  { method = "GET", body, signal }: RequestOptions = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method,
      signal,
      cache: "no-store",
      credentials: "include", // Session-Cookie (auch bei Entwicklung mit getrenntem Port)
      headers:
        body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new ApiError(0, "network", "Backend nicht erreichbar");
  }
  if (!response.ok) {
    let code = "http_error";
    let message = `Anfrage fehlgeschlagen (${response.status})`;
    try {
      const data = await response.json();
      const detail =
        data?.detail &&
        typeof data.detail === "object" &&
        !Array.isArray(data.detail)
          ? data.detail
          : data;
      if (typeof detail?.error === "string") code = detail.error;
      if (typeof detail?.message === "string") message = detail.message;
      else if (
        Array.isArray(data?.detail) &&
        typeof data.detail[0]?.msg === "string"
      )
        message = data.detail[0].msg;
    } catch {
      /* Body ist kein JSON */
    }
    // Sitzung abgelaufen: die App zeigt dann die Anmeldung (Login selbst ist ausgenommen)
    if (
      response.status === 401 &&
      path !== "/api/auth/login" &&
      typeof window !== "undefined"
    ) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(response.status, code, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function query(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const api = {
  // -- Anmeldung
  version: (signal?: AbortSignal) => request<BuildInfo>("/api/version", { signal }),
  me: (signal?: AbortSignal) => request<Me>("/api/auth/me", { signal }),
  login: (username: string, password: string) =>
    request<Me>("/api/auth/login", {
      method: "POST",
      body: { username, password },
    }),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),

  // -- Marktdaten
  status: (signal?: AbortSignal) =>
    request<ConnectionStatus>("/api/market/status", { signal }),

  symbols: (
    opts: { search?: string; visibleOnly?: boolean; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    request<SymbolInfo[]>(
      `/api/market/symbols${query({ search: opts.search, visible_only: opts.visibleOnly, limit: opts.limit })}`,
      { signal },
    ),

  candles: (
    opts: {
      symbol: string;
      timeframe: Timeframe;
      count?: number;
      before?: number;
    },
    signal?: AbortSignal,
  ) =>
    request<CandlesResponse>(
      `/api/market/candles${query({ symbol: opts.symbol, timeframe: opts.timeframe, count: opts.count, before: opts.before })}`,
      { signal },
    ),

  candlesMulti: (
    opts: { symbol: string; timeframes: Timeframe[]; count?: number },
    signal?: AbortSignal,
  ) =>
    request<{ symbol: string; candles: Record<Timeframe, Candle[]> }>(
      `/api/market/candles/multi${query({ symbol: opts.symbol, timeframes: opts.timeframes.join(","), count: opts.count })}`,
      { signal },
    ),

  tick: (symbol: string, signal?: AbortSignal) =>
    request<Tick>(`/api/market/tick${query({ symbol })}`, { signal }),

  // -- Favoriten und Einstellungen (geräteübergreifend)
  favorites: (signal?: AbortSignal) =>
    request<string[]>("/api/favorites", { signal }),
  addFavorite: (symbol: string) =>
    request<string[]>(`/api/favorites/${encodeURIComponent(symbol)}`, {
      method: "PUT",
    }),
  removeFavorite: (symbol: string) =>
    request<string[]>(`/api/favorites/${encodeURIComponent(symbol)}`, {
      method: "DELETE",
    }),
  settings: (signal?: AbortSignal) =>
    request<Record<string, unknown>>("/api/settings", { signal }),
  putSetting: (key: string, value: unknown) =>
    request<Record<string, unknown>>(
      `/api/settings/${encodeURIComponent(key)}`,
      { method: "PUT", body: { value } },
    ),

  // -- Indikatoren
  indicators: (signal?: AbortSignal) =>
    request<IndicatorMeta[]>("/api/indicators", { signal }),
  computeIndicator: (
    id: string,
    opts: {
      symbol: string;
      timeframe: Timeframe;
      count?: number;
      params?: Record<string, unknown>;
    },
    signal?: AbortSignal,
  ) =>
    request<IndicatorResult>(
      `/api/indicators/${encodeURIComponent(id)}/compute`,
      {
        method: "POST",
        body: {
          symbol: opts.symbol,
          timeframe: opts.timeframe,
          count: opts.count ?? 1500,
          params: opts.params ?? {},
        },
        signal,
      },
    ),

  indicatorIssues: (signal?: AbortSignal) =>
    request<{ file: string; message: string }[]>("/api/indicators/issues", {
      signal,
    }),
  reloadIndicators: () =>
    request<{
      indicators: string[];
      issues: { file: string; message: string }[];
    }>("/api/indicators/reload", {
      method: "POST",
    }),

  // -- Backtest (Replay): Zustand liegt im Backend, alle Daten enden am Replay-Zeitpunkt
  createReplay: (input: ReplayStartInput) =>
    request<ReplayState>("/api/replay", { method: "POST", body: input }),
  historyStatus: () =>
    request<{
      loading: boolean;
      symbol?: string | null;
      elapsed_s: number;
      max_s: number;
    }>("/api/replay/history-status"),
  replayState: (id: string, signal?: AbortSignal) =>
    request<ReplayState>(`/api/replay/${encodeURIComponent(id)}`, { signal }),
  stepReplay: (
    id: string,
    body: {
      steps?: number;
      unit?: "m1" | "candle";
      timeframe: Timeframe;
      watch?: { id: string; params: Record<string, unknown> }[];
    },
  ) =>
    request<ReplayStep>(`/api/replay/${encodeURIComponent(id)}/step`, {
      method: "POST",
      body,
    }),
  rewindReplay: (
    id: string,
    body: { steps?: number; unit?: "m1" | "candle" | "to"; timeframe: Timeframe; to?: number },
  ) =>
    request<ReplayStep>(`/api/replay/${encodeURIComponent(id)}/rewind`, {
      method: "POST",
      body,
    }),
  openPosition: (
    id: string,
    body: {
      side: "long" | "short";
      lots: number;
      sl?: number | null;
      tp?: number | null;
    },
  ) =>
    request<ReplayPosition>(`/api/replay/${encodeURIComponent(id)}/positions`, {
      method: "POST",
      body,
    }),
  modifyPosition: (
    id: string,
    pid: string,
    body: { sl?: number | null; tp?: number | null },
  ) =>
    request<ReplayPosition>(
      `/api/replay/${encodeURIComponent(id)}/positions/${encodeURIComponent(pid)}`,
      { method: "PATCH", body },
    ),
  closePosition: (id: string, pid: string) =>
    request<ReplayTrade>(
      `/api/replay/${encodeURIComponent(id)}/positions/${encodeURIComponent(pid)}/close`,
      { method: "POST" },
    ),
  replayTrades: (id: string) =>
    request<ReplayTrades>(`/api/replay/${encodeURIComponent(id)}/trades`),
  setReplayAccount: (id: string, initial_balance: number) =>
    request<ReplayTrades>(`/api/replay/${encodeURIComponent(id)}/account`, {
      method: "POST",
      body: { initial_balance },
    }),
  saveBacktest: (id: string, body: { name: string; close_open?: boolean }) =>
    request<SavedBacktest>(`/api/replay/${encodeURIComponent(id)}/save`, {
      method: "POST",
      body,
    }),
  savedBacktests: () => request<SavedBacktest[]>("/api/backtests"),
  resumeBacktest: (id: number) =>
    request<ReplayState>(`/api/backtests/${id}/resume`, { method: "POST" }),
  usageHeartbeat: (body: { seconds: number; mode: "chart" | "backtest"; day: string; replay_id?: string }) =>
    request<void>("/api/usage/heartbeat", { method: "POST", body }),
  usageSummary: (today: string) => request<UsageSummary>(`/api/usage/summary?today=${today}`),
  backtestSummary: () => request<OverallStats[]>("/api/backtests/summary"),
  savedBacktest: (id: number) => request<SavedBacktest>(`/api/backtests/${id}`),
  deleteReplayTrade: (id: string, tradeId: string) =>
    request<ReplayTrades>(`/api/replay/${encodeURIComponent(id)}/trades/${encodeURIComponent(tradeId)}`, { method: "DELETE" }),
  deleteSavedTrade: (id: number, tradeId: string) =>
    request<SavedBacktest>(`/api/backtests/${id}/trades/${encodeURIComponent(tradeId)}`, { method: "DELETE" }),
  deleteSavedBacktest: (id: number) =>
    request<void>(`/api/backtests/${id}`, { method: "DELETE" }),
  deleteReplay: (id: string) =>
    request<void>(`/api/replay/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  replayCandles: (
    id: string,
    opts: { timeframe: Timeframe; count?: number; before?: number },
    signal?: AbortSignal,
  ) =>
    request<CandlesResponse>(
      `/api/replay/${encodeURIComponent(id)}/candles${query({ timeframe: opts.timeframe, count: opts.count, before: opts.before })}`,
      { signal },
    ),
  replayCompute: (
    id: string,
    indicatorId: string,
    opts: {
      timeframe: Timeframe;
      count?: number;
      params?: Record<string, unknown>;
    },
    signal?: AbortSignal,
  ) =>
    request<IndicatorResult>(
      `/api/replay/${encodeURIComponent(id)}/indicators/${encodeURIComponent(indicatorId)}/compute`,
      {
        method: "POST",
        body: {
          timeframe: opts.timeframe,
          count: opts.count ?? 1500,
          params: opts.params ?? {},
        },
        signal,
      },
    ),

  // -- Alarme und Push
  alerts: (signal?: AbortSignal) =>
    request<AlertItem[]>("/api/alerts", { signal }),
  createAlert: (input: AlertInput) =>
    request<AlertItem>("/api/alerts", { method: "POST", body: input }),
  updateAlert: (
    id: number,
    patch: Partial<
      Pick<
        AlertInput,
        "name" | "repeat" | "cooldown_s" | "config" | "timeframes"
      >
    > & { active?: boolean },
  ) =>
    request<AlertItem>(`/api/alerts/${id}`, { method: "PATCH", body: patch }),
  deleteAlert: (id: number) =>
    request<void>(`/api/alerts/${id}`, { method: "DELETE" }),
  alertEvents: (limit = 50, signal?: AbortSignal) =>
    request<AlertEventItem[]>(`/api/alert-events${query({ limit })}`, {
      signal,
    }),
  clearAlertEvents: () =>
    request<void>("/api/alert-events", { method: "DELETE" }),
  pushConfig: (signal?: AbortSignal) =>
    request<PushConfig>("/api/push/config", { signal }),
  pushSubscribe: (subscription: PushSubscriptionJSON) =>
    request<void>("/api/push/subscribe", {
      method: "POST",
      body: subscription,
    }),
  pushUnsubscribe: (endpoint: string) =>
    request<void>("/api/push/unsubscribe", {
      method: "POST",
      body: { endpoint },
    }),
  pushTest: () =>
    request<{ sent: number; failed: number }>("/api/push/test", {
      method: "POST",
    }),
};
