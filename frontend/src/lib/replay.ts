// Reine Hilfsfunktionen des Backtests (ohne React, daher testbar). Alle Zeiten sind UTC.

/** Wiedergabegeschwindigkeiten in M1-Kerzen pro Sekunde (1 = eine Minute Marktzeit pro Sekunde). */
export const SPEEDS = [1, 3, 10, 30, 60, 300] as const;
export const DEFAULT_SPEED = 10;

/** Wie viele M1-Kerzen pro Anfrage und welche Pause dazwischen, damit die Wiedergabe flüssig bleibt. */
export function stepPlan(speed: number): { steps: number; delayMs: number } {
  const safe = speed > 0 ? speed : 1;
  const steps = Math.max(1, Math.round(safe * 0.25));
  return { steps, delayMs: Math.max(100, (steps / safe) * 1000) };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" (UTC) für `days` Tage vor `nowSec`. */
export function dateDaysAgo(days: number, nowSec: number): string {
  const d = new Date((nowSec - days * 86_400) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Datum + Uhrzeit (beide als UTC gemeint) -> Unix-Sekunden; null bei ungültiger Eingabe. */
export function parseUtcInput(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [y, mo, day, h, mi] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
  if (mo < 1 || mo > 12 || day < 1 || day > 31 || h > 23 || mi > 59) return null;
  const ms = Date.UTC(y, mo - 1, day, h, mi);
  const check = new Date(ms);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== day) return null; // z. B. 31.02.
  return ms / 1000;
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
