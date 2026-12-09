import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useReplay } from "./useReplay";
import type { ReplayState } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  createReplay: vi.fn(),
  replayState: vi.fn(),
  stepReplay: vi.fn(),
  deleteReplay: vi.fn(),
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
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mocks.deleteReplay.mockResolvedValue(undefined);
});

describe("useReplay", () => {
  it("startet und liefert Kerzen beim Schritt", async () => {
    mocks.createReplay.mockResolvedValue(state());
    const onCandles = vi.fn();
    mocks.stepReplay.mockResolvedValue({
      state: state({ cursor_time: 1060, now_time: 1120 }),
      advanced: 1,
      candles: [{ time: 1000, open: 1, high: 1, low: 1, close: 1, volume: 0, closed: false }],
    });
    const { result } = renderHook(() => useReplay({ timeframe: "M5", onCandles }));
    await act(async () => {
      expect(await result.current.start({ symbol: "EURUSD", start: 1000 })).toBe(true);
    });
    await act(async () => {
      await result.current.step("m1", 1);
    });
    expect(onCandles).toHaveBeenCalledTimes(1);
    expect(result.current.state?.now_time).toBe(1120);
  });

  it("meldet Startfehler als Text ohne Absturz", async () => {
    mocks.createReplay.mockRejectedValue(new Error("Keine Daten"));
    const { result } = renderHook(() => useReplay({ timeframe: "M5", onCandles: vi.fn() }));
    await act(async () => {
      expect(await result.current.start({ symbol: "X", start: 5 })).toBe(false);
    });
    await waitFor(() => expect(result.current.error).toBe("Keine Daten"));
    expect(result.current.state).toBeNull();
  });
});
