import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, THEME_PRESETS, sameTheme, sanitizeTheme, withCandleColors } from "./chartTheme";

describe("sanitizeTheme", () => {
  it("liefert bei ungültiger Eingabe den Standard", () => {
    expect(sanitizeTheme(null)).toEqual(DEFAULT_THEME);
    expect(sanitizeTheme("x")).toEqual(DEFAULT_THEME);
    expect(sanitizeTheme(42)).toEqual(DEFAULT_THEME);
  });

  it("übernimmt gültige Farben und verwirft ungültige", () => {
    const t = sanitizeTheme({ upColor: "#AABBCC", downColor: "red", background: "url(x)", gridVisible: false });
    expect(t.upColor).toBe("#aabbcc");
    expect(t.downColor).toBe(DEFAULT_THEME.downColor);
    expect(t.background).toBe(DEFAULT_THEME.background);
    expect(t.gridVisible).toBe(false);
  });

  it("alle Presets bestehen die Prüfung unverändert", () => {
    for (const p of THEME_PRESETS) expect(sanitizeTheme(p.theme)).toEqual(p.theme);
  });
});

describe("withCandleColors", () => {
  it("setzt Körper, Rand und Docht gemeinsam", () => {
    const t = withCandleColors(DEFAULT_THEME, "#111111", "#222222");
    expect([t.upColor, t.borderUpColor, t.wickUpColor]).toEqual(["#111111", "#111111", "#111111"]);
    expect([t.downColor, t.borderDownColor, t.wickDownColor]).toEqual(["#222222", "#222222", "#222222"]);
    expect(sameTheme(t, DEFAULT_THEME)).toBe(false);
  });
});
