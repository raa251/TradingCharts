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

/**
 * x-Koordinate zu einem (auch gebrochenen) logischen Index. `logicalToCoordinate` von Lightweight Charts
 * liefert für Nicht-Ganzzahlen stumpf 0 – deshalb zwischen den benachbarten ganzzahligen Kerzen interpolieren.
 */
export function logicalToX(coordOf: (logical: number) => number | null, logical: number): number | null {
  const i = Math.floor(logical);
  const a = coordOf(i);
  if (a === null) return null;
  if (logical === i) return a;
  const b = coordOf(i + 1);
  return b === null ? null : a + (logical - i) * (b - a);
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

// ---- Anfasser (Skalieren wie bei TradingView) ---------------------------------------------------

/** Box: Ecken (tl, tr, br, bl) und Kanten (t, r, b, l). Position: tp/sl (Preis), entry (Einstiegspreis), left/right (Breite). */
export type Handle = "tl" | "t" | "tr" | "r" | "br" | "b" | "bl" | "l" | "tp" | "sl" | "entry" | "left" | "right";

export const RECT_HANDLES: Handle[] = ["tl", "tr", "br", "bl", "t", "r", "b", "l"];
export const POSITION_HANDLES: Handle[] = ["entry", "tp", "sl", "left", "right"];

export interface PxPoint {
  x: number;
  y: number;
}

export interface HandleSpot {
  id: Handle;
  x: number;
  y: number;
  /** CSS-Cursor beim Überfahren */
  cursor: string;
  /** Kante, an der man ebenfalls ziehen kann (Bildschirmkoordinaten) */
  edge?: [number, number, number, number];
}

export function handleCursor(h: Handle): string {
  switch (h) {
    case "tl":
    case "br":
      return "nwse-resize";
    case "tr":
    case "bl":
      return "nesw-resize";
    case "t":
    case "b":
    case "tp":
    case "sl":
    case "entry":
      return "ns-resize";
    default:
      return "ew-resize";
  }
}

/** Anfasser einer Box bzw. Positionszeichnung in Bildschirmkoordinaten (px = Pixelpunkte der Zeichnung). */
export function handleSpots(type: DrawingType, px: PxPoint[]): HandleSpot[] {
  if (type === "rect" && px.length >= 2) {
    const l = Math.min(px[0].x, px[1].x);
    const r = Math.max(px[0].x, px[1].x);
    const t = Math.min(px[0].y, px[1].y);
    const b = Math.max(px[0].y, px[1].y);
    const mx = (l + r) / 2;
    const my = (t + b) / 2;
    const spot = (id: Handle, x: number, y: number, edge?: [number, number, number, number]): HandleSpot => ({
      id,
      x,
      y,
      cursor: handleCursor(id),
      edge,
    });
    return [
      spot("tl", l, t),
      spot("tr", r, t),
      spot("br", r, b),
      spot("bl", l, b),
      spot("t", mx, t, [l, t, r, t]),
      spot("b", mx, b, [l, b, r, b]),
      spot("l", l, my, [l, t, l, b]),
      spot("r", r, my, [r, t, r, b]),
    ];
  }
  if (isPosition(type) && px.length >= 3) {
    const [a, tp, sl] = px;
    const l = a.x;
    const r = Math.max(tp.x, a.x);
    const mx = (l + r) / 2;
    const top = Math.min(tp.y, sl.y);
    const bottom = Math.max(tp.y, sl.y);
    return [
      { id: "entry", x: mx, y: a.y, cursor: "ns-resize" },
      { id: "tp", x: mx, y: tp.y, cursor: "ns-resize", edge: [l, tp.y, r, tp.y] },
      { id: "sl", x: mx, y: sl.y, cursor: "ns-resize", edge: [l, sl.y, r, sl.y] },
      { id: "left", x: l, y: a.y, cursor: "ew-resize", edge: [l, top, l, bottom] },
      { id: "right", x: r, y: a.y, cursor: "ew-resize", edge: [r, top, r, bottom] },
    ];
  }
  return [];
}

/** Welcher Anfasser liegt unter (x, y)? Punkte haben Vorrang vor Kanten; Ecken vor Kantenmitten. */
export function hitHandle(spots: HandleSpot[], x: number, y: number, pointPx: number, edgePx: number): Handle | null {
  let best: { id: Handle; d: number } | null = null;
  for (const s of spots) {
    const d = Math.hypot(s.x - x, s.y - y);
    if (d <= pointPx && (!best || d < best.d)) best = { id: s.id, d };
  }
  if (best) return best.id;
  for (const s of spots) {
    if (!s.edge) continue;
    const d = distToSegment(x, y, s.edge[0], s.edge[1], s.edge[2], s.edge[3]);
    if (d <= edgePx && (!best || d < best.d)) best = { id: s.id, d };
  }
  return best ? best.id : null;
}

/** Box mit gezogenem Anfasser neu berechnen; `pt` ist die (eingerastete) Mausposition. */
export function applyRectHandle(points: DrawPoint[], handle: Handle, pt: DrawPoint): DrawPoint[] {
  let left = Math.min(points[0].time, points[1].time);
  let right = Math.max(points[0].time, points[1].time);
  let high = Math.max(points[0].price, points[1].price);
  let low = Math.min(points[0].price, points[1].price);
  if (handle.includes("l")) left = pt.time;
  if (handle.includes("r")) right = pt.time;
  if (handle.includes("t")) high = pt.price;
  if (handle.includes("b")) low = pt.price;
  return [
    { time: Math.min(left, right), price: Math.max(high, low) },
    { time: Math.max(left, right), price: Math.min(high, low) },
  ];
}

/** Long/Short [Einstieg, Ziel, Stopp] mit gezogenem Anfasser neu berechnen. */
export function applyPositionHandle(points: DrawPoint[], handle: Handle, pt: DrawPoint): DrawPoint[] {
  const [entry, tp, sl] = points;
  switch (handle) {
    case "tp":
      return [entry, { ...tp, price: pt.price }, sl];
    case "sl":
      return [entry, tp, { ...sl, price: pt.price }];
    case "entry":
      return [{ ...entry, price: pt.price }, tp, sl];
    case "right":
      return pt.time > entry.time ? [entry, { ...tp, time: pt.time }, { ...sl, time: pt.time }] : points;
    case "left":
      return pt.time < tp.time ? [{ ...entry, time: pt.time }, tp, sl] : points;
    default:
      return points;
  }
}
