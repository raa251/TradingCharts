import { COLORS, seriesColor } from "./indicatorRender";
import type { IndicatorMeta, IndicatorResult } from "./types";

/** Kurzbeschreibung der Parameter für die Chart-Legende: höchstens `max` Werte, bei mehr mit „…“. */
export function shortParams(meta: IndicatorMeta, values: Record<string, unknown>, max = 3): string {
  const shown = meta.params.slice(0, max).map((p) => {
    const v = values[p.name] ?? p.default;
    return typeof v === "boolean" ? (v ? "an" : "aus") : String(v);
  });
  return shown.join(", ") + (meta.params.length > max ? ", …" : "");
}

/** Beschriftung einer Legendenzeile, z. B. „EMA (20)“. */
export function legendLabel(meta: IndicatorMeta, values: Record<string, unknown>, max = 3): string {
  const params = shortParams(meta, values, max);
  return params ? `${meta.name} (${params})` : meta.name;
}

/** Farbpunkt der Zeile: Farbe der ersten Linie, sonst Standardfarbe (z. B. bei reinen Zonen-/Signal-Indikatoren). */
export function legendColor(result: IndicatorResult | null): string {
  const first = result?.series[0];
  return first ? seriesColor(first, 0) : COLORS.line;
}
