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
  /** Kontraktdaten (Lotsize/P&L); fehlen, wenn der Provider sie nicht liefert */
  point?: number | null;
  tick_size?: number | null;
  tick_value?: number | null;
  contract_size?: number | null;
  volume_min?: number | null;
  volume_step?: number | null;
  volume_max?: number | null;
  currency_profit?: string | null;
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

// ---- Benutzer ---------------------------------------------------------------

export interface Me {
  username: string;
  auth_enabled: boolean;
}

// ---- Indikatoren --------------------------------------------------------------

export type IndicatorParamType = "int" | "float" | "bool" | "string" | "timeframe" | "color";

export interface IndicatorParam {
  name: string;
  type: IndicatorParamType;
  default: unknown;
  min: number | null;
  max: number | null;
  label: string | null;
}

export interface IndicatorMeta {
  id: string;
  name: string;
  description: string;
  /** true = im Preis-Chart, false = eigenes Panel */
  overlay: boolean;
  params: IndicatorParam[];
  source: "builtin" | "plugin";
}

export interface SeriesPoint {
  time: number;
  value: number;
}

export interface LineSeriesData {
  id: string;
  name: string;
  points: SeriesPoint[];
  color: string | null;
  style: "line" | "step" | "histogram";
}

export type SignalKind = "buy" | "sell" | "info";

export interface MarkerData {
  time: number;
  kind: SignalKind;
  text: string;
  price: number | null;
}

export interface ZoneData {
  kind: string;
  time_from: number;
  time_to: number | null;
  price_top: number;
  price_bottom: number;
  label: string;
  color: string | null;
}

export interface LevelData {
  kind: string;
  price: number;
  time_from: number;
  time_to: number | null;
  label: string;
  color: string | null;
}

export interface IndicatorResult {
  indicator_id: string;
  params: Record<string, unknown>;
  series: LineSeriesData[];
  markers: MarkerData[];
  zones: ZoneData[];
  levels: LevelData[];
}

/** Vom Benutzer im Chart aktivierter Indikator (wird geräteübergreifend gespeichert). */
export interface ActiveIndicator {
  uid: string;
  id: string;
  params: Record<string, unknown>;
  visible: boolean;
}

// ---- Backtest (Replay) ----------------------------------------------------------

export interface ReplayPosition {
  id: string;
  side: "long" | "short";
  lots: number;
  entry_time: number;
  entry_price: number;
  sl: number | null;
  tp: number | null;
  price: number;
  pnl: number;
  pips: number;
}

export interface ReplayTrade {
  id: string;
  side: "long" | "short";
  lots: number;
  entry_time: number;
  entry_price: number;
  exit_time: number;
  exit_price: number;
  exit_reason: "sl" | "tp" | "manual" | "end";
  sl: number | null;
  tp: number | null;
  pnl: number;
  pips: number;
  r_multiple: number | null;
}

export interface ReplayStats {
  initial_balance: number;
  final_balance: number;
  currency: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number | null;
  net_profit: number;
  gross_profit: number;
  gross_loss: number;
  profit_factor: number | null;
  avg_win: number | null;
  avg_loss: number | null;
  expectancy: number | null;
  best_trade: number | null;
  worst_trade: number | null;
  avg_r: number | null;
  max_drawdown: number;
  max_drawdown_pct: number;
  total_pips: number;
  approximate: boolean;
}

export interface ReplayTrades {
  state: ReplayState;
  trades: ReplayTrade[];
  stats: ReplayStats;
}

export interface SavedBacktest {
  id: number;
  name: string;
  symbol: string;
  created_at: number;
  start_time: number;
  end_time: number;
  initial_balance: number;
  currency: string;
  stats: ReplayStats;
  /** aktiv im Backtest verbrachte Zeit */
  seconds?: number;
  trades?: ReplayTrade[];
}

export interface ReplayState {
  price: number;
  positions: ReplayPosition[];
  trades_count: number;
  initial_balance: number;
  currency: string;
  pip_size: number;
  digits: number;
  value_per_unit_lot: number;
  /** gespeicherter Backtest, der fortgesetzt/aktualisiert wird */
  run_id?: number | null;
  id: string;
  symbol: string;
  requested_start: number;
  start_time: number;
  /** Öffnungszeit der letzten sichtbaren M1-Kerze */
  cursor_time: number;
  /** Aktueller Replay-Zeitpunkt (cursor_time + 60) */
  now_time: number;
  ended: boolean;
  end_reason: string | null;
  notice: string | null;
  server_utc_offset_seconds: number;
  created_at: number;
}

export interface ReplayStep {
  state: ReplayState;
  advanced: number;
  candles: Candle[];
  closed: ReplayTrade[];
  /** Indikator-Stopppunkte, die in diesem Schritt ausgelöst wurden */
  pauses?: { indicator_id: string; time: number; text: string }[];
}

export interface ReplayStartInput {
  symbol: string;
  start?: number;
  random?: boolean;
  range_from?: number;
  range_to?: number;
}

// ---- Alarme ------------------------------------------------------------------

export type AlertType = "price" | "indicator";
export type AlertRepeat = "once" | "every";

export interface PriceAlertConfig {
  direction: "above" | "below";
  price: number;
}

export interface IndicatorAlertConfig {
  indicator_id: string;
  params: Record<string, unknown>;
  signals: SignalKind[];
}

export interface AlertItem {
  id: number;
  name: string;
  type: AlertType;
  symbol: string;
  timeframes: Timeframe[];
  config: PriceAlertConfig | IndicatorAlertConfig;
  active: boolean;
  repeat: AlertRepeat;
  cooldown_s: number;
  created_at: number;
  last_triggered_at: number | null;
  trigger_count: number;
}

export interface AlertInput {
  name?: string;
  type: AlertType;
  symbol: string;
  timeframes: Timeframe[];
  config: PriceAlertConfig | IndicatorAlertConfig;
  repeat: AlertRepeat;
  cooldown_s: number;
  active?: boolean;
}

export interface AlertEventItem {
  id: number;
  alert_id: number | null;
  alert_name: string;
  triggered_at: number;
  symbol: string;
  timeframe: string | null;
  message: string;
  pushed: number;
}

export interface PushConfig {
  enabled: boolean;
  public_key: string | null;
  devices: number;
}

/** Gesamtstatistik über alle gespeicherten Backtests (je Währung). */
export interface OverallStats {
  currency: string;
  runs: number;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number | null;
  net_profit: number;
  gross_profit: number;
  gross_loss: number;
  profit_factor: number | null;
  avg_trade: number | null;
  best_trade: number | null;
  worst_trade: number | null;
  worst_drawdown_pct: number;
  profitable_runs: number;
  total_pips: number;
}

export interface UsageSummary {
  total_chart: number;
  total_backtest: number;
  days: { day: string; chart: number; backtest: number }[];
}

export interface BuildInfo {
  version: string;
  commit: string | null;
  commit_date: string | null;
  dirty: boolean;
}
