// Allgemeine Einstellungen (Backtest-Verhalten, Zeitzone). Werden lokal und in den Benutzer-Einstellungen gespeichert.
import { SPEEDS, DEFAULT_SPEED } from "./replay";
import type { TzMode } from "./timezone";

export interface Prefs {
  /** Backtest nach jedem Take-Profit/Stop-Loss anhalten */
  pauseOnClose: boolean;
  /** Backtest an Indikator-Stopppunkten anhalten (z. B. IFVG inversed) */
  pauseOnIndicator: boolean;
  /** Standard-Wiedergabegeschwindigkeit (M1-Kerzen pro Sekunde) */
  defaultSpeed: number;
  /** Zeitzone der Anzeige */
  timezone: TzMode;
  /** Chart-Hintergrund einfärben, solange ein Trade aktiv ist */
  tradeBg: boolean;
  tradeBgColor: string;
  /** Bei Symbol-/Timeframe-Wechsel die Auto-Skalierung der Preisachse dauerhaft einschalten */
  autoScaleOnChange: boolean;
  /** Fixes Risk-Reward im Backtest (TP folgt dem SL); null = aus */
  fixedRr: number | null;
}

export const DEFAULT_PREFS: Prefs = {
  pauseOnClose: true,
  pauseOnIndicator: true,
  defaultSpeed: DEFAULT_SPEED,
  timezone: "local",
  tradeBg: true,
  tradeBgColor: "#2962ff",
  autoScaleOnChange: false,
  fixedRr: null,
};

export function sanitizePrefs(raw: unknown): Prefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const speed = Number(r.defaultSpeed);
  return {
    pauseOnClose:
      typeof r.pauseOnClose === "boolean"
        ? r.pauseOnClose
        : DEFAULT_PREFS.pauseOnClose,
    pauseOnIndicator:
      typeof r.pauseOnIndicator === "boolean"
        ? r.pauseOnIndicator
        : DEFAULT_PREFS.pauseOnIndicator,
    defaultSpeed: (SPEEDS as readonly number[]).includes(speed)
      ? speed
      : DEFAULT_PREFS.defaultSpeed,
    timezone: r.timezone === "utc" ? "utc" : "local",
    tradeBg: typeof r.tradeBg === "boolean" ? r.tradeBg : DEFAULT_PREFS.tradeBg,
    autoScaleOnChange: typeof r.autoScaleOnChange === "boolean" ? r.autoScaleOnChange : DEFAULT_PREFS.autoScaleOnChange,
    fixedRr: typeof r.fixedRr === "number" && r.fixedRr > 0 && r.fixedRr <= 100 ? r.fixedRr : null,
    tradeBgColor:
      typeof r.tradeBgColor === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(r.tradeBgColor)
        ? r.tradeBgColor
        : DEFAULT_PREFS.tradeBgColor,
  };
}
