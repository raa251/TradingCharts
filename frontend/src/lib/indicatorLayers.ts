import {
  HistogramSeries,
  LineSeries,
  LineType,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { linePoints, markerSpecs, seriesColor } from "./indicatorRender";
import type { IndicatorMeta, IndicatorResult, LevelData, ZoneData } from "./types";
import { ZonesPrimitive } from "./zonesPrimitive";

interface Layer {
  meta: IndicatorMeta;
  result: IndicatorResult;
  series: ISeriesApi<SeriesType, Time>[];
  /** Eigene Marker-Plugins nur für Panel-Indikatoren; Overlay-Marker laufen gesammelt über die Kerzenserie. */
  ownMarkers: ISeriesMarkersPluginApi<Time> | null;
}

const toMarker = (m: ReturnType<typeof markerSpecs>[number]): SeriesMarker<Time> => ({
  time: m.time as UTCTimestamp,
  position: m.position,
  shape: m.shape,
  color: m.color,
  text: m.text,
});

/**
 * Verwaltet alle Indikator-Darstellungen eines Charts:
 * - Linien: Overlay-Indikatoren im Preis-Chart, andere in je einem eigenen Panel
 * - Marker (Buy/Sell/Info): gesammelt auf der Kerzenserie
 * - Zonen/Levels: ein gemeinsames Primitive auf der Kerzenserie
 */
export class IndicatorLayers {
  private layers = new Map<string, Layer>();
  private readonly primitive: ZonesPrimitive;
  private readonly mainMarkers: ISeriesMarkersPluginApi<Time>;

  constructor(
    private readonly chart: IChartApi,
    private readonly main: ISeriesApi<"Candlestick", Time>,
    getBarTimes: () => readonly number[],
  ) {
    this.primitive = new ZonesPrimitive(getBarTimes);
    this.main.attachPrimitive(this.primitive);
    this.mainMarkers = createSeriesMarkers(this.main, []);
  }

  /** Setzt das Ergebnis eines Indikators (legt die Darstellung an oder aktualisiert sie). */
  set(uid: string, meta: IndicatorMeta, result: IndicatorResult): void {
    const existing = this.layers.get(uid);
    const sameShape =
      existing &&
      existing.meta.overlay === meta.overlay &&
      existing.series.length === result.series.length &&
      existing.result.series.every((s, i) => s.id === result.series[i].id && s.style === result.series[i].style);
    if (existing && !sameShape) this.remove(uid);

    let layer = this.layers.get(uid);
    if (!layer) {
      const created: ISeriesApi<SeriesType, Time>[] = [];
      // Panel-Indikatoren: neues Panel am Ende; alle Serien eines Indikators teilen es.
      const paneIndex = meta.overlay ? 0 : this.chart.panes().length;
      result.series.forEach((s, i) => {
        const color = seriesColor(s, i);
        const series =
          s.style === "histogram"
            ? this.chart.addSeries(HistogramSeries, { color, priceLineVisible: false, lastValueVisible: false }, paneIndex)
            : this.chart.addSeries(
                LineSeries,
                {
                  color,
                  lineWidth: 2,
                  lineType: s.style === "step" ? LineType.WithSteps : LineType.Simple,
                  priceLineVisible: false,
                  lastValueVisible: !meta.overlay,
                  crosshairMarkerVisible: false,
                },
                paneIndex,
              );
        created.push(series as ISeriesApi<SeriesType, Time>);
      });
      layer = { meta, result, series: created, ownMarkers: null };
      this.layers.set(uid, layer);
      if (!meta.overlay && created.length > 0) this.chart.panes().at(-1)?.setStretchFactor(0.3);
    }

    layer.meta = meta;
    layer.result = result;
    result.series.forEach((s, i) => {
      layer.series[i].setData(linePoints(s).map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    });

    if (!meta.overlay) {
      const host = layer.series[0];
      if (host) {
        const markers = markerSpecs(result.markers).map(toMarker);
        if (!layer.ownMarkers) layer.ownMarkers = createSeriesMarkers(host, markers);
        else layer.ownMarkers.setMarkers(markers);
      }
    }
    this.refreshShared();
  }

  remove(uid: string): void {
    const layer = this.layers.get(uid);
    if (!layer) return;
    layer.ownMarkers?.detach();
    for (const s of layer.series) {
      try {
        this.chart.removeSeries(s);
      } catch {
        /* Chart wurde bereits entfernt */
      }
    }
    this.layers.delete(uid);
    this.refreshShared();
  }

  /** Entfernt alle Indikatoren, die nicht in `keep` stehen. */
  retain(keep: ReadonlySet<string>): void {
    for (const uid of [...this.layers.keys()]) if (!keep.has(uid)) this.remove(uid);
  }

  clear(): void {
    for (const uid of [...this.layers.keys()]) this.remove(uid);
  }

  dispose(): void {
    this.clear();
    try {
      this.mainMarkers.detach();
      this.main.detachPrimitive(this.primitive);
    } catch {
      /* Chart wurde bereits entfernt */
    }
  }

  /** Marker, Zonen und Levels aller Overlay-Indikatoren zusammenführen. */
  private refreshShared(): void {
    const markers: SeriesMarker<Time>[] = [];
    const zones: ZoneData[] = [];
    const levels: LevelData[] = [];
    for (const layer of this.layers.values()) {
      if (layer.meta.overlay) markers.push(...markerSpecs(layer.result.markers).map(toMarker));
      zones.push(...layer.result.zones);
      levels.push(...layer.result.levels);
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    this.mainMarkers.setMarkers(markers);
    this.primitive.setData(zones, levels);
  }
}
