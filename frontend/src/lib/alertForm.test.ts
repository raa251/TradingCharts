import { describe, expect, it } from "vitest";
import { TIMEFRAMES } from "./types";
import { buildAlertInput, emptyDraft, parsePrice, toggleTimeframe } from "./alertForm";

describe("toggleTimeframe", () => {
  it("fügt hinzu und hält die Reihenfolge", () => {
    expect(toggleTimeframe(["H1"], "M5", TIMEFRAMES)).toEqual(["M5", "H1"]);
  });
  it("entfernt, aber nie den letzten", () => {
    expect(toggleTimeframe(["M5", "H1"], "M5", TIMEFRAMES)).toEqual(["H1"]);
    expect(toggleTimeframe(["H1"], "H1", TIMEFRAMES)).toEqual(["H1"]);
  });
  it("begrenzt auf 4", () => {
    expect(toggleTimeframe(["M1", "M5", "M15", "M30"], "H1", TIMEFRAMES)).toEqual(["M1", "M5", "M15", "M30"]);
  });
});

describe("parsePrice", () => {
  it("akzeptiert Komma und Punkt", () => {
    expect(parsePrice("1,0850")).toBe(1.085);
    expect(parsePrice(" 2650.5 ")).toBe(2650.5);
  });
  it("lehnt Leeres, Text und <= 0 ab", () => {
    expect(parsePrice("")).toBeNull();
    expect(parsePrice("abc")).toBeNull();
    expect(parsePrice("0")).toBeNull();
  });
});

describe("buildAlertInput", () => {
  it("baut einen Preisalarm", () => {
    const d = { ...emptyDraft("EURUSD", "H1"), price: "1,09", direction: "below" as const, cooldownMin: 2 };
    const r = buildAlertInput(d);
    expect(r).toMatchObject({ ok: true, input: { type: "price", symbol: "EURUSD", cooldown_s: 120, config: { direction: "below", price: 1.09 } } });
  });
  it("meldet ungültigen Preis", () => {
    expect(buildAlertInput(emptyDraft("EURUSD", "H1")).ok).toBe(false);
  });
  it("baut einen Indikatoralarm mit mehreren Timeframes", () => {
    const d = { ...emptyDraft("XAUUSD", "M5"), type: "indicator" as const, indicatorId: "ma_cross", timeframes: ["M5" as const, "H1" as const], signals: ["buy" as const] };
    const r = buildAlertInput(d);
    expect(r).toMatchObject({ ok: true, input: { type: "indicator", timeframes: ["M5", "H1"], config: { indicator_id: "ma_cross", signals: ["buy"] } } });
  });
  it("verlangt Indikator und Signaltyp", () => {
    const d = { ...emptyDraft("XAUUSD", "M5"), type: "indicator" as const };
    expect(buildAlertInput(d).ok).toBe(false);
    expect(buildAlertInput({ ...d, indicatorId: "x", signals: [] }).ok).toBe(false);
  });
});
