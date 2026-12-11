import { formatCountdown, formatDuration } from "./format";
import { setTzMode } from "./timezone";
import { describe, expect, it } from "vitest";
import { formatPrice, formatDisplayDateTime, formatUtcOffset, formatVolume } from "./format";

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
    setTzMode("utc");
    expect(formatDisplayDateTime(1_700_000_000)).toBe("2023-11-14 22:13 UTC");
  });

  it("formatiert Zeit in Lokalzeit passend zum Geräte-Offset", () => {
    setTzMode("local");
    const d = new Date(1_700_000_000 * 1000);
    const p = (n: number) => String(n).padStart(2, "0");
    expect(formatDisplayDateTime(1_700_000_000)).toBe(
      `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`,
    );
    setTzMode("utc");
  });

  it("kürzt Volumen", () => {
    expect(formatVolume(950)).toBe("950");
    expect(formatVolume(1500)).toBe("1.50K");
    expect(formatVolume(2_500_000)).toBe("2.50M");
  });
});

describe("formatCountdown", () => {
  it("formatiert Restzeiten", () => {
    expect(formatCountdown(252)).toBe("04:12");
    expect(formatCountdown(3852)).toBe("1:04:12");
    expect(formatCountdown(183_000)).toBe("2d 02:50:00");
    expect(formatCountdown(-5)).toBe("00:00");
  });
});

describe("formatDuration", () => {
  it("formatiert Dauern", () => {
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(780)).toBe("13 min");
    expect(formatDuration(7500)).toBe("2 h 05 min");
  });
});
