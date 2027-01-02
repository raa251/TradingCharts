import type {
  IChartApi,
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import { tpFromRr } from "./rr";
import { withAlpha } from "./indicatorRender";
import { timeToLogical } from "./drawings";
import type { ReplayPosition, ReplayTrade } from "./types";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface TradeLinesCallbacks {
  /** Linie wurde verschoben: neuer Preis für Stopp bzw. Ziel */
  onModify: (positionId: string, field: "sl" | "tp", price: number) => void;
}

interface Drag {
  id: string;
  field: "sl" | "tp";
}

const HIT_PX = 6;
const GREEN = "#26a69a";
const RED = "#ef5350";
const GRAY = "#9aa4b2";

/**
 * Offene Backtest-Positionen im Chart: Einstieg, Stopp (SL) und Ziel (TP) als horizontale Linien mit
 * Gewinn-/Verlustanzeige. SL und TP lassen sich per Ziehen verschieben; der Backend-Aufruf passiert beim Loslassen.
 * Registriert sich vor der Zeichen-Ebene und beansprucht Ereignisse auf den Linien exklusiv.
 */
export class TradeLinesLayer implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private bgEnabled = false;
  private bgColor = "#2962ff";
  private positions: ReplayPosition[] = [];
  private currency = "";
  private valuePerUnitLot = 100_000;
  private digits = 5;
  private pipSize = 0.0001;
  private rr: number | null = null;
  private trades: ReplayTrade[] = [];
  private drag: Drag | null = null;
  private dragPrice: number | null = null;

  constructor(
    private readonly chart: IChartApi,
    private readonly series: ISeriesApi<"Candlestick", Time>,
    private readonly container: HTMLElement,
    private cb: TradeLinesCallbacks,
    private readonly getBars: () => readonly number[] = () => [],
    private readonly getStep: () => number = () => 60,
  ) {
    series.attachPrimitive(this);
    container.addEventListener("pointerdown", this.onPointerDown, true);
    container.addEventListener("touchstart", this.onTouchStart, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
  }

  dispose(): void {
    this.container.removeEventListener("pointerdown", this.onPointerDown, true);
    this.container.removeEventListener("touchstart", this.onTouchStart, true);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    try {
      this.series.detachPrimitive(this);
    } catch {
      /* Chart bereits entfernt */
    }
  }

  setCallbacks(cb: TradeLinesCallbacks): void {
    this.cb = cb;
  }

  setPositions(
    list: ReplayPosition[],
    meta: {
      currency: string;
      valuePerUnitLot: number;
      digits: number;
      pipSize: number;
      rr?: number | null;
    },
  ): void {
    this.positions = list;
    this.currency = meta.currency;
    this.valuePerUnitLot = meta.valuePerUnitLot;
    this.digits = meta.digits;
    this.pipSize = meta.pipSize;
    this.rr = meta.rr ?? null;
    if (this.drag && !list.some((p) => p.id === this.drag?.id)) {
      this.drag = null; // Position wurde inzwischen geschlossen
      this.dragPrice = null;
    }
    this.requestUpdate?.();
  }

  /** Abgeschlossene Trades für die Einstiegs-/Ausstiegsmarkierungen (wie im MT5-Chart). */
  setTrades(list: ReplayTrade[]): void {
    this.trades = list.slice(-500);
    this.requestUpdate?.();
  }

  /** Hintergrund-Markierung, solange ein Trade aktiv ist (Einstieg bis Ausstieg bzw. bis zum rechten Rand). */
  setBackground(enabled: boolean, color: string): void {
    this.bgEnabled = enabled;
    this.bgColor = color;
    this.requestUpdate?.();
  }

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
      draw: (t) => this.draw(t),
    }),
  };
  private readonly bgView = {
    zOrder: () => "bottom" as const,
    renderer: (): IPrimitivePaneRenderer | null => ({
      draw: (t) => this.drawBackground(t),
    }),
  };
  paneViews() {
    return [this.bgView, this.view];
  }

  // ---- Ereignisse -----------------------------------------------------------------------------

  private paneBounds(): { width: number; height: number } {
    try {
      return this.chart.paneSize(0);
    } catch {
      return {
        width: this.container.clientWidth,
        height: this.container.clientHeight,
      };
    }
  }

  private localY(clientX: number, clientY: number): number | null {
    const r = this.container.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    const size = this.paneBounds();
    return x < 0 || y < 0 || x > size.width || y > size.height ? null : y;
  }

  private hit(y: number): Drag | null {
    for (const p of this.positions) {
      for (const field of ["sl", "tp"] as const) {
        const level = p[field];
        if (level === null) continue;
        // Fixes RR: das Ziel hängt am Stopp und ist nicht einzeln ziehbar
        if (field === "tp" && tpFromRr(p.side, p.entry_price, p.sl, this.rr, this.digits) !== null)
          continue;
        const ly = this.series.priceToCoordinate(level);
        if (ly !== null && Math.abs(ly - y) <= HIT_PX)
          return { id: p.id, field };
      }
    }
    return null;
  }

  /** Gesperrt, solange im Chart eine Kerze ausgewählt wird (Klicks gehören dann dem Chart). */
  locked = false;

  private readonly onTouchStart = (e: TouchEvent): void => {
    if (this.locked) return;
    const t = e.touches[0];
    const y = t && this.localY(t.clientX, t.clientY);
    if (y !== null && y !== undefined && this.hit(y))
      e.stopImmediatePropagation();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.locked) return;
    if (e.button !== 0 || this.positions.length === 0) return;
    const y = this.localY(e.clientX, e.clientY);
    if (y === null) return;
    const hit = this.hit(y);
    if (!hit) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.drag = hit;
    this.dragPrice = this.series.coordinateToPrice(y);
    this.container.style.cursor = "ns-resize";
    this.requestUpdate?.();
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.drag) return;
    const r = this.container.getBoundingClientRect();
    const price = this.series.coordinateToPrice(e.clientY - r.top);
    if (price !== null) {
      this.dragPrice = price;
      this.requestUpdate?.();
    }
  };

  private readonly onPointerUp = (): void => {
    const drag = this.drag;
    if (!drag) return;
    const price = this.dragPrice;
    this.drag = null;
    this.dragPrice = null;
    this.container.style.cursor = "";
    if (price !== null)
      this.cb.onModify(drag.id, drag.field, Number(price.toFixed(this.digits)));
    this.requestUpdate?.();
  };

  // ---- Rendern --------------------------------------------------------------------------------

  private xOf(time: number): number | null {
    // Zeit-1 s: ein Einstieg exakt zum Kerzenbeginn gehört noch zur vorherigen (abgeschlossenen) Kerze
    const logical = timeToLogical(time - 1, this.getBars(), this.getStep());
    if (logical === null) return null;
    return this.chart
      .timeScale()
      .logicalToCoordinate(Math.floor(logical) as never); // bewusst auf die Kerze gerundet
  }

  private drawTrades(
    ctx: CanvasRenderingContext2D,
    hr: number,
    vr: number,
  ): void {
    const marks: {
      entryTime: number;
      entry: number;
      exitTime: number | null;
      exit: number | null;
      side: "long" | "short";
      pnl: number | null;
    }[] = [
      ...this.trades.map((t) => ({
        entryTime: t.entry_time,
        entry: t.entry_price,
        exitTime: t.exit_time,
        exit: t.exit_price,
        side: t.side,
        pnl: t.pnl,
      })),
      ...this.positions.map((p) => ({
        entryTime: p.entry_time,
        entry: p.entry_price,
        exitTime: null,
        exit: null,
        side: p.side,
        pnl: null,
      })),
    ];
    const size = 6 * hr;
    for (const m of marks) {
      const x1 = this.xOf(m.entryTime);
      const y1 = this.series.priceToCoordinate(m.entry);
      if (x1 === null || y1 === null) continue;
      const x2 = m.exitTime !== null ? this.xOf(m.exitTime) : null;
      const y2 = m.exit !== null ? this.series.priceToCoordinate(m.exit) : null;
      if (x2 !== null && y2 !== null) {
        ctx.strokeStyle = "#5c9dff";
        ctx.lineWidth = Math.max(1, Math.round(vr));
        ctx.setLineDash([3 * hr, 3 * hr]);
        ctx.beginPath();
        ctx.moveTo(x1 * hr, y1 * vr);
        ctx.lineTo(x2 * hr, y2 * vr);
        ctx.stroke();
        ctx.setLineDash([]);
        // Ausstieg: Kreuz, grün bei Gewinn, rot bei Verlust
        ctx.strokeStyle = (m.pnl ?? 0) >= 0 ? GREEN : RED;
        ctx.lineWidth = Math.max(2, Math.round(2 * vr));
        ctx.beginPath();
        ctx.moveTo(x2 * hr - size / 1.4, y2 * vr - size / 1.4);
        ctx.lineTo(x2 * hr + size / 1.4, y2 * vr + size / 1.4);
        ctx.moveTo(x2 * hr + size / 1.4, y2 * vr - size / 1.4);
        ctx.lineTo(x2 * hr - size / 1.4, y2 * vr + size / 1.4);
        ctx.stroke();
      }
      // Einstieg: Pfeil (Long blau nach oben unter dem Preis, Short rot nach unten über dem Preis) wie in MT5
      const up = m.side === "long";
      const cx = x1 * hr;
      const tip = y1 * vr;
      ctx.fillStyle = up ? "#2f7cff" : RED;
      ctx.beginPath();
      if (up) {
        ctx.moveTo(cx, tip);
        ctx.lineTo(cx - size, tip + size * 1.6);
        ctx.lineTo(cx + size, tip + size * 1.6);
      } else {
        ctx.moveTo(cx, tip);
        ctx.lineTo(cx - size, tip - size * 1.6);
        ctx.lineTo(cx + size, tip - size * 1.6);
      }
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawBackground(target: DrawTarget): void {
    if (
      !this.bgEnabled ||
      (this.positions.length === 0 && this.trades.length === 0)
    )
      return;
    target.useBitmapCoordinateSpace(
      ({ context: ctx, horizontalPixelRatio: hr, bitmapSize }) => {
        ctx.save();
        ctx.fillStyle = this.bgColor;
        ctx.globalAlpha = 0.14;
        const spans = [
          ...this.trades.map(
            (t) => [t.entry_time, t.exit_time as number | null] as const,
          ),
          ...this.positions.map((p) => [p.entry_time, null] as const),
        ];
        for (const [from, to] of spans) {
          const x1 = this.xOf(from);
          if (x1 === null) continue;
          const x2 = to === null ? bitmapSize.width / hr : this.xOf(to);
          if (x2 === null) continue;
          const left = Math.max(0, Math.round(Math.min(x1, x2) * hr));
          const right = Math.min(
            bitmapSize.width,
            Math.round(Math.max(x1, x2) * hr),
          );
          if (right > left)
            ctx.fillRect(left, 0, right - left, bitmapSize.height);
        }
        ctx.restore();
      },
    );
  }

  private draw(target: DrawTarget): void {
    if (this.positions.length === 0 && this.trades.length === 0) return;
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
        const W = bitmapSize.width;
        this.drawTrades(ctx, hr, vr);
        const money = (v: number) =>
          `${v < 0 ? "−" : v > 0 ? "+" : ""}${Math.abs(v).toLocaleString("de-AT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${this.currency}`.trim();

        for (const p of this.positions) {
          const dir = p.side === "long" ? 1 : -1;
          const line = (
            price: number,
            color: string,
            label: string,
            dashed: boolean,
          ) => {
            const y = this.series.priceToCoordinate(price);
            if (y === null) return;
            const py = Math.round(y * vr) + 0.5;
            ctx.strokeStyle = color;
            ctx.lineWidth = Math.max(1, Math.round(vr));
            ctx.setLineDash(dashed ? [6 * hr, 4 * hr] : []);
            ctx.beginPath();
            ctx.moveTo(0, py);
            ctx.lineTo(W, py);
            ctx.stroke();
            ctx.setLineDash([]);
            const padX = 6 * hr;
            const w = ctx.measureText(label).width + padX * 2;
            const h = 17 * vr;
            const x = W - w - 70 * hr; // links vom Preisachsen-Bereich
            ctx.fillStyle = color;
            ctx.fillRect(x, py - h / 2, w, h);
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "left";
            ctx.fillText(label, x + padX, py);
          };

          line(
            p.entry_price,
            GRAY,
            `${p.side === "long" ? "LONG" : "SHORT"} ${p.lots} · ${money(p.pnl)} · ${p.pips.toFixed(1)} Pips`,
            false,
          );
          // beim Ziehen des Stopps wandert das Ziel (fixes RR) live mit
          const dragged = this.drag?.id === p.id && this.dragPrice !== null ? this.drag.field : null;
          const sl = dragged === "sl" ? this.dragPrice : p.sl;
          const followTp = dragged === "sl" ? tpFromRr(p.side, p.entry_price, sl, this.rr, this.digits) : null;
          const tp = dragged === "tp" ? this.dragPrice : (followTp ?? p.tp);
          for (const field of ["sl", "tp"] as const) {
            const price = field === "sl" ? sl : tp;
            if (price === null) continue;
            const diff = (price - p.entry_price) * dir;
            const pnl = diff * this.valuePerUnitLot * p.lots;
            const pips = Math.abs(price - p.entry_price) / this.pipSize;
            const rr =
              field === "tp" && sl !== null
                ? Math.abs(price - p.entry_price) /
                  Math.abs(p.entry_price - sl)
                : null;
            const base = field === "sl" ? "SL" : "TP";
            line(
              price,
              field === "sl" ? RED : GREEN,
              `${base} ${money(pnl)} · ${pips.toFixed(1)} Pips${rr !== null && Number.isFinite(rr) ? ` · RR ${rr.toFixed(2)}` : ""}`,
              true,
            );
          }
          // transparente Fläche zwischen Einstieg und TP/SL
          const ey = this.series.priceToCoordinate(p.entry_price);
          if (ey !== null) {
            for (const [level, color] of [
              [tp, GREEN],
              [sl, RED],
            ] as const) {
              if (level === null) continue;
              const ly = this.series.priceToCoordinate(level);
              if (ly === null) continue;
              ctx.fillStyle = withAlpha(color, 0.06);
              ctx.fillRect(0, Math.min(ey, ly) * vr, W, Math.abs(ly - ey) * vr);
            }
          }
        }
        ctx.restore();
      },
    );
  }
}
