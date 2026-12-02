// Spiegelt das providerunabhängige Datenformat des Backends (backend/app/models.py).
// Alle Zeiten sind UTC: Candle.time = Unix-Sekunden, Tick.time_ms = Unix-Millisekunden.

export const TIMEFRAMES = ["M1", "M5", "M15", "M30", "H1", "H4", "D1"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** false = laufende Kerze */
  closed: boolean;
}

export type OhlcBar = Pick<Candle, "time" | "open" | "high" | "low" | "close">;

export interface Tick {
  symbol: string;
  time_ms: number;
  bid: number;
  ask: number;
  last: number | null;
}

export interface SymbolInfo {
  name: string;
  description: string;
  path: string;
  digits: number;
  visible: boolean;
}

export type ConnectionState = "connected" | "connecting" | "disconnected";

export interface ConnectionStatus {
  provider: string;
  state: ConnectionState;
  message: string | null;
  server: string | null;
  server_utc_offset_seconds: number | null;
  offset_source: "override" | "detected" | "unknown";
  read_only: boolean;
  updated_at_ms: number;
}

export interface CandlesResponse {
  symbol: string;
  timeframe: Timeframe;
  candles: Candle[];
  server_utc_offset_seconds: number | null;
}

export type ServerMessage =
  | { type: "status"; data: ConnectionStatus }
  | { type: "subscribed"; symbol: string; timeframe: Timeframe }
  | { type: "tick"; symbol: string; data: Tick }
  | { type: "candle"; symbol: string; timeframe: Timeframe; data: Candle }
  | { type: "error"; symbol?: string | null; code: string; message: string }
  | { type: "pong" };
