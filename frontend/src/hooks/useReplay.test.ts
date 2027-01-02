import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useReplay } from "./useReplay";
import type { ReplayState } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  createReplay: vi.fn(),
  replayState: vi.fn(),
  stepReplay: vi.fn(),
  deleteReplay: vi.fn(),
  replayTrades: vi.fn(),
  openPosition: vi.fn(),
  resumeBacktest: vi.fn(),
  saveBacktest: vi.fn(),
  rewindReplay: vi.fn(),
}));
vi.mock("@/lib/api", () => {
  class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  }
  return { api: mocks, ApiError };
});

const state = (over: Partial<ReplayState> = {}): ReplayState => ({
  id: "r1",
  symbol: "EURUSD",
  requested_start: 1000,
  start_time: 1000,
  cursor_time: 1000,
  now_time: 1060,
  ended: false,
  end_reason: null,
  notice: null,
  server_utc_offset_seconds: 0,
  created_at: 1,
  price: 1,
  positions: [],
  trades_count: 0,
  initial_balance: 10000,
  currency: "USD",
  pip_size: 0.0001,
  digits: 5,
  value_per_unit_lot: 100000,
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mocks.deleteReplay.mockResolvedValue(undefined);
  mocks.replayTrades.mockResolvedValue({
    state: state(),
    trades: [],
    stats: {},
  });
});

