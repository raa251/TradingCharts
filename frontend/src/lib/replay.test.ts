import { describe, expect, it } from "vitest";
import { beforeEach } from "vitest";
import { SPEEDS, nextSpeed, baseSymbol, dateDaysAgo, defaultSaveName, randomBounds, stepPlan } from "./replay";
import { parseWallTime as parseUtcInput, setTzMode } from "./timezone";

beforeEach(() => setTzMode("utc")); // deterministisch, unabhängig von der Zeitzone des Testrechners

describe("parseUtcInput", () => {
  it("interpretiert Datum und Uhrzeit als UTC", () => {
    expect(parseUtcInput("2024-01-03", "10:07")).toBe(Date.UTC(2024, 0, 3, 10, 7) / 1000);
  });

  it("lehnt ungültige Eingaben ab", () => {
    expect(parseUtcInput("", "10:00")).toBeNull();
    expect(parseUtcInput("2024-01-03", "")).toBeNull();
    expect(parseUtcInput("2024-02-31", "10:00")).toBeNull();
    expect(parseUtcInput("2024-13-01", "10:00")).toBeNull();
    expect(parseUtcInput("2024-01-03", "24:00")).toBeNull();
    expect(parseUtcInput("03.01.2024", "10:00")).toBeNull();
  });
});

describe("stepPlan", () => {
  it("langsam: eine Kerze pro Takt, schnell: mehrere Kerzen pro Anfrage", () => {
    expect(stepPlan(1)).toEqual({ steps: 1, delayMs: 1000 });
    expect(stepPlan(3).steps).toBe(1);
    expect(stepPlan(60).steps).toBe(15);
    expect(stepPlan(300).steps).toBe(75);
  });

  it("Takt nie unter 100 ms und Durchsatz entspricht der Geschwindigkeit", () => {
    for (const speed of [1, 3, 10, 30, 60, 300]) {
      const { steps, delayMs } = stepPlan(speed);
      expect(delayMs).toBeGreaterThanOrEqual(100);
      expect((steps / delayMs) * 1000).toBeCloseTo(speed, 0);
    }
    expect(stepPlan(0).steps).toBe(1); // ungültig -> sicherer Standard
  });
});

describe("Zufallsbereich und Datum", () => {
  const now = Date.UTC(2024, 0, 10, 12) / 1000;
  it("endet vor 3 Tagen und reicht je nach Auswahl zurück", () => {
    const b = randomBounds("1y", now);
    expect(b.range_to).toBe(now - 3 * 86_400);
    expect(b.range_from).toBe(now - 365 * 86_400);
    expect(randomBounds("3m", now).range_from).toBeGreaterThan(b.range_from);
  });

  it("liefert ganze Sekunden auch bei Bruchteilen", () => {
    const b = randomBounds("1y", now + 0.789);
    expect(Number.isInteger(b.range_from)).toBe(true);
    expect(Number.isInteger(b.range_to)).toBe(true);
  });

  it("dateDaysAgo liefert ein UTC-Datum", () => {
    expect(dateDaysAgo(7, now)).toBe("2024-01-03");
    expect(dateDaysAgo(0, now)).toBe("2024-01-10");
  });
});

describe("defaultSaveName", () => {
  it("Symbol ohne Suffix, Daten mit Unterstrichen", () => {
    const a = Date.UTC(2026, 10, 10, 9) / 1000;
    const b = Date.UTC(2026, 10, 12, 18) / 1000;
    expect(defaultSaveName("XAUUSD.cash", a, b)).toBe("XAUUSD_2026_11_10_2026_11_12");
    expect(baseSymbol("EURUSD")).toBe("EURUSD");
    expect(baseSymbol("US30.cash")).toBe("US30");
  });
});

describe("nextSpeed", () => {
  it("steigt und fällt entlang SPEEDS und bleibt an den Enden", () => {
    const up = nextSpeed(SPEEDS[0], 1);
    expect(up).toBeGreaterThan(SPEEDS[0]);
    expect(nextSpeed(up, -1)).toBe(SPEEDS[0]);
    expect(nextSpeed(SPEEDS[0], -1)).toBe(SPEEDS[0]);
    expect(nextSpeed(SPEEDS[SPEEDS.length - 1], 1)).toBe(SPEEDS[SPEEDS.length - 1]);
  });
});
