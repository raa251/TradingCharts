import { describe, expect, it } from "vitest";
import { formatPrice, formatUtcDateTime, formatUtcOffset, formatVolume } from "./format";

describe("format", () => {
  it("formatiert Preise mit Symbol-Nachkommastellen", () => {
    expect(formatPrice(1.1, 5)).toBe("1.10000");
    expect(formatPrice(2000.126, 2)).toBe("2000.13");
    expect(formatPrice(null, 5)).toBe("–");
  });

  it("formatiert UTC-Offsets", () => {
    expect(formatUtcOffset(7200)).toBe("UTC+2");
    expect(formatUtcOffset(19800)).toBe("UTC+5:30");
    expect(formatUtcOffset(-18000)).toBe("UTC−5");
    expect(formatUtcOffset(0)).toBe("UTC+0");
    expect(formatUtcOffset(null)).toBe("UTC±?");
  });

  it("formatiert Zeit in UTC", () => {
    expect(formatUtcDateTime(1_700_000_000)).toBe("2023-11-14 22:13 UTC");
  });

  it("kürzt Volumen", () => {
    expect(formatVolume(950)).toBe("950");
    expect(formatVolume(1500)).toBe("1.50K");
    expect(formatVolume(2_500_000)).toBe("2.50M");
  });
});
