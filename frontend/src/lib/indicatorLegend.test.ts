import { describe, expect, it } from "vitest";
import { legendColor, legendLabel, shortParams } from "./indicatorLegend";
import type { IndicatorMeta, IndicatorResult } from "./types";

const param = (name: string, type: "int" | "bool" | "timeframe", def: unknown) => ({ name, type, default: def, min: null, max: null, label: name });

const meta = (params: IndicatorMeta["params"]): IndicatorMeta =>
  ({ id: "x", name: "Test", description: "", overlay: true, params, source: "plugin" }) as IndicatorMeta;

describe("legendLabel", () => {
  it("zeigt Name und Parameter", () => {
    const m = meta([param("period", "int", 20)]);
    expect(legendLabel(m, { period: 50 })).toBe("Test (50)");
    expect(legendLabel(m, {})).toBe("Test (20)");
  });

  it("ohne Parameter nur der Name", () => {
    expect(legendLabel(meta([]), {})).toBe("Test");
  });

  it("kürzt lange Parameterlisten und formatiert Ja/Nein", () => {
    const m = meta([param("htf", "timeframe", "M15"), param("n", "int", 10), param("on", "bool", true), param("z", "int", 1)]);
    expect(shortParams(m, {})).toBe("M15, 10, an, …");
    expect(shortParams(m, { on: false }, 4)).toBe("M15, 10, aus, 1");
  });
});

describe("legendColor", () => {
  it("nimmt die Farbe der ersten Linie, sonst die Standardfarbe", () => {
    const withSeries = { series: [{ id: "a", name: "a", points: [], color: "#123456", style: "line" }] } as unknown as IndicatorResult;
    expect(legendColor(withSeries)).toBe("#123456");
    expect(legendColor(null)).toBe("#2962ff");
    expect(legendColor({ series: [] } as unknown as IndicatorResult)).toBe("#2962ff");
  });
});
