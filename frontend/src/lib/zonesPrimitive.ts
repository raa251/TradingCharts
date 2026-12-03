import type {
  IChartApiBase,
  IPrimitivePaneRenderer,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import { levelColor, spanOnBars, withAlpha, zoneColor } from "./indicatorRender";
import type { LevelData, ZoneData } from "./types";

type DrawTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/**
 * Zeichnet Zonen (Rechtecke, z. B. FVG/Order Blocks) und Levels (horizontale Linien) hinter den Kerzen.
 * Ein einziges Primitive für alle Indikatoren; die Geometrie wird bei jedem Neuzeichnen aus
 * Zeit-/Preis-Koordinaten berechnet und folgt daher Zoom und Scrollen.
 */
export class ZonesPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private zones: ZoneData[] = [];
  private levels: LevelData[] = [];

  constructor(private readonly getBarTimes: () => readonly number[]) {}

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  setData(zones: ZoneData[], levels: LevelData[]): void {
    this.zones = zones;
    this.levels = levels;
    this.requestUpdate?.();
  }

  updateAllViews(): void {}

  private readonly view = {
    zOrder: () => "bottom" as const,
    renderer: (): IPrimitivePaneRenderer | null => ({ draw: (target) => this.draw(target) }),
  };

  paneViews() {
    return [this.view];
  }

  private x(time: number): number | null {
    return this.chart?.timeScale().timeToCoordinate(time as UTCTimestamp) ?? null;
  }

  private draw(target: DrawTarget): void {
    const chart = this.chart;
    const series = this.series;
    if (!chart || !series || (this.zones.length === 0 && this.levels.length === 0)) return;
    const barTimes = this.getBarTimes();

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const right = bitmapSize.width;
      ctx.save();
      ctx.font = `${Math.round(11 * vr)}px system-ui, sans-serif`;
      ctx.textBaseline = "top";

      for (const zone of this.zones) {
        const span = spanOnBars(zone.time_from, zone.time_to, barTimes);
        if (!span) continue;
        const x1 = this.x(span.from);
        const x2 = span.to === null ? null : this.x(span.to);
        const y1 = series.priceToCoordinate(zone.price_top);
        const y2 = series.priceToCoordinate(zone.price_bottom);
        if (x1 === null || y1 === null || y2 === null) continue;
        const left = Math.round(x1 * hr);
        const end = x2 === null ? right : Math.round(x2 * hr);
        if (end < 0 || left > right) continue;
        const top = Math.round(Math.min(y1, y2) * vr);
        const height = Math.max(1, Math.round(Math.abs(y2 - y1) * vr));
        const color = zoneColor(zone);
        ctx.fillStyle = withAlpha(color, 0.18);
        ctx.fillRect(left, top, Math.max(1, end - left), height);
        ctx.strokeStyle = withAlpha(color, 0.55);
        ctx.lineWidth = Math.max(1, Math.round(vr));
        ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, end - left), height);
        if (zone.label) {
          ctx.fillStyle = withAlpha(color, 0.9);
          ctx.fillText(zone.label, Math.max(left, 0) + 4 * hr, top + 3 * vr);
        }
      }

      for (const level of this.levels) {
        const span = spanOnBars(level.time_from, level.time_to, barTimes);
        if (!span) continue;
        const x1 = this.x(span.from);
        const x2 = span.to === null ? null : this.x(span.to);
        const y = series.priceToCoordinate(level.price);
        if (x1 === null || y === null) continue;
        const left = Math.round(x1 * hr);
        const end = x2 === null ? right : Math.round(x2 * hr);
        const py = Math.round(y * vr) + 0.5;
        const color = levelColor(level);
        ctx.strokeStyle = withAlpha(color, 0.9);
        ctx.lineWidth = Math.max(1, Math.round(vr));
        ctx.setLineDash([4 * hr, 3 * hr]);
        ctx.beginPath();
        ctx.moveTo(left, py);
        ctx.lineTo(end, py);
        ctx.stroke();
        ctx.setLineDash([]);
        if (level.label) {
          ctx.fillStyle = withAlpha(color, 0.95);
          ctx.fillText(level.label, Math.max(left, 0) + 4 * hr, py - 13 * vr);
        }
      }
      ctx.restore();
    });
  }
}
