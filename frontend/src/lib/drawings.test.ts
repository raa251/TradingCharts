import { describe, expect, it } from "vitest";
import {
  distToRay,
  distToRect,
  distToSegment,
  fibPrices,
  logicalToTime,
  sanitizeDrawings,
  sanitizeDrawingsMap,
  timeToLogical,
} from "./drawings";

const bars = [1000, 1060, 1120, 1180];

describe("Zeit <-> Index", () => {
  it("rechnet Kerzenzeiten exakt um", () => {
    expect(timeToLogical(1120, bars, 60)).toBe(2);
    expect(logicalToTime(2, bars, 60)).toBe(1120);
  });
  it("interpoliert zwischen Kerzen", () => {
    expect(timeToLogical(1090, bars, 60)).toBe(1.5);
    expect(logicalToTime(1.5, bars, 60, false)).toBe(1090);
  });
  it("extrapoliert in Zukunft und Vergangenheit", () => {
    expect(timeToLogical(1300, bars, 60)).toBe(5);
    expect(logicalToTime(5, bars, 60)).toBe(1300);
    expect(timeToLogical(940, bars, 60)).toBe(-1);
    expect(logicalToTime(-1, bars, 60)).toBe(940);
  });
  it("liefert null ohne Kerzen", () => {
    expect(timeToLogical(1, [], 60)).toBeNull();
    expect(logicalToTime(1, [], 60)).toBeNull();
  });
});

describe("Fibonacci", () => {
  it("0 am zweiten, 1 am ersten Punkt", () => {
    const levels = fibPrices({ time: 0, price: 100 }, { time: 1, price: 200 });
    expect(levels[0]).toEqual({ ratio: 0, price: 200 });
    expect(levels[levels.length - 1]).toEqual({ ratio: 1, price: 100 });
    expect(levels.find((l) => l.ratio === 0.5)?.price).toBe(150);
  });
});

describe("Treffertest", () => {
  it("Strecke, Strahl, Box", () => {
    expect(distToSegment(5, 5, 0, 0, 10, 0)).toBe(5);
    expect(distToSegment(20, 0, 0, 0, 10, 0)).toBe(10); // hinter dem Ende
    expect(distToRay(20, 0, 0, 0, 10, 0)).toBe(0); // Strahl läuft weiter
    expect(distToRay(-5, 0, 0, 0, 10, 0)).toBe(5); // vor dem Start nicht
    expect(distToRect(5, 5, 0, 0, 10, 10)).toBe(0);
    expect(distToRect(13, 5, 0, 0, 10, 10)).toBe(3);
  });
});

describe("Bereinigung", () => {
  const ok = { id: "a", type: "trend", points: [{ time: 1, price: 2 }, { time: 3, price: 4 }], color: "#112233", width: 2 };
  it("übernimmt gültige und verwirft kaputte Zeichnungen", () => {
    const list = sanitizeDrawings([
      ok,
      { ...ok, id: "b", points: [{ time: 1, price: 2 }] }, // falsche Punktzahl
      { ...ok, id: "c", type: "unbekannt" },
      { ...ok, id: "d", points: [{ time: NaN, price: 1 }, { time: 1, price: 1 }] },
      ok, // doppelte ID
      null,
    ]);
    expect(list.map((d) => d.id)).toEqual(["a"]);
  });
  it("korrigiert Farbe und Breite", () => {
    const [d] = sanitizeDrawings([{ ...ok, color: "red", width: 99 }]);
    expect(d.color).toBe("#2962ff");
    expect(d.width).toBe(2);
  });
  it("Positionen brauchen genau drei Punkte", () => {
    const pts = [{ time: 1, price: 1.1 }, { time: 5, price: 1.104 }, { time: 5, price: 1.098 }];
    const list = sanitizeDrawings([
      { id: "p", type: "long", points: pts },
      { id: "q", type: "short", points: pts.slice(0, 2) },
    ]);
    expect(list.map((d) => d.id)).toEqual(["p"]);
  });
  it("Text bleibt begrenzt", () => {
    const [d] = sanitizeDrawings([{ id: "t", type: "text", points: [{ time: 1, price: 1 }], text: "x".repeat(500) }]);
    expect(d.text?.length).toBe(200);
  });
  it("Map: ungültige Symbolnamen und leere Listen entfallen", () => {
    const map = sanitizeDrawingsMap({ EURUSD: [ok], "böse/name": [ok], XAUUSD: [], x: "kaputt" });
    expect(Object.keys(map)).toEqual(["EURUSD"]);
    expect(sanitizeDrawingsMap([1, 2])).toEqual({});
  });
});
