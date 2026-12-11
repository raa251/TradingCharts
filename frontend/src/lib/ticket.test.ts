import { describe, expect, it } from "vitest";
import { buildOrder, DEFAULT_TICKET } from "./ticket";

const contract = {
  digits: 5,
  point: 0.00001,
  tick_size: 0.00001,
  tick_value: 1,
  volume_min: 0.01,
  volume_step: 0.01,
  volume_max: 100,
};

describe("buildOrder", () => {
  it("Long: Stopp unter, Ziel über dem Preis", () => {
    const o = buildOrder(
      "long",
      { ...DEFAULT_TICKET, lots: 0.2, slPips: 20, tpPips: 40 },
      1.1,
      0.0001,
      5,
      contract,
      10_000,
      1,
    );
    expect(o).toEqual({ side: "long", lots: 0.2, sl: 1.098, tp: 1.104 });
  });
  it("Short: gespiegelt", () => {
    const o = buildOrder(
      "short",
      { ...DEFAULT_TICKET, slPips: 20, tpPips: 40 },
      1.1,
      0.0001,
      5,
      contract,
      10_000,
      1,
    );
    expect(o).toMatchObject({ sl: 1.102, tp: 1.096 });
  });
  it("Lotsize aus Risiko: 1% von 10000 bei 20 Pips = 0.5", () => {
    const o = buildOrder(
      "long",
      { ...DEFAULT_TICKET, slPips: 20, autoLots: true },
      1.1,
      0.0001,
      5,
      contract,
      10_000,
      1,
    );
    expect(o).toMatchObject({ lots: 0.5, tp: null });
  });
  it("Fehler ohne Stopp bei Auto-Lots oder mit ungültiger Lotsize", () => {
    expect(
      "error" in
        buildOrder(
          "long",
          { ...DEFAULT_TICKET, autoLots: true },
          1.1,
          0.0001,
          5,
          contract,
          10_000,
          1,
        ),
    ).toBe(true);
    expect(
      "error" in
        buildOrder(
          "long",
          { ...DEFAULT_TICKET, lots: 0 },
          1.1,
          0.0001,
          5,
          contract,
          10_000,
          1,
        ),
    ).toBe(true);
  });
});

describe("Chart-Modus", () => {
  it("nutzt Start-Abstände 10/20 Pips, wenn nichts eingegeben ist", () => {
    const o = buildOrder(
      "long",
      { ...DEFAULT_TICKET, slTpMode: "chart" },
      1.1,
      0.0001,
      5,
      { tickValue: 1, tickSize: 0.00001, currency: "USD" } as never,
      1000,
      1,
    );
    expect(o).toMatchObject({ sl: 1.099, tp: 1.102 });
  });
});
