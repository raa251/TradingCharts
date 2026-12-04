import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useIndicators } from "./useIndicators";
import type { IndicatorMeta, IndicatorResult, Timeframe } from "@/lib/types";

const meta: IndicatorMeta = {
  id: "ema",
  name: "EMA",
  description: "",
  overlay: true,
  source: "builtin",
  params: [{ name: "period", type: "int", default: 50, min: 1, max: 1000, label: null }],
};
const result = (n: number): IndicatorResult => ({
  indicator_id: "ema",
  params: {},
  series: [{ id: "ema", name: "EMA", color: null, style: "line", points: [{ time: n, value: n }] }],
  markers: [],
  zones: [],
  levels: [],
});

const mocks = vi.hoisted(() => ({
  indicators: vi.fn(),
  settings: vi.fn(),
  putSetting: vi.fn(),
  computeIndicator: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: mocks }));

type Props = { symbol: string | null; timeframe: Timeframe; connected: boolean; barKey: number | null; reloadKey: number };
const base: Props = { symbol: "EURUSD", timeframe: "M5", connected: true, barKey: 1, reloadKey: 0 };

beforeEach(() => {
  mocks.indicators.mockReset().mockResolvedValue([meta]);
  mocks.settings.mockReset().mockResolvedValue({ indicators: [{ uid: "u1", id: "ema", params: { period: 20 }, visible: true }] });
  mocks.putSetting.mockReset().mockResolvedValue({});
  mocks.computeIndicator.mockReset().mockResolvedValue(result(1));
});

describe("useIndicators", () => {
  it("lädt die gespeicherte Auswahl und berechnet mit Symbol, Timeframe und Parametern", async () => {
    const { result: r } = renderHook(() => useIndicators(base));
    await waitFor(() => expect(r.current.renderItems[0]?.result).toBeTruthy());
    expect(mocks.computeIndicator).toHaveBeenCalledWith("ema", { symbol: "EURUSD", timeframe: "M5", count: 1500, params: { period: 20 } });
    expect(r.current.renderItems[0]).toMatchObject({ uid: "u1", visible: true });
  });

  it("berechnet nicht ohne Verbindung oder Symbol", async () => {
    const { result: r } = renderHook(() => useIndicators({ ...base, connected: false }));
    await waitFor(() => expect(r.current.loaded).toBe(true));
    expect(mocks.computeIndicator).not.toHaveBeenCalled();
  });

  it("ignoriert beschädigte gespeicherte Einstellungen", async () => {
    mocks.settings.mockResolvedValue({ indicators: "kaputt" });
    const { result: r } = renderHook(() => useIndicators(base));
    await waitFor(() => expect(r.current.loaded).toBe(true));
    expect(r.current.items).toEqual([]);
  });

  it("verwirft Ergebnisse beim Wechsel von Symbol/Timeframe und rechnet neu", async () => {
    const { result: r, rerender } = renderHook((p: Props) => useIndicators(p), { initialProps: base });
    await waitFor(() => expect(r.current.renderItems[0]?.result).toBeTruthy());
    mocks.computeIndicator.mockResolvedValue(result(2));
    rerender({ ...base, timeframe: "H1" });
    await waitFor(() => expect(r.current.renderItems[0]?.result?.series[0].points[0].time).toBe(2));
    expect(mocks.computeIndicator).toHaveBeenLastCalledWith("ema", expect.objectContaining({ timeframe: "H1" }));
  });

  it("behält bei einem Fehler das letzte Ergebnis und meldet den Fehler", async () => {
    const { result: r, rerender } = renderHook((p: Props) => useIndicators(p), { initialProps: base });
    await waitFor(() => expect(r.current.renderItems[0]?.result).toBeTruthy());
    mocks.computeIndicator.mockRejectedValue(new Error("Indikator fehlgeschlagen"));
    rerender({ ...base, barKey: 2 }); // neue Kerze -> Neuberechnung
    await waitFor(() => expect(r.current.errors.u1).toBe("Indikator fehlgeschlagen"));
    expect(r.current.renderItems[0].result).toBeTruthy();
  });

  it("speichert Änderungen entprellt, aber nicht das initiale Laden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result: r } = renderHook(() => useIndicators(base));
      await waitFor(() => expect(r.current.loaded).toBe(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(mocks.putSetting).not.toHaveBeenCalled();

      act(() => r.current.setParams("u1", { period: 34 }));
      act(() => r.current.add("ema"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(mocks.putSetting).toHaveBeenCalledTimes(1);
      const saved = mocks.putSetting.mock.calls[0][1] as { id: string; params: Record<string, unknown> }[];
      expect(saved).toHaveLength(2);
      expect(saved[0].params).toEqual({ period: 34 });
      expect(saved[1].params).toEqual({ period: 50 }); // Standardwerte aus den Metadaten
    } finally {
      vi.useRealTimers();
    }
  });

  it("entfernt und blendet Indikatoren aus (ausgeblendete werden nicht berechnet)", async () => {
    const { result: r } = renderHook(() => useIndicators(base));
    await waitFor(() => expect(r.current.renderItems[0]?.result).toBeTruthy());
    mocks.computeIndicator.mockClear();
    act(() => r.current.toggle("u1"));
    await waitFor(() => expect(r.current.renderItems[0].visible).toBe(false));
    expect(mocks.computeIndicator).not.toHaveBeenCalled();
    act(() => r.current.remove("u1"));
    expect(r.current.items).toEqual([]);
  });
});
