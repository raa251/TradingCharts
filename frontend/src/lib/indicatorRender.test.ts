import { describe, expect, it } from "vitest";
import { linePoints, markerSpecs, snapToBar, snapToBarBefore, spanOnBars, withAlpha, zoneColor } from "./indicatorRender";
import type { LineSeriesData, MarkerData, ZoneData } from "./types";

const series = (points: [number, number][]): LineSeriesData => ({
  id: "s",
  name: "S",
  color: null,
  style: "line",
  points: points.map(([time, value]) => ({ time, value })),
});

describe("linePoints", () => {
  it("entfernt NaN/Infinity und doppelte oder rückwärtige Zeitstempel", () => {
    const out = linePoints(series([[1, 1], [2, NaN], [3, Infinity], [4, 4], [4, 5], [3, 9], [5, 6]]));
    expect(out).toEqual([{ time: 1, value: 1 }, { time: 4, value: 5 }, { time: 5, value: 6 }]);
  });
});

describe("markerSpecs", () => {
  it("ordnet Buy/Sell/Info zu und sortiert aufsteigend", () => {
    const markers: MarkerData[] = [
      { time: 30, kind: "sell", text: "S", price: null },
      { time: 10, kind: "buy", text: "B", price: 1 },
      { time: 20, kind: "info", text: "", price: null },
    ];
    const out = markerSpecs(markers);
    expect(out.map((m) => m.time)).toEqual([10, 20, 30]);
    expect(out[0]).toMatchObject({ position: "belowBar", shape: "arrowUp", text: "B" });
    expect(out[2]).toMatchObject({ position: "aboveBar", shape: "arrowDown" });
    expect(out[1]).toMatchObject({ position: "inBar", shape: "circle" });
  });
});

describe("Balken-Zuordnung (HTF-Zeiten zwischen Balken)", () => {
  const bars = [100, 160, 220, 280];

  it("snapToBar: erster Balken >= Zeit", () => {
    expect(snapToBar(100, bars)).toBe(100);
    expect(snapToBar(101, bars)).toBe(160);
    expect(snapToBar(50, bars)).toBe(100);
    expect(snapToBar(281, bars)).toBeNull();
  });

  it("snapToBarBefore: letzter Balken <= Zeit", () => {
    expect(snapToBarBefore(160, bars)).toBe(160);
    expect(snapToBarBefore(219, bars)).toBe(160);
    expect(snapToBarBefore(99, bars)).toBeNull();
    expect(snapToBarBefore(9999, bars)).toBe(280);
  });

  it("spanOnBars", () => {
    expect(spanOnBars(110, null, bars)).toEqual({ from: 160, to: null });
    expect(spanOnBars(110, 230, bars)).toEqual({ from: 160, to: 220 });
    expect(spanOnBars(10, 20, bars)).toBeNull(); // komplett vor den Daten
    expect(spanOnBars(300, null, bars)).toBeNull(); // nach den Daten
    expect(spanOnBars(110, 150, bars)).toBeNull(); // liegt zwischen zwei Balken: nichts zu zeichnen
    expect(spanOnBars(100, 200, [])).toBeNull();
  });
});

describe("Farben", () => {
  const zone = (kind: string, color: string | null = null): ZoneData => ({
    kind,
    time_from: 0,
    time_to: null,
    price_top: 2,
    price_bottom: 1,
    label: "",
    color,
  });

  it("wählt Zonenfarbe nach Art oder explizit", () => {
    expect(zoneColor(zone("fvg_bull"))).toBe("#26a69a");
    expect(zoneColor(zone("fvg_bear"))).toBe("#ef5350");
    expect(zoneColor(zone("fvg_bear", "#123456"))).toBe("#123456");
    expect(zoneColor(zone("order_block"))).toBe("#2962ff");
  });

  it("withAlpha", () => {
    expect(withAlpha("#26a69a", 0.2)).toBe("rgba(38, 166, 154, 0.2)");
    expect(withAlpha("red", 0.2)).toBe("red");
  });
});
