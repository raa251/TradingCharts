// Reine Hilfsfunktionen des Backtests (ohne React, daher testbar). Zeiten intern UTC, Anzeige/Eingabe in der Anzeigezeit.
import { formatDate, formatDateUnderscore } from "./timezone";

/** Wiedergabegeschwindigkeiten in M1-Kerzen pro Sekunde (1 = eine Minute Marktzeit pro Sekunde). */
export const SPEEDS = [1, 3, 10, 30, 60, 300] as const;
export const DEFAULT_SPEED = 10;

/** Wie viele M1-Kerzen pro Anfrage und welche Pause dazwischen, damit die Wiedergabe flüssig bleibt. */
export function stepPlan(speed: number): { steps: number; delayMs: number } {
  const safe = speed > 0 ? speed : 1;
  const steps = Math.max(1, Math.round(safe * 0.25));
  return { steps, delayMs: Math.max(100, (steps / safe) * 1000) };
}

/** "YYYY-MM-DD" (Anzeigezeit) für `days` Tage vor `nowSec`. */
export function dateDaysAgo(days: number, nowSec: number): string {
  return formatDate(nowSec - days * 86_400);
}

/** Symbol ohne Broker-Suffix: "XAUUSD.cash" -> "XAUUSD", "EURUSD.r" -> "EURUSD". */
export function baseSymbol(symbol: string): string {
  return symbol.split(/[.#]/)[0] || symbol;
}

/** Standardname beim Speichern: Symbol_JJJJ_MM_TT_JJJJ_MM_TT (Start- und Enddatum des Backtests). */
export function defaultSaveName(symbol: string, startSec: number, endSec: number): string {
  return `${baseSymbol(symbol)}_${formatDateUnderscore(startSec)}_${formatDateUnderscore(endSec)}`;
}

export type RandomRange = "3m" | "1y" | "2y";
export const RANDOM_RANGES: { id: RandomRange; label: string; days: number }[] = [
  { id: "3m", label: "Letzte 3 Monate", days: 92 },
  { id: "1y", label: "Letztes Jahr", days: 365 },
  { id: "2y", label: "Letzte 2 Jahre", days: 730 },
];

/** Zufallsbereich: bis vor 3 Tage (damit genug Daten zum Vorwärtsspielen übrig sind). */
export function randomBounds(range: RandomRange, nowSec: number): { range_from: number; range_to: number } {
  const days = RANDOM_RANGES.find((r) => r.id === range)?.days ?? 365;
  const now = Math.floor(nowSec); // Backend erwartet ganze Sekunden
  return { range_from: now - days * 86_400, range_to: now - 3 * 86_400 };
}

import type { ReplayTrade } from "./types";

const REASON_TEXT: Record<ReplayTrade["exit_reason"], string> = {
  sl: "Stopp ausgelöst",
  tp: "Ziel erreicht",
  manual: "Position geschlossen",
  end: "Am Ende geschlossen",
};

/** Kurztext für Hinweise: "Stopp ausgelöst: Long −100,00 USD". */
export function describeClosed(t: ReplayTrade, currency: string): string {
  const sign = t.pnl < 0 ? "−" : t.pnl > 0 ? "+" : "";
  const money = `${sign}${Math.abs(t.pnl).toLocaleString("de-AT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`.trim();
  return `${REASON_TEXT[t.exit_reason]}: ${t.side === "long" ? "Long" : "Short"} ${money}`;
}

/** Nächste/vorherige Wiedergabegeschwindigkeit aus SPEEDS (bleibt an den Enden stehen). */
export function nextSpeed(current: number, dir: 1 | -1): number {
  const list = [...SPEEDS].sort((a, b) => a - b);
  if (dir === 1) return list.find((s) => s > current) ?? list[list.length - 1];
  return [...list].reverse().find((s) => s < current) ?? list[0];
}
