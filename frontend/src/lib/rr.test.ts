import { describe, expect, it } from "vitest";
import { tpFromRr, withFixedRr } from "./rr";
import { buildOrder, DEFAULT_TICKET } from "./ticket";

describe("tpFromRr", () => {
  it("Long und Short", () => {
    expect(tpFromRr("long", 1.1, 1.098, 2, 5)).toBe(1.104);
    expect(tpFromRr("short", 1.1, 1.101, 3, 5)).toBe(1.097);
  });
  it("aus, ohne Stopp, Break-even oder Stopp im Gewinn: null", () => {
    expect(tpFromRr("long", 1.1, 1.098, null, 5)).toBeNull();
    expect(tpFromRr("long", 1.1, null, 2, 5)).toBeNull();
    expect(tpFromRr("long", 1.1, 1.1, 2, 5)).toBeNull();
    expect(tpFromRr("short", 1.1, 1.099, 2, 5)).toBeNull();
  });
});

describe("withFixedRr", () => {
  const long = { side: "long" as const, entry_price: 1.1 };
  it("ergänzt das Ziel zum neuen Stopp", () => {
    expect(withFixedRr(long, { sl: 1.099 }, 2, 1.1, 5)).toEqual({ sl: 1.099, tp: 1.102 });
  });
  it("lässt das Ziel, wenn es hinter dem aktuellen Preis läge", () => {
    expect(withFixedRr(long, { sl: 1.099 }, 2, 1.103, 5)).toEqual({ sl: 1.099 });
  });
});

describe("buildOrder mit fixem RR", () => {
  it("ignoriert TP-Pips und rechnet aus dem Stopp", () => {
    const contract = { tickValue: 1, tickSize: 0.00001, currency: "USD" } as never;
    const o = buildOrder("long", { ...DEFAULT_TICKET, slPips: 20, tpPips: 5, rr: 3 }, 1.1, 0.0001, 5, contract, 1000, 1);
    expect(o).toMatchObject({ sl: 1.098, tp: 1.106 });
  });
});
