import { describe, expect, it } from "vitest";
import { pickDefaultSymbol } from "./defaultSymbol";
import type { SymbolInfo } from "./types";

const s = (name: string): SymbolInfo => ({ name, description: "", path: "", digits: 5, visible: true });

describe("pickDefaultSymbol", () => {
  it("bevorzugt XAUUSD, auch mit Suffix", () => {
    expect(pickDefaultSymbol([s("EURUSD"), s("XAUUSD")])?.name).toBe("XAUUSD");
    expect(pickDefaultSymbol([s("EURUSD"), s("XAUUSD.r")])?.name).toBe("XAUUSD.r");
  });
  it("sonst erster Favorit, dann EURUSD, dann erstes Symbol", () => {
    expect(pickDefaultSymbol([s("EURUSD"), s("GBPUSD")], ["GBPUSD"])?.name).toBe("GBPUSD");
    expect(pickDefaultSymbol([s("GBPUSD"), s("EURUSD")])?.name).toBe("EURUSD");
    expect(pickDefaultSymbol([s("GBPUSD")])?.name).toBe("GBPUSD");
    expect(pickDefaultSymbol([])).toBeNull();
  });
});
