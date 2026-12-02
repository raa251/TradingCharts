import type { Candle } from "./types";

export type ApplyMode = "append" | "replace-last" | "replace-all" | "ignore";

/**
 * Wendet ein Live-Kerzen-Update auf die lokale Kerzenliste an (mutiert die Liste).
 *
 * - neuere Zeit      -> neue Kerze anhängen
 * - gleiche Zeit     -> laufende Kerze ersetzen (kein neuer Balken pro Tick)
 * - ältere Zeit      -> nur kürzlich vorhandene Kerzen aktualisieren (finaler Stand nach Kerzenwechsel)
 *
 * Der Rückgabewert sagt dem Chart, ob `series.update()` genügt oder `setData()` nötig ist
 * (Lightweight Charts erlaubt `update()` nur für die letzte oder eine neue Kerze).
 */
export function applyCandleUpdate(list: Candle[], candle: Candle): ApplyMode {
  const last = list[list.length - 1];
  if (!last || candle.time > last.time) {
    list.push(candle);
    return "append";
  }
  if (candle.time === last.time) {
    list[list.length - 1] = candle;
    return "replace-last";
  }
  const stop = Math.max(0, list.length - 6);
  for (let i = list.length - 2; i >= stop; i--) {
    if (list[i].time === candle.time) {
      list[i] = candle;
      return "replace-all";
    }
    if (list[i].time < candle.time) break;
  }
  return "ignore";
}

/** Fügt ältere Kerzen vorne an (dedupliziert, sortiert). Gibt die Anzahl neu hinzugekommener Kerzen zurück. */
export function prependOlder(list: Candle[], older: Candle[]): number {
  if (older.length === 0) return 0;
  const first = list[0]?.time ?? Infinity;
  const fresh = older.filter((c) => c.time < first).sort((a, b) => a.time - b.time);
  if (fresh.length === 0) return 0;
  list.unshift(...fresh);
  return fresh.length;
}
