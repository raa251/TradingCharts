import { apiBaseUrl } from "./config";
import type { CandlesResponse, ConnectionStatus, SymbolInfo, Tick, Timeframe } from "./types";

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

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, { signal, cache: "no-store" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network", "Backend nicht erreichbar");
  }
  if (!response.ok) {
    let code = "http_error";
    let message = `Anfrage fehlgeschlagen (${response.status})`;
    try {
      const body = await response.json();
      if (typeof body?.error === "string") code = body.error;
      if (typeof body?.message === "string") message = body.message;
      else if (typeof body?.detail?.message === "string") message = body.detail.message;
    } catch {
      /* Body ist kein JSON */
    }
    throw new ApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

export const api = {
  status: (signal?: AbortSignal) => request<ConnectionStatus>("/api/market/status", signal),

  symbols: (opts: { search?: string; visibleOnly?: boolean; limit?: number } = {}, signal?: AbortSignal) =>
    request<SymbolInfo[]>(
      `/api/market/symbols${query({ search: opts.search, visible_only: opts.visibleOnly, limit: opts.limit })}`,
      signal,
    ),

  candles: (
    opts: { symbol: string; timeframe: Timeframe; count?: number; before?: number },
    signal?: AbortSignal,
  ) =>
    request<CandlesResponse>(
      `/api/market/candles${query({
        symbol: opts.symbol,
        timeframe: opts.timeframe,
        count: opts.count,
        before: opts.before,
      })}`,
      signal,
    ),

  tick: (symbol: string, signal?: AbortSignal) => request<Tick>(`/api/market/tick${query({ symbol })}`, signal),
};
