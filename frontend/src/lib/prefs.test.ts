import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS, sanitizePrefs } from "./prefs";

describe("sanitizePrefs", () => {
  it("liefert Standardwerte bei Müll", () => {
    expect(sanitizePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(sanitizePrefs({ pauseOnClose: "ja", defaultSpeed: 7, timezone: "mars" })).toEqual(DEFAULT_PREFS);
  });
  it("übernimmt gültige Werte", () => {
    expect(sanitizePrefs({ pauseOnClose: false, pauseOnIndicator: false, defaultSpeed: 30, timezone: "utc" })).toEqual({
      pauseOnClose: false,
      pauseOnIndicator: false,
      defaultSpeed: 30,
      timezone: "utc",
    });
  });
});