describe("useReplay", () => {
  it("springt zu einer gewählten Kerze und meldet abgelehnte Ziele", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.rewindReplay.mockResolvedValueOnce({ state: state({ now_time: 1300 }) });
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn() }),
    );
    await act(async () => {
      await result.current.start({ symbol: "EURUSD", start: 1000 });
    });
    await act(async () => {
      expect(await result.current.jumpTo(1200)).toBe(true);
    });
    expect(mocks.rewindReplay).toHaveBeenCalledWith("r1", { unit: "to", to: 1200, timeframe: "M5" });
    expect(result.current.jumpCount).toBe(1);
    expect(result.current.rewindCount).toBe(1);

    mocks.rewindReplay.mockRejectedValueOnce(new Error("vor dem Startpunkt"));
    await act(async () => {
      expect(await result.current.jumpTo(1)).toBe(false);
    });
    expect(result.current.error).toBe("vor dem Startpunkt");
    expect(result.current.jumpCount).toBe(1);
  });

  it("startet und liefert Kerzen beim Schritt", async () => {
    mocks.createReplay.mockResolvedValue(state());
    const onCandles = vi.fn();
    mocks.stepReplay.mockResolvedValue({
      state: state({ cursor_time: 1060, now_time: 1120 }),
      advanced: 1,
      candles: [
        {
          time: 1000,
          open: 1,
          high: 1,
          low: 1,
          close: 1,
          volume: 0,
          closed: false,
        },
      ],
      closed: [],
    });
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles }),
    );
    await act(async () => {
      expect(
        await result.current.start({ symbol: "EURUSD", start: 1000 }),
      ).toBe(true);
    });
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(onCandles).toHaveBeenCalledTimes(1);
    expect(result.current.state?.now_time).toBe(1120);
  });

  it("meldet Startfehler als Text ohne Absturz", async () => {
    mocks.createReplay.mockRejectedValue(new Error("Keine Daten"));
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn() }),
    );
    await act(async () => {
      expect(await result.current.start({ symbol: "X", start: 5 })).toBe(false);
    });
    await waitFor(() => expect(result.current.error).toBe("Keine Daten"));
    expect(result.current.state).toBeNull();
  });

  it("meldet durch Stopp/Ziel geschlossene Trades und hält die Wiedergabe an", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.stepReplay.mockResolvedValue({
      state: state({ cursor_time: 1060, now_time: 1120 }),
      advanced: 1,
      candles: [],
      closed: [
        {
          id: "p1",
          side: "long",
          lots: 1,
          entry_time: 1,
          entry_price: 1,
          exit_time: 2,
          exit_price: 2,
          exit_reason: "tp",
          sl: null,
          tp: 2,
          pnl: 100,
          pips: 10,
          r_multiple: null,
        },
      ],
    });
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn() }),
    );
    await act(async () => {
      await result.current.start({ symbol: "EURUSD", start: 1000 });
    });
    act(() => result.current.setPlaying(true));
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(result.current.toast).toContain("Ziel erreicht");
    expect(result.current.playing).toBe(false);
  });

  it("pausiert nach TP/SL nur, wenn die Einstellung aktiv ist", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.stepReplay.mockResolvedValue({
      state: state({ cursor_time: 1060, now_time: 1120 }),
      advanced: 1,
      candles: [],
      closed: [
        {
          id: "p1",
          side: "long",
          lots: 1,
          entry_time: 1,
          entry_price: 1,
          exit_time: 2,
          exit_price: 2,
          exit_reason: "tp",
          sl: null,
          tp: 2,
          pnl: 100,
          pips: 10,
          r_multiple: null,
        },
      ],
    });
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn(), pauseOnClose: false }),
    );
    await act(async () => {
      await result.current.start({ symbol: "EURUSD", start: 1000 });
    });
    act(() => result.current.setPlaying(true));
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(result.current.toast).toContain("Ziel erreicht");
    expect(result.current.playing).toBe(true);
  });

  it("hält an Indikator-Stopppunkten an und sendet die Watch-Liste", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.stepReplay.mockResolvedValue({
      state: state({ cursor_time: 1060, now_time: 1120 }),
      advanced: 1,
      candles: [],
      closed: [],
      pauses: [
        { indicator_id: "smc_scaler", time: 1060, text: "LONG IFVG inversed" },
      ],
    });
    const watch = [{ id: "smc_scaler", params: {} }];
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn(), watch }),
    );
    await act(async () => {
      await result.current.start({ symbol: "EURUSD", start: 1000 });
    });
    act(() => result.current.setPlaying(true));
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(mocks.stepReplay).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ watch }),
    );
    expect(result.current.toast).toContain("IFVG inversed");
    expect(result.current.playing).toBe(false);
  });

  it("Review-Modus: keine Schritte/Wiedergabe, bis \"Hier fortsetzen\" gedrückt wird", async () => {
    mocks.resumeBacktest.mockResolvedValue(state({ run_id: 5 }));
    mocks.stepReplay.mockResolvedValue({ state: state(), advanced: 1, candles: [], closed: [] });
    mocks.replayTrades.mockResolvedValue({ trades: [], stats: {} });
    const { result } = renderHook(() => useReplay({ timeframe: "M5", onCandles: vi.fn() }));
    await act(async () => {
      await result.current.resume(5, { review: true, focus: 1234 });
    });
    expect(result.current.reviewing).toBe(true);
    expect(result.current.focus?.time).toBe(1234);
    act(() => result.current.setPlaying(true));
    expect(result.current.playing).toBe(false);
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(mocks.stepReplay).not.toHaveBeenCalled();
    act(() => result.current.continueFromReview());
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(mocks.stepReplay).toHaveBeenCalledTimes(1);
  });

  it("meldet abgelehnte Orders als Fehlertext", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.openPosition.mockRejectedValue(
      new Error("Long: Der Stopp muss unter dem aktuellen Preis liegen"),
    );
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M5", onCandles: vi.fn() }),
    );
    await act(async () => {
      await result.current.start({ symbol: "EURUSD", start: 1000 });
    });
    await act(async () => {
      expect(
        await result.current.openPosition({
          side: "long",
          lots: 1,
          sl: 5,
          tp: null,
        }),
      ).toBe(false);
    });
    expect(result.current.error).toContain("Stopp");
  });
});

describe("useReplay: Rückfrage vor dem Beenden", () => {
  it("fragt nur bei ungespeicherten Trades nach", async () => {
    mocks.createReplay.mockResolvedValue(state());
    mocks.openPosition.mockResolvedValue({});
    mocks.replayState.mockResolvedValue(state({ trades_count: 1 }));
    mocks.saveBacktest.mockResolvedValue({ id: 1 });
    const { result } = renderHook(() =>
      useReplay({ timeframe: "M1", onCandles: () => {} }),
    );
    await act(() => result.current.start({ symbol: "EURUSD", start: 1000 }));

    const run = vi.fn();
    act(() => result.current.guardEnd(run));
    expect(run).toHaveBeenCalledTimes(1); // noch nichts zu verlieren

    await act(() =>
      result.current.openPosition({ side: "long", lots: 1, sl: null, tp: null }),
    );
    expect(result.current.unsaved).toBe(true);
    act(() => result.current.guardEnd(run));
    expect(result.current.pendingEnd).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    act(() => result.current.cancelEnd());
    expect(run).toHaveBeenCalledTimes(1);

    await act(() => result.current.save("x"));
    expect(result.current.unsaved).toBe(false);
    act(() => result.current.guardEnd(run));
    expect(run).toHaveBeenCalledTimes(2);
  });
});
