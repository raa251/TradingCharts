// Zeitzonen-Anzeige: alle Zeiten werden intern als UTC-Sekunden geführt und nur zur Anzeige umgerechnet.
// Standard ist die Lokalzeit des Geräts (statt UTC), umschaltbar in den Einstellungen.

export type TzMode = "local" | "utc";

const KEY = "tc-tz";
let mode: TzMode = "local";

export function getTzMode(): TzMode {
  return mode;
}

const listeners = new Set<() => void>();

export function subscribeTz(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function setTzMode(next: TzMode): void {
  mode = next;
  listeners.forEach((fn) => fn());
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* ignorieren */
  }
}

/** Gespeicherten Modus laden (nur im Browser aufrufen). */
export function loadTzMode(): TzMode {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "utc" || v === "local") mode = v;
  } catch {
    /* ignorieren */
  }
  return mode;
}

export function tzLabel(): string {
  return mode === "utc" ? "UTC" : "Lokalzeit";
}

/** Abstand der Anzeigezeit zu UTC in Sekunden für diesen Zeitpunkt (inkl. Sommerzeit). */
export function offsetSeconds(unix: number): number {
  return mode === "utc" ? 0 : -new Date(unix * 1000).getTimezoneOffset() * 60;
}

const pad = (n: number) => String(n).padStart(2, "0");

function wall(unix: number): Date {
  return new Date((unix + offsetSeconds(unix)) * 1000);
}

/** "2026-12-10" in der Anzeigezeit. */
export function formatDate(unix: number): string {
  const d = wall(unix);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "2026-12-10 17:19" in der Anzeigezeit. */
export function formatDateTime(unix: number): string {
  const d = wall(unix);
  return `${formatDate(unix)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function formatTime(unix: number): string {
  const d = wall(unix);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Dateiname-tauglich: "2026_12_10". */
export function formatDateUnderscore(unix: number): string {
  return formatDate(unix).replace(/-/g, "_");
}

/** Eingegebenes Datum + Uhrzeit (in der Anzeigezeit) -> Unix-Sekunden; null bei ungültiger Eingabe. */
export function parseWallTime(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [y, mo, day, h, mi] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
  if (mo < 1 || mo > 12 || day < 1 || day > 31 || h > 23 || mi > 59) return null;
  const asUtc = new Date(Date.UTC(y, mo - 1, day, h, mi));
  if (asUtc.getUTCMonth() !== mo - 1 || asUtc.getUTCDate() !== day) return null; // z. B. 31.02.
  if (mode === "utc") return asUtc.getTime() / 1000;
  const local = new Date(y, mo - 1, day, h, mi);
  return local.getTime() / 1000;
}

// ---- Lightweight Charts: Achsenbeschriftung und Crosshair in der Anzeigezeit -----------------------

/** Tick-Beschriftung der Zeitachse (type: 0 Jahr, 1 Monat, 2 Tag, 3/4 Uhrzeit). */
export function tickMarkFormatter(time: number, type: number): string {
  const d = wall(time);
  switch (type) {
    case 0:
      return String(d.getUTCFullYear());
    case 1:
      return d.toLocaleDateString("de-AT", { month: "short", timeZone: "UTC" });
    case 2:
      return String(d.getUTCDate());
    default:
      return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
}

/** Crosshair-Beschriftung unten. */
export function crosshairTimeFormatter(time: number): string {
  return formatDateTime(time);
}
