import { beforeEach, describe, expect, it } from "vitest";
import { screenshotName } from "./screenshot";
import { setTzMode } from "./timezone";

beforeEach(() => setTzMode("utc"));

describe("screenshotName", () => {
  it("Symbol_Datum_Uhrzeit_Timeframe ohne Broker-Suffix", () => {
    const t = Date.UTC(2026, 11, 11, 9, 17) / 1000;
    expect(screenshotName("XAUUSD.cash", t, "M1")).toBe("XAUUSD_2026_12_11_0917_M1.png");
    expect(screenshotName("US30", t, "H4")).toBe("US30_2026_12_11_0917_H4.png");
  });
});
