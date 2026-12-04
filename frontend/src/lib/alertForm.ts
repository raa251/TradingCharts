import type { AlertInput, AlertItem, AlertRepeat, IndicatorMeta, SignalKind, Timeframe } from "./types";

export const MAX_ALERT_TIMEFRAMES = 4;

export interface AlertDraft {
  name: string;
  type: "price" | "indicator";
  symbol: string;
  timeframes: Timeframe[];
  direction: "above" | "below";
  /** Rohtext aus dem Eingabefeld (Komma oder Punkt erlaubt) */
  price: string;
  indicatorId: string;
  params: Record<string, unknown>;
  signals: SignalKind[];
  repeat: AlertRepeat;
  cooldownMin: number;
}

export function emptyDraft(symbol: string, timeframe: Timeframe): AlertDraft {
  return {
    name: "",
    type: "price",
    symbol,
    timeframes: [timeframe],
    direction: "above",
    price: "",
    indicatorId: "",
    params: {},
    signals: ["buy", "sell"],
    repeat: "once",
    cooldownMin: 5,
  };
}

/** Schaltet einen Timeframe an/aus (mindestens 1, höchstens 4; Reihenfolge wie in `order`). */
export function toggleTimeframe(current: Timeframe[], tf: Timeframe, order: readonly Timeframe[]): Timeframe[] {
  const has = current.includes(tf);
  if (has && current.length === 1) return current;
  if (!has && current.length >= MAX_ALERT_TIMEFRAMES) return current;
  const next = has ? current.filter((t) => t !== tf) : [...current, tf];
  return order.filter((t) => next.includes(t));
}

export function parsePrice(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  return text.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
}

export type BuildResult = { ok: true; input: AlertInput } | { ok: false; error: string };

export function buildAlertInput(draft: AlertDraft): BuildResult {
  if (!draft.symbol) return { ok: false, error: "Bitte ein Symbol wählen." };
  const base = {
    name: draft.name.trim() || undefined,
    symbol: draft.symbol,
    repeat: draft.repeat,
    cooldown_s: Math.max(0, Math.round(draft.cooldownMin * 60)),
  };
  if (draft.type === "price") {
    const price = parsePrice(draft.price);
    if (price === null) return { ok: false, error: "Bitte einen gültigen Preis eingeben." };
    // Preisalarm gilt unabhängig vom Timeframe (Tick-basiert)
    return {
      ok: true,
      input: { ...base, type: "price", timeframes: [draft.timeframes[0] ?? "M1"], config: { direction: draft.direction, price } },
    };
  }
  if (!draft.indicatorId) return { ok: false, error: "Bitte einen Indikator wählen." };
  if (draft.signals.length === 0) return { ok: false, error: "Mindestens ein Signaltyp nötig." };
  if (draft.timeframes.length === 0) return { ok: false, error: "Mindestens ein Timeframe nötig." };
  return {
    ok: true,
    input: {
      ...base,
      type: "indicator",
      timeframes: draft.timeframes,
      config: { indicator_id: draft.indicatorId, params: draft.params, signals: draft.signals },
    },
  };
}

export function defaultParams(meta: IndicatorMeta | undefined): Record<string, unknown> {
  return Object.fromEntries((meta?.params ?? []).map((p) => [p.name, p.default]));
}

/** Kurzbeschreibung der Bedingung für die Alarmliste. */
export function describeAlert(a: AlertItem, indicators: IndicatorMeta[]): string {
  if (a.type === "price") {
    const c = a.config as { direction: string; price: number };
    return `${a.symbol} ${c.direction === "above" ? "steigt über" : "fällt unter"} ${c.price}`;
  }
  const c = a.config as { indicator_id: string; signals: SignalKind[] };
  const name = indicators.find((i) => i.id === c.indicator_id)?.name ?? c.indicator_id;
  return `${a.symbol} ${a.timeframes.join("/")} · ${name} (${c.signals.join(", ")})`;
}
