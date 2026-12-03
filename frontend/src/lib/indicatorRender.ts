// Reine Hilfsfunktionen für die Darstellung von Indikator-Ergebnissen (ohne Chart-Abhängigkeit, daher testbar).

import type { LevelData, LineSeriesData, MarkerData, SignalKind, ZoneData } from "./types";

export const COLORS = {
  up: "#26a69a",
  down: "#ef5350",
  info: "#f0b90b",
  line: "#2962ff",
} as const;

const SERIES_PALETTE = ["#2962ff", "#f0b90b", "#ab47bc", "#26c6da", "#ff7043", "#9ccc65"];

export function seriesColor(series: LineSeriesData, index: number): string {
  return series.color ?? SERIES_PALETTE[index % SERIES_PALETTE.length];
}

export interface LinePoint {
  time: number;
  value: number;
}

/** Nur endliche Werte, aufsteigend und ohne doppelte Zeitstempel (Voraussetzung von Lightweight Charts). */
export function linePoints(series: LineSeriesData): LinePoint[] {
  const out: LinePoint[] = [];
  for (const p of series.points) {
    if (!Number.isFinite(p.value) || !Number.isFinite(p.time)) continue;
    const last = out[out.length - 1];
    if (last && p.time <= last.time) {
      if (p.time === last.time) out[out.length - 1] = { time: p.time, value: p.value };
      continue;
    }
    out.push({ time: p.time, value: p.value });
  }
  return out;
}

export interface MarkerSpec {
  time: number;
  position: "aboveBar" | "belowBar" | "inBar";
  shape: "arrowUp" | "arrowDown" | "circle";
  color: string;
  text: string;
}

const MARKER_STYLE: Record<SignalKind, Pick<MarkerSpec, "position" | "shape" | "color">> = {
  buy: { position: "belowBar", shape: "arrowUp", color: COLORS.up },
  sell: { position: "aboveBar", shape: "arrowDown", color: COLORS.down },
  info: { position: "inBar", shape: "circle", color: COLORS.info },
};

/** Marker aufsteigend nach Zeit (Pflicht für das Marker-Plugin). */
export function markerSpecs(markers: MarkerData[]): MarkerSpec[] {
  return markers
    .filter((m) => Number.isFinite(m.time))
    .map((m) => ({ time: m.time, text: m.text, ...MARKER_STYLE[m.kind] }))
    .sort((a, b) => a.time - b.time);
}

/** Erster Balken-Zeitpunkt >= time (Binärsuche). `null`, wenn time nach dem letzten Balken liegt. */
export function snapToBar(time: number, barTimes: readonly number[]): number | null {
  let lo = 0;
  let hi = barTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo < barTimes.length ? barTimes[lo] : null;
}

/** Letzter Balken-Zeitpunkt <= time. `null`, wenn time vor dem ersten Balken liegt. */
export function snapToBarBefore(time: number, barTimes: readonly number[]): number | null {
  let lo = 0;
  let hi = barTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (barTimes[mid] <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? barTimes[lo - 1] : null;
}

export interface Span {
  /** Balken-Zeitpunkt des Starts */
  from: number;
  /** Balken-Zeitpunkt des Endes; null = bis zum rechten Rand */
  to: number | null;
}

/**
 * Bildet einen Zeitbereich eines Indikators auf vorhandene Balken ab (Zeiten höherer Timeframes
 * fallen oft zwischen zwei Balken). `null`, wenn nichts davon sichtbar zu zeichnen ist.
 */
export function spanOnBars(timeFrom: number, timeTo: number | null, barTimes: readonly number[]): Span | null {
  if (barTimes.length === 0) return null;
  const from = snapToBar(timeFrom, barTimes);
  if (from === null) return null;
  if (timeTo === null) return { from, to: null };
  const to = snapToBarBefore(timeTo, barTimes);
  if (to === null || to < from) return null;
  return { from, to };
}

export function zoneColor(zone: ZoneData): string {
  if (zone.color) return zone.color;
  if (zone.kind.includes("bull") || zone.kind.includes("demand")) return COLORS.up;
  if (zone.kind.includes("bear") || zone.kind.includes("supply")) return COLORS.down;
  return COLORS.line;
}

export function levelColor(level: LevelData): string {
  return level.color ?? COLORS.info;
}

/** "#rrggbb" + Alpha -> rgba(...). Andere Farbformate werden unverändert zurückgegeben. */
export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
