import { describe, expect, it } from "vitest";
import { applyCandleUpdate, prependOlder } from "./candles";
import type { Candle } from "./types";

const c = (time: number, close = 1, closed = true): Candle => ({
  time,
  open: 1,
  high: 2,
  low: 0.5,
  close,
  volume: 1,
  closed,
});

describe("applyCandleUpdate", () => {
  it("hängt an, wenn die Liste leer ist", () => {
    const list: Candle[] = [];
    expect(applyCandleUpdate(list, c(100))).toBe("append");
    expect(list).toHaveLength(1);
  });

  it("ersetzt die laufende Kerze bei gleicher Zeit (kein neuer Balken pro Tick)", () => {
    const list = [c(60), c(120, 1, false)];
    expect(applyCandleUpdate(list, c(120, 1.5, false))).toBe("replace-last");
    expect(list).toHaveLength(2);
    expect(list[1].close).toBe(1.5);
  });

  it("hängt eine neuere Kerze an", () => {
    const list = [c(60), c(120, 1, false)];
    expect(applyCandleUpdate(list, c(180, 1, false))).toBe("append");
    expect(list.map((x) => x.time)).toEqual([60, 120, 180]);
  });

  it("aktualisiert den finalen Stand der vorherigen Kerze und verlangt setData", () => {
    const list = [c(60), c(120, 1, false), c(180, 1, false)];
    expect(applyCandleUpdate(list, c(120, 1.9, true))).toBe("replace-all");
    expect(list[1]).toMatchObject({ close: 1.9, closed: true });
  });

  it("ignoriert unbekannte alte Kerzen", () => {
    const list = [c(60), c(120)];
    expect(applyCandleUpdate(list, c(30))).toBe("ignore");
    expect(applyCandleUpdate(list, c(90))).toBe("ignore");
    expect(list).toHaveLength(2);
  });
});

describe("prependOlder", () => {
  it("fügt nur wirklich ältere Kerzen sortiert und dedupliziert vorne an", () => {
    const list = [c(300), c(360)];
    const added = prependOlder(list, [c(240), c(180), c(300), c(360)]);
    expect(added).toBe(2);
    expect(list.map((x) => x.time)).toEqual([180, 240, 300, 360]);
  });

  it("tut nichts bei leerer Antwort", () => {
    const list = [c(300)];
    expect(prependOlder(list, [])).toBe(0);
    expect(list).toHaveLength(1);
  });
});
