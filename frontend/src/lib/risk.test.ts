import { describe, expect, it } from "vitest";
import { DEFAULT_ACCOUNT, lotsForRisk, pipSize, positionMetrics, roundLots, sanitizeAccount, type ContractInfo } from "./risk";

const eurusd: ContractInfo = {
  digits: 5, point: 0.00001, tick_size: 0.00001, tick_value: 1, contract_size: 100000,
  volume_min: 0.01, volume_step: 0.01, volume_max: 100,
};
const account = { balance: 10_000, riskPct: 1, currency: "USD" };

describe("Risiko", () => {
  it("Pip-Größe", () => {
    expect(pipSize(eurusd)).toBeCloseTo(0.0001, 10);
    expect(pipSize({ digits: 2, point: 0.01 })).toBe(0.01);
    expect(pipSize({ digits: 3 })).toBeCloseTo(0.01, 10);
  });
  it("Lotsize aus Stopp: 100 USD Risiko bei 20 Pips = 0.50 Lot", () => {
    expect(lotsForRisk(account, 0.002, eurusd)).toBe(0.5);
  });
  it("rundet ab und klemmt auf Min/Max", () => {
    expect(roundLots(0.567, eurusd)).toBe(0.56);
    expect(roundLots(0.001, eurusd)).toBe(0.01);
    expect(roundLots(5000, eurusd)).toBe(100);
  });
  it("Long: Gewinn, Verlust, Pips und RR", () => {
    const m = positionMetrics(1.1, 1.104, 1.098, account, eurusd);
    expect(m.side).toBe("long");
    expect(m.lots).toBe(0.5);
    expect(m.slPips).toBeCloseTo(20, 6);
    expect(m.tpPips).toBeCloseTo(40, 6);
    expect(m.slMoney).toBeCloseTo(-100, 6);
    expect(m.tpMoney).toBeCloseTo(200, 6);
    expect(m.rr).toBeCloseTo(2, 6);
  });
  it("Short wird erkannt", () => {
    const m = positionMetrics(1.1, 1.096, 1.102, account, eurusd);
    expect(m.side).toBe("short");
    expect(m.rr).toBeCloseTo(2, 6);
    expect(m.invalid).toBe(false);
  });
  it("Stopp auf falscher Seite ist ungültig, ohne Absturz", () => {
    const m = positionMetrics(1.1, 1.104, 1.102, account, eurusd);
    expect(m.invalid).toBe(true);
    expect(m.lots).toBeNull();
    expect(m.slMoney).toBeNull();
  });
  it("ohne Tickwert: Näherung wird markiert", () => {
    const m = positionMetrics(1.1, 1.104, 1.098, account, { digits: 5 });
    expect(m.approximate).toBe(true);
    expect(m.lots).not.toBeNull();
  });
  it("Kontodaten werden bereinigt", () => {
    expect(sanitizeAccount({ balance: -5, riskPct: "x", currency: "eur" })).toEqual({ ...DEFAULT_ACCOUNT, currency: "EUR" });
  });
});
