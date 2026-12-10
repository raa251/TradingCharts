// Reine Logik des Zeichentools (ohne Chart-Abhängigkeit, daher testbar).
// Zeichnungen speichern absolute Zeit (UTC-Sekunden) + Preis und sind damit unabhängig vom Timeframe.

export type DrawingType = "trend" | "ray" | "hline" | "vline" | "rect" | "fib" | "text" | "long" | "short";

export interface DrawPoint {
  time: number;
  price: number;
}

export interface Drawing {
  id: string;
  type: DrawingType;
  points: DrawPoint[];
  color: string;
  width: number;
  text?: string;
}

export const DRAWING_TYPES: DrawingType[] = ["trend", "ray", "hline", "vline", "rect", "fib", "text", "long", "short"];

/** Positionszeichnung: points = [Einstieg, Ziel (TP), Stopp (SL)]; TP und SL teilen die rechte Zeit. */
export const isPosition = (t: DrawingType): boolean => t === "long" || t === "short";

export const TOOL_LABELS: Record<DrawingType, string> = {
  trend: "Trendlinie",
  ray: "Strahl",
  hline: "Horizontale Linie",
  vline: "Vertikale Linie",
  rect: "Box",
  fib: "Fibonacci-Retracement",
  text: "Text",
  long: "Long-Position",
  short: "Short-Position",
};

export const POINTS_NEEDED: Record<DrawingType, number> = {
  trend: 2,
  ray: 2,
  hline: 1,
  vline: 1,
  rect: 2,
  fib: 2,
  text: 1,
  long: 3,
  short: 3,
};

export const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;
export const MAX_DRAWINGS_PER_SYMBOL = 200;
export const DEFAULT_DRAW_COLOR = "#2962ff";

/** Fibonacci-Preise: 0 liegt am zweiten, 1 am ersten Punkt (wie bei TradingView). */
export function fibPrices(p1: DrawPoint, p2: DrawPoint): { ratio: number; price: number }[] {
  return FIB_RATIOS.map((ratio) => ({ ratio, price: p2.price + (p1.price - p2.price) * ratio }));
}

// ---- Zeit <-> logischer Index -------------------------------------------------------------------
// Zeiten außerhalb der geladenen Kerzen (Zukunft, älter als Historie) werden mit der Kerzenlänge
// extrapoliert; so sind Zeichnungen in die Zukunft möglich und bleiben beim Timeframe-Wechsel erhalten.

export function timeToLogical(time: number, bars: readonly number[], step: number): number | null {
  const n = bars.length;
  if (n === 0 || !(step > 0)) return null;
  if (time <= bars[0]) return (time - bars[0]) / step;
  if (time >= bars[n - 1]) return n - 1 + (time - bars[n - 1]) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (bars[mid] <= time) lo = mid;
    else hi = mid;
  }
  return lo + (time - bars[lo]) / (bars[hi] - bars[lo]);
}

export function logicalToTime(logical: number, bars: readonly number[], step: number, snap = true): number | null {
  const n = bars.length;
  if (n === 0 || !(step > 0)) return null;
  const l = snap ? Math.round(logical) : logical;
  if (l <= 0) return bars[0] + l * step;
  if (l >= n - 1) return bars[n - 1] + (l - (n - 1)) * step;
  const i = Math.floor(l);
  return bars[i] + (l - i) * (bars[i + 1] - bars[i]);
}

// ---- Treffertest (Pixel-Koordinaten) ------------------------------------------------------------

export function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Abstand eines Punktes zu einem Strahl, der bei (x1,y1) beginnt und durch (x2,y2) läuft. */
export function distToRay(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, ((px - x1) * dx + (py - y1) * dy) / len2);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Abstand zum Rand eines Rechtecks; 0, wenn der Punkt innen liegt (Box ist als Fläche anklickbar). */
export function distToRect(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const dx = Math.max(left - px, 0, px - right);
  const dy = Math.max(top - py, 0, py - bottom);
  return Math.hypot(dx, dy);
}

// ---- Bereinigung gespeicherter Daten ------------------------------------------------------------

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function sanitizeOne(raw: unknown): Drawing | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const type = r.type as DrawingType;
  if (!DRAWING_TYPES.includes(type)) return null;
  if (typeof r.id !== "string" || r.id.length === 0 || r.id.length > 40) return null;
  if (!Array.isArray(r.points) || r.points.length !== POINTS_NEEDED[type]) return null;
  const points: DrawPoint[] = [];
  for (const p of r.points) {
    const q = p as Record<string, unknown> | null;
    if (!q || typeof q.time !== "number" || typeof q.price !== "number") return null;
    if (!Number.isFinite(q.time) || !Number.isFinite(q.price)) return null;
    points.push({ time: q.time, price: q.price });
  }
  const color = typeof r.color === "string" && COLOR_RE.test(r.color) ? r.color : DEFAULT_DRAW_COLOR;
  const width = typeof r.width === "number" && r.width >= 1 && r.width <= 6 ? Math.round(r.width) : 2;
  const d: Drawing = { id: r.id, type, points, color, width };
  if (type === "text") d.text = typeof r.text === "string" ? r.text.slice(0, 200) : "";
  return d;
}

export function sanitizeDrawings(raw: unknown): Drawing[] {
  if (!Array.isArray(raw)) return [];
  const out: Drawing[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const d = sanitizeOne(item);
    if (!d || seen.has(d.id)) continue;
    seen.add(d.id);
    out.push(d);
    if (out.length >= MAX_DRAWINGS_PER_SYMBOL) break;
  }
  return out;
}

/** Zeichnungen aller Symbole: { SYMBOL: Drawing[] }, fehlerhafte Einträge werden verworfen. */
export function sanitizeDrawingsMap(raw: unknown): Record<string, Drawing[]> {
  const out: Record<string, Drawing[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [symbol, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[\w.#+\-]{1,32}$/.test(symbol)) continue;
    const drawings = sanitizeDrawings(list);
    if (drawings.length > 0) out[symbol] = drawings;
  }
  return out;
}

export function newDrawingId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
