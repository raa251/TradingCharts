import { formatDateTime, tzLabel } from "./timezone";

export function formatPrice(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "–";
  return value.toFixed(Math.max(0, digits));
}

export function formatVolume(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return String(Math.round(value));
}

/** 7200 -> "UTC+2", 19800 -> "UTC+5:30", -18000 -> "UTC−5" */
export function formatUtcOffset(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "UTC±?";
  const sign = seconds < 0 ? "−" : "+";
  const abs = Math.abs(seconds);
  const hours = Math.floor(abs / 3600);
  const minutes = Math.floor((abs % 3600) / 60);
  return `UTC${sign}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

/** Datum + Uhrzeit in der Anzeigezeit (Lokalzeit oder UTC, siehe Einstellungen). */
export function formatDisplayDateTime(unixSeconds: number): string {
  return `${formatDateTime(unixSeconds)} ${tzLabel() === "UTC" ? "UTC" : ""}`.trim();
}

/** Restzeit bis zum Kerzenende: "04:12", "1:04:12" bzw. "2d 03:10:00". */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, "0");
  if (d > 0) return `${d}d ${p(h)}:${p(m)}:${p(s % 60)}`;
  if (h > 0) return `${h}:${p(m)}:${p(s % 60)}`;
  return `${p(m)}:${p(s % 60)}`;
}

/** Dauer als "2 h 05 min", "12 min" oder "45 s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")} min`;
  if (m > 0) return `${m} min`;
  return `${s} s`;
}
