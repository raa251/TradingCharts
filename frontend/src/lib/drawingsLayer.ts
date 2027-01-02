import type {
  IChartApi,
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import {
  FIB_RATIOS,
  applyPositionHandle,
  applyRectHandle,
  handleSpots,
  hitHandle,
  type Handle,
  POINTS_NEEDED,
  distToRay,
  distToRect,
  distToSegment,
  fibPrices,
  logicalToTime,
  logicalToX,
  isPosition,
  newDrawingId,
  timeToLogical,
  type DrawPoint,
  type Drawing,
  type DrawingType,
} from "./drawings";
import { withAlpha } from "./indicatorRender";
import {
  DEFAULT_ACCOUNT,
  formatMoney,
  positionMetrics,
  type Account,
  type ContractInfo,
} from "./risk";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface DrawingsCallbacks {
  /** Zeichnung neu angelegt */
  onCreate: (drawing: Drawing) => void;
  /** Zeichnungen geändert (Verschieben) – nur am Ende einer Geste */
  onChange: (drawings: Drawing[]) => void;
  onSelect: (id: string | null) => void;
  /** Werkzeug nach dem Zeichnen beendet oder per Esc abgebrochen */
  onToolDone: () => void;
  onDelete: (id: string) => void;
  /** Text für das Text-Werkzeug erfragen (null = abgebrochen) */
  askText: () => string | null;
  /** Klick (ohne Ziehen) auf eine Positionszeichnung -> Kontodaten-Dialog */
  onActivate?: (id: string) => void;
}

interface Px {
  x: number;
  y: number;
}

interface Drag {
  id: string;
  /** "move" = ganze Zeichnung, Zahl = Index des Ankerpunkts */
  mode: "move" | number | Handle;
  startLogical: number;
  startPrice: number;
  original: DrawPoint[];
}

const HIT_PX = 6;
const ANCHOR_PX = 9;
const MIN_DRAG_PX = 3;

/**
 * Zeichen-Ebene: rendert alle Zeichnungen als Series-Primitive (folgt Zoom/Scrollen) und verarbeitet
 * Mausbedienung zum Anlegen, Auswählen und Verschieben. Die Geometrie wird aus Zeit/Preis berechnet.
 */
export class DrawingsLayer implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private drawings: Drawing[] = [];
  private tool: DrawingType | null = null;
  private selectedId: string | null = null;
  private color = "#2962ff";
  private width = 2;
  private draft: DrawPoint[] = [];
  private hover: DrawPoint | null = null;
  private drag: Drag | null = null;
  private dragMoved = false;
  private dragStartPx: Px | null = null;
  private account: Account = DEFAULT_ACCOUNT;
  private contract: ContractInfo = { digits: 5 };
  private cb: DrawingsCallbacks;

  constructor(
    private readonly chart: IChartApi,
    private readonly series: ISeriesApi<"Candlestick", Time>,
    private readonly container: HTMLElement,
    private readonly getBars: () => readonly number[],
    private readonly getStep: () => number,
    callbacks: DrawingsCallbacks,
  ) {
    this.cb = callbacks;
    series.attachPrimitive(this);
    container.addEventListener("pointerdown", this.onPointerDown, true);
    container.addEventListener("touchstart", this.onTouchStart, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("keydown", this.onKeyDown);
  }

  dispose(): void {
    this.container.removeEventListener("pointerdown", this.onPointerDown, true);
    this.container.removeEventListener("touchstart", this.onTouchStart, true);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown);
    try {
      this.series.detachPrimitive(this);
    } catch {
      /* Chart ist bereits entfernt */
    }
  }

  // ---- Zustand von außen -----------------------------------------------------------------------

  setCallbacks(cb: DrawingsCallbacks): void {
    this.cb = cb;
  }

  setDrawings(list: Drawing[]): void {
    this.drawings = list;
    this.requestUpdate?.();
  }

  setTool(tool: DrawingType | null): void {
    this.tool = tool;
    this.draft = [];
    this.hover = null;
    this.container.style.cursor = tool ? "crosshair" : "";
    this.requestUpdate?.();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.requestUpdate?.();
  }

  /** Kontraktdaten und Konto für die Gewinn-/Verlust-/Lot-Anzeige der Positionszeichnungen. */
  setContext(contract: ContractInfo, account: Account): void {
    this.contract = contract;
    this.account = account;
    this.requestUpdate?.();
  }

  setStyle(color: string, width: number): void {
    this.color = color;
    this.width = width;
  }

  // ---- Primitive-Schnittstelle -----------------------------------------------------------------

  attached(param: SeriesAttachedParameter<Time>): void {
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  updateAllViews(): void {}

  private readonly view = {
    zOrder: () => "top" as const,
    renderer: (): IPrimitivePaneRenderer | null => ({
      draw: (target) => this.draw(target),
    }),
  };

  paneViews() {
    return [this.view];
  }

  // ---- Koordinaten ------------------------------------------------------------------------------

  private toPx(p: DrawPoint): Px | null {
    const logical = timeToLogical(p.time, this.getBars(), this.getStep());
    if (logical === null) return null;
    const ts = this.chart.timeScale();
    const x = logicalToX((l) => ts.logicalToCoordinate(l as never), logical);
    const y = this.series.priceToCoordinate(p.price);
    return x === null || y === null ? null : { x, y };
  }

  private fromPx(x: number, y: number): DrawPoint | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.series.coordinateToPrice(y);
    if (logical === null || price === null) return null;
    const time = logicalToTime(logical, this.getBars(), this.getStep(), true);
    return time === null ? null : { time, price };
  }

  private paneSize(): { width: number; height: number } {
    try {
      const s = this.chart.paneSize(0);
      if (s.width > 0 && s.height > 0) return s;
    } catch {
      /* ältere API */
    }
    return {
      width: this.container.clientWidth,
      height: this.container.clientHeight,
    };
  }

  private eventPx(clientX: number, clientY: number): Px | null {
    const r = this.container.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const size = this.paneSize();
    if (x < 0 || y < 0 || x > size.width || y > size.height) return null; // Preis-/Zeitachse nicht abfangen
    return { x, y };
  }

  // ---- Treffertest -----------------------------------------------------------------------------

  private distance(d: Drawing, x: number, y: number): number {
    const pts = d.points.map((p) => this.toPx(p));
    if (pts.some((p) => p === null)) return Infinity;
    const [a, b] = pts as Px[];
    switch (d.type) {
      case "trend":
        return distToSegment(x, y, a.x, a.y, b.x, b.y);
      case "ray":
        return distToRay(x, y, a.x, a.y, b.x, b.y);
      case "hline":
        return Math.abs(y - a.y);
      case "vline":
        return Math.abs(x - a.x);
      case "rect":
        return distToRect(x, y, a.x, a.y, b.x, b.y);
      case "fib": {
        const left = Math.min(a.x, b.x);
        const right = Math.max(a.x, b.x);
        if (x < left - HIT_PX || x > right + HIT_PX) return Infinity;
        let best = Infinity;
        for (const l of fibPrices(d.points[0], d.points[1])) {
          const ly = this.series.priceToCoordinate(l.price);
          if (ly !== null) best = Math.min(best, Math.abs(y - ly));
        }
        return best;
      }
      case "text":
        return Math.hypot(x - a.x, y - a.y) < 40 ? 0 : Infinity;
      case "long":
      case "short": {
        const c = this.toPx(d.points[2]);
        if (!c) return Infinity;
        return distToRect(
          x,
          y,
          a.x,
          Math.min(b.y, c.y),
          b.x,
          Math.max(b.y, c.y),
        );
      }
    }
  }

  private hitDrawing(x: number, y: number): Drawing | null {
    for (let i = this.drawings.length - 1; i >= 0; i--) {
      if (this.distance(this.drawings[i], x, y) <= HIT_PX)
        return this.drawings[i];
    }
    return null;
  }

  private spotsOf(d: Drawing) {
    const px = d.points.map((p) => this.toPx(p));
    if (px.some((p) => p === null)) return [];
    return handleSpots(d.type, px as Px[]);
  }

  private hitAnchor(d: Drawing, x: number, y: number): number | Handle | null {
    if (d.type === "rect" || isPosition(d.type)) return hitHandle(this.spotsOf(d), x, y, ANCHOR_PX, HIT_PX);
    if (d.type === "hline" || d.type === "vline") return null; // nur als Ganzes verschiebbar
    for (let i = 0; i < d.points.length; i++) {
      const p = this.toPx(d.points[i]);
      if (p && Math.hypot(p.x - x, p.y - y) <= ANCHOR_PX) return i;
    }
    return null;
  }

  /** Soll dieses Ereignis dem Zeichentool gehören (statt den Chart zu verschieben)? */
  private wants(px: Px): boolean {
    if (this.tool) return true;
    const sel = this.drawings.find((d) => d.id === this.selectedId);
    if (sel && this.hitAnchor(sel, px.x, px.y) !== null) return true;
    return this.hitDrawing(px.x, px.y) !== null;
  }

  // ---- Ereignisse ------------------------------------------------------------------------------

  /** Gesperrt, solange im Chart eine Kerze ausgewählt wird (Klicks gehören dann dem Chart). */
  locked = false;

  private readonly onTouchStart = (e: TouchEvent): void => {
    if (this.locked) return;
    const t = e.touches[0];
    const px = t && this.eventPx(t.clientX, t.clientY);
    if (px && this.wants(px)) e.stopPropagation();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.locked) return;
    if (e.button !== 0) return;
    const px = this.eventPx(e.clientX, e.clientY);
    if (!px) return;

    if (this.tool) {
      e.preventDefault();
      e.stopPropagation();
      this.place(px);
      return;
    }

    const selected = this.drawings.find((d) => d.id === this.selectedId);
    const anchor = selected ? this.hitAnchor(selected, px.x, px.y) : null;
    const hit =
      selected && anchor !== null ? selected : this.hitDrawing(px.x, px.y);
    if (!hit) {
      if (this.selectedId) this.cb.onSelect(null);
      return; // Chart darf normal verschoben werden
    }
    e.preventDefault();
    e.stopPropagation();
    if (hit.id !== this.selectedId) this.cb.onSelect(hit.id);
    const logical = this.chart.timeScale().coordinateToLogical(px.x);
    const price = this.series.coordinateToPrice(px.y);
    if (logical === null || price === null) return;
    this.drag = {
      id: hit.id,
      mode: anchor ?? "move",
      startLogical: logical,
      startPrice: price,
      original: hit.points.map((p) => ({ ...p })),
    };
    this.dragMoved = false;
    this.dragStartPx = px;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const px = this.eventPx(e.clientX, e.clientY);
    if (this.drag) {
      if (!px) return;
      this.dragTo(px);
      return;
    }
    if (this.tool && this.draft.length > 0 && px) {
      this.hover = this.fromPx(px.x, px.y);
      this.requestUpdate?.();
    }
    if (!this.tool && px) this.updateCursor(px);
  };

  /** Mauszeiger passend zum Anfasser unter der Maus (Größe ändern / verschieben). */
  private updateCursor(px: Px): void {
    const sel = this.drawings.find((d) => d.id === this.selectedId);
    let cursor = "";
    if (sel && (sel.type === "rect" || isPosition(sel.type))) {
      const h = hitHandle(this.spotsOf(sel), px.x, px.y, ANCHOR_PX, HIT_PX);
      if (h) cursor = this.spotsOf(sel).find((s) => s.id === h)?.cursor ?? "";
      else if (this.distance(sel, px.x, px.y) <= HIT_PX) cursor = "move";
    } else if (this.hitDrawing(px.x, px.y)) cursor = "move";
    if (this.container.style.cursor !== cursor) this.container.style.cursor = cursor;
  }

  private lastTap: { id: string; t: number } | null = null;

  private readonly onPointerUp = (): void => {
    if (!this.drag) return;
    const moved = this.dragMoved;
    const id = this.drag.id;
    this.drag = null;
    this.dragMoved = false;
    if (moved) this.cb.onChange(this.drawings);
    else if (this.drawings.find((d) => d.id === id && isPosition(d.type))) {
      // Faceplate erst bei Doppelklick/Doppeltipp (zweiter Klick innerhalb von 450 ms auf dieselbe Position)
      const now = Date.now();
      if (
        this.lastTap &&
        this.lastTap.id === id &&
        now - this.lastTap.t < 450
      ) {
        this.lastTap = null;
        this.cb.onActivate?.(id);
      } else {
        this.lastTap = { id, t: now };
      }
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const el = e.target as HTMLElement | null;
    if (
      el &&
      (el.tagName === "INPUT" ||
        el.tagName === "SELECT" ||
        el.tagName === "TEXTAREA" ||
        el.isContentEditable)
    )
      return;
    if (e.key === "Escape") {
      if (this.draft.length > 0 || this.tool) {
        this.draft = [];
        this.hover = null;
        this.cb.onToolDone();
        this.requestUpdate?.();
      } else if (this.selectedId) {
        this.cb.onSelect(null);
      }
    } else if (
      (e.key === "Delete" || e.key === "Backspace") &&
      this.selectedId &&
      !this.tool
    ) {
      e.preventDefault();
      this.cb.onDelete(this.selectedId);
    }
  };

  private dragTo(px: Px): void {
    const drag = this.drag;
    if (!drag) return;
    const logical = this.chart.timeScale().coordinateToLogical(px.x);
    const price = this.series.coordinateToPrice(px.y);
    if (logical === null || price === null) return;
    const bars = this.getBars();
    const step = this.getStep();
    const dl = logical - drag.startLogical;
    const dp = price - drag.startPrice;
    if (!this.dragMoved && dl === 0 && dp === 0) return;
    this.dragMoved = true;

    const next = this.drawings.map((d) => {
      if (d.id !== drag.id) return d;
      if (typeof drag.mode === "string" && drag.mode !== "move") {
        // Anfasser von Box bzw. Position (wie TradingView): Ecken/Kanten einzeln skalieren
        const pt = this.fromPx(px.x, px.y);
        if (!pt) return d;
        const base = drag.original;
        return {
          ...d,
          points: isPosition(d.type)
            ? applyPositionHandle(base, drag.mode, pt)
            : applyRectHandle(base, drag.mode, pt),
        };
      }
      const points = d.points.map((p, i) => {
        if (drag.mode !== "move" && drag.mode !== i) return p;
        const o = drag.original[i];
        if (drag.mode === "move") {
          const l0 = timeToLogical(o.time, bars, step);
          if (l0 === null) return p;
          const t = logicalToTime(l0 + dl, bars, step, false);
          return t === null ? p : { time: t, price: o.price + dp };
        }
        const pt = this.fromPx(px.x, px.y); // Ankerpunkt folgt der Maus (rastet auf Kerzen ein)
        return pt ?? p;
      });
      return { ...d, points };
    });
    this.drawings = next;
    this.requestUpdate?.();
  }

  private place(px: Px): void {
    const tool = this.tool;
    if (!tool) return;
    const point = this.fromPx(px.x, px.y);
    if (!point) return;
    if (isPosition(tool)) {
      this.placePosition(tool as "long" | "short", px, point);
      return;
    }
    this.draft.push(point);
    if (this.draft.length < POINTS_NEEDED[tool]) {
      this.hover = point;
      this.requestUpdate?.();
      return;
    }
    const points = this.draft;
    this.draft = [];
    this.hover = null;
    let text: string | undefined;
    if (tool === "text") {
      const t = this.cb.askText();
      if (!t || !t.trim()) {
        this.cb.onToolDone();
        this.requestUpdate?.();
        return;
      }
      text = t.trim().slice(0, 200);
    }
    // Zu kurze Zwei-Punkt-Zeichnung (Doppelklick auf dieselbe Stelle) verwerfen
    if (points.length === 2) {
      const a = this.toPx(points[0]);
      const b = this.toPx(points[1]);
      if (a && b && Math.hypot(a.x - b.x, a.y - b.y) < MIN_DRAG_PX) {
        this.draft = [points[0]];
        this.hover = points[0];
        this.requestUpdate?.();
        return;
      }
    }
    const drawing: Drawing = {
      id: newDrawingId(),
      type: tool,
      points,
      color: this.color,
      width: this.width,
      ...(text !== undefined ? { text } : {}),
    };
    this.cb.onCreate(drawing);
    this.cb.onToolDone();
  }

  /** Ein Klick genügt: Ziel/Stopp mit Standardabstand (RR 2) und 20 Kerzen Breite; danach per Ziehen anpassen. */
  private placePosition(
    tool: "long" | "short",
    px: Px,
    entry: DrawPoint,
  ): void {
    const up = tool === "long" ? -1 : 1; // Bildschirm-y wächst nach unten
    const tp = this.fromPx(px.x, px.y + up * 80);
    const sl = this.fromPx(px.x, px.y - up * 40);
    const logical = this.chart.timeScale().coordinateToLogical(px.x);
    const bars = this.getBars();
    const right =
      logical === null
        ? null
        : logicalToTime(logical + 20, bars, this.getStep(), true);
    if (!tp || !sl || right === null) return;
    const drawing: Drawing = {
      id: newDrawingId(),
      type: tool,
      points: [
        entry,
        { time: right, price: tp.price },
        { time: right, price: sl.price },
      ],
      color: this.color,
      width: this.width,
    };
    this.cb.onCreate(drawing);
    this.cb.onToolDone();
  }

  // ---- Rendern ---------------------------------------------------------------------------------

  private draw(target: DrawTarget): void {
    const preview =
      this.tool && this.draft.length > 0 && this.hover
        ? this.previewDrawing()
        : null;
    if (this.drawings.length === 0 && !preview) return;
    target.useBitmapCoordinateSpace(
      ({
        context: ctx,
        horizontalPixelRatio: hr,
        verticalPixelRatio: vr,
        bitmapSize,
      }) => {
        ctx.save();
        ctx.font = `${Math.round(11 * vr)}px system-ui, sans-serif`;
        ctx.textBaseline = "middle";
        for (const d of this.drawings)
          this.drawOne(
            ctx,
            d,
            hr,
            vr,
            bitmapSize.width,
            bitmapSize.height,
            d.id === this.selectedId,
            false,
          );
        if (preview)
          this.drawOne(
            ctx,
            preview,
            hr,
            vr,
            bitmapSize.width,
            bitmapSize.height,
            false,
            true,
          );
        ctx.restore();
      },
    );
  }

  private previewDrawing(): Drawing | null {
    if (!this.tool || !this.hover) return null;
    const first = this.draft[0];
    if (!first) return null;
    return {
      id: "preview",
      type: this.tool,
      points: [first, this.hover],
      color: this.color,
      width: this.width,
    };
  }

  private drawOne(
    ctx: CanvasRenderingContext2D,
    d: Drawing,
    hr: number,
    vr: number,
    W: number,
    H: number,
    selected: boolean,
    isPreview: boolean,
  ): void {
    const pts = d.points.map((p) => this.toPx(p));
    if (pts.some((p) => p === null)) return;
    const [a, b] = pts as Px[];
    const X = (v: number) => v * hr;
    const Y = (v: number) => v * vr;
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color;
    ctx.lineWidth = Math.max(1, Math.round(d.width * vr));
    ctx.globalAlpha = isPreview ? 0.7 : 1;
    ctx.setLineDash(isPreview ? [5 * hr, 4 * hr] : []);

    const line = (x1: number, y1: number, x2: number, y2: number) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    switch (d.type) {
      case "trend":
        line(X(a.x), Y(a.y), X(b.x), Y(b.y));
        break;
      case "ray": {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len === 0) break;
        const far = (W / hr + H / vr) * 2;
        line(
          X(a.x),
          Y(a.y),
          X(a.x + (dx / len) * far),
          Y(a.y + (dy / len) * far),
        );
        break;
      }
      case "hline":
        line(0, Y(a.y), W, Y(a.y));
        ctx.textAlign = "right";
        ctx.fillText(
          this.series.coordinateToPrice(a.y)?.toFixed(this.priceDigits()) ?? "",
          W - 6 * hr,
          Y(a.y) - 8 * vr,
        );
        break;
      case "vline":
        line(X(a.x), 0, X(a.x), H);
        break;
      case "rect": {
        const left = Math.min(X(a.x), X(b.x));
        const top = Math.min(Y(a.y), Y(b.y));
        const w = Math.abs(X(b.x) - X(a.x));
        const h = Math.abs(Y(b.y) - Y(a.y));
        ctx.fillStyle = withAlpha(d.color, 0.14);
        ctx.fillRect(left, top, w, h);
        ctx.strokeRect(left + 0.5, top + 0.5, w, h);
        break;
      }
      case "fib": {
        const left = Math.min(X(a.x), X(b.x));
        const right = Math.max(X(a.x), X(b.x));
        const levels = fibPrices(d.points[0], d.points[1]);
        const ys = levels.map((l) => this.series.priceToCoordinate(l.price));
        ctx.textAlign = "left";
        levels.forEach((l, i) => {
          const y = ys[i];
          if (y === null) return;
          const next = ys[i + 1];
          if (next !== null && next !== undefined && i < levels.length - 1) {
            ctx.fillStyle = withAlpha(d.color, i % 2 === 0 ? 0.08 : 0.15);
            ctx.fillRect(
              left,
              Math.min(Y(y), Y(next)),
              right - left,
              Math.abs(Y(next) - Y(y)),
            );
          }
          ctx.strokeStyle = withAlpha(d.color, 0.85);
          ctx.lineWidth = Math.max(1, Math.round(vr));
          line(left, Y(y), right, Y(y));
          ctx.fillStyle = d.color;
          ctx.fillText(
            `${FIB_RATIOS[i]} (${l.price.toFixed(this.priceDigits())})`,
            left + 4 * hr,
            Y(y) - 7 * vr,
          );
        });
        ctx.strokeStyle = withAlpha(d.color, 0.6);
        ctx.setLineDash([4 * hr, 3 * hr]);
        line(X(a.x), Y(a.y), X(b.x), Y(b.y));
        break;
      }
      case "text":
        ctx.textAlign = "left";
        ctx.font = `${Math.round(13 * vr)}px system-ui, sans-serif`;
        ctx.fillText(d.text ?? "", X(a.x), Y(a.y));
        break;
      case "long":
      case "short":
        this.drawPosition(ctx, d, pts as Px[], hr, vr);
        break;
    }

    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    if (selected) {
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = d.color;
      ctx.lineWidth = Math.max(1, Math.round(vr * 1.5));
      const handles =
        d.type === "rect" || isPosition(d.type)
          ? handleSpots(d.type, pts as Px[])
          : d.type === "hline" || d.type === "vline"
            ? []
            : pts;
      for (const p of handles as Px[]) {
        const s = 4 * hr;
        ctx.beginPath();
        ctx.rect(X(p.x) - s, Y(p.y) - s, s * 2, s * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  private drawPosition(
    ctx: CanvasRenderingContext2D,
    d: Drawing,
    pts: Px[],
    hr: number,
    vr: number,
  ): void {
    const [a, tp, sl] = pts;
    const m = positionMetrics(
      d.points[0].price,
      d.points[1].price,
      d.points[2].price,
      this.account,
      this.contract,
    );
    const GREEN = "#26a69a";
    const RED = "#ef5350";
    const left = a.x * hr;
    const width = Math.max(1, (tp.x - a.x) * hr);
    const zone = (y1: number, y2: number, color: string) => {
      ctx.fillStyle = withAlpha(color, 0.2);
      ctx.fillRect(
        left,
        Math.min(y1, y2) * vr,
        width,
        Math.max(1, Math.abs(y2 - y1) * vr),
      );
      ctx.strokeStyle = withAlpha(color, 0.9);
      ctx.lineWidth = Math.max(1, Math.round(vr));
      ctx.strokeRect(
        left + 0.5,
        Math.min(y1, y2) * vr + 0.5,
        width,
        Math.max(1, Math.abs(y2 - y1) * vr),
      );
    };
    zone(a.y, tp.y, GREEN);
    zone(a.y, sl.y, RED);
    ctx.strokeStyle = "#9aa4b2";
    ctx.lineWidth = Math.max(1, Math.round(vr));
    ctx.beginPath();
    ctx.moveTo(left, a.y * vr);
    ctx.lineTo(left + width, a.y * vr);
    ctx.stroke();

    const cur = this.account.currency;
    const dig = (n: number, k: number) =>
      n.toLocaleString("de-AT", {
        minimumFractionDigits: k,
        maximumFractionDigits: k,
      });
    const money = (v: number | null) =>
      v === null ? "–" : formatMoney(v, cur);
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    const tx = left + 6 * hr;
    const line = (text: string, y: number, below: boolean) =>
      ctx.fillText(text, tx, y * vr + (below ? 9 : -9) * vr);
    const tpAbove = tp.y < a.y;
    line(`Ziel ${money(m.tpMoney)} · ${dig(m.tpPips, 1)} Pips`, tp.y, tpAbove);
    line(
      m.invalid
        ? "Stopp auf falscher Seite"
        : `Stopp ${money(m.slMoney)} · ${dig(m.slPips, 1)} Pips`,
      sl.y,
      !tpAbove,
    );
    const title = `${d.type === "long" ? "Long" : "Short"} ${m.lots === null ? "" : `${dig(m.lots, 2)} Lots · `}RR ${m.rr === null ? "–" : dig(m.rr, 2)}${m.approximate ? " (ca.)" : ""}`;
    ctx.fillText(title, tx, a.y * vr - 8 * vr);
  }

  private priceDigits(): number {
    const f = this.series.options().priceFormat;
    return f.type === "price" && typeof f.precision === "number"
      ? f.precision
      : 5;
  }
}
