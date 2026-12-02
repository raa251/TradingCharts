import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMarketStream } from "./useMarketStream";
import type { Candle, Tick, Timeframe } from "@/lib/types";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    MockWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  // Testhilfen
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const candle = (time: number, close = 1): Candle => ({ time, open: 1, high: 2, low: 0.5, close, volume: 1, closed: false });
const tick = (bid: number): Tick => ({ symbol: "EURUSD", time_ms: 1, bid, ask: bid + 0.0002, last: null });

const last = () => MockWebSocket.instances[MockWebSocket.instances.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  MockWebSocket.instances = [];
  (globalThis as any).WebSocket = MockWebSocket;
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(initial: { symbol: string | null; timeframe: Timeframe } = { symbol: "EURUSD", timeframe: "M1" }) {
  const onTick = vi.fn();
  const onCandle = vi.fn();
  const onOpen = vi.fn();
  const onStreamError = vi.fn();
  const hook = renderHook((p: { symbol: string | null; timeframe: Timeframe }) => useMarketStream({ ...p, onTick, onCandle, onOpen, onStreamError }), {
    initialProps: initial,
  });
  act(() => vi.advanceTimersByTime(1)); // verzögerter Start
  return { ...hook, onTick, onCandle, onOpen, onStreamError };
}

describe("useMarketStream", () => {
  it("verbindet mit client_id, abonniert und liefert Status", () => {
    const { result, onOpen } = setup();
    const ws = last();
    expect(ws.url).toMatch(/^ws:\/\/.*\/ws\/market\?client_id=/);
    expect(result.current.wsState).toBe("connecting");

    act(() => ws.open());
    expect(result.current.wsState).toBe("open");
    expect(ws.sent[0]).toEqual({ op: "subscribe", symbol: "EURUSD", timeframe: "M1" });
    expect(onOpen).toHaveBeenCalledWith({ reconnect: false });

    act(() => ws.receive({ type: "status", data: { state: "connected", provider: "x" } }));
    expect(result.current.status?.state).toBe("connected");
  });

  it("öffnet in StrictMode nur eine Verbindung", () => {
    const { unmount } = renderHook(() => useMarketStream({ symbol: "EURUSD", timeframe: "M1" }));
    unmount(); // simuliert das erste (verworfene) Mounten
    act(() => vi.advanceTimersByTime(5));
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("reicht nur Events des aktuellen Abos weiter", () => {
    const { onTick, onCandle } = setup();
    const ws = last();
    act(() => ws.open());

    act(() => {
      ws.receive({ type: "tick", symbol: "EURUSD", data: tick(1.1) });
      ws.receive({ type: "tick", symbol: "XAUUSD", data: tick(2000) });
      ws.receive({ type: "candle", symbol: "EURUSD", timeframe: "M1", data: candle(60) });
      ws.receive({ type: "candle", symbol: "EURUSD", timeframe: "H1", data: candle(3600) });
      ws.receive({ type: "candle", symbol: "XAUUSD", timeframe: "M1", data: candle(60) });
    });
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(onCandle).toHaveBeenCalledTimes(1);
    expect(onCandle.mock.calls[0][0].time).toBe(60);
  });

  it("sendet bei Symbol-/Timeframe-Wechsel ein neues Abo über dieselbe Verbindung", () => {
    const { rerender, onCandle } = setup();
    const ws = last();
    act(() => ws.open());
    rerender({ symbol: "XAUUSD", timeframe: "H1" });
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(ws.sent.at(-1)).toEqual({ op: "subscribe", symbol: "XAUUSD", timeframe: "H1" });

    // Nachzügler vom alten Abo wird verworfen
    act(() => ws.receive({ type: "candle", symbol: "EURUSD", timeframe: "M1", data: candle(60) }));
    expect(onCandle).not.toHaveBeenCalled();
    act(() => ws.receive({ type: "candle", symbol: "XAUUSD", timeframe: "H1", data: candle(3600) }));
    expect(onCandle).toHaveBeenCalledTimes(1);
  });

  it("verbindet nach Abbruch mit Backoff neu und meldet reconnect=true", () => {
    const { result, onOpen } = setup();
    const first = last();
    act(() => first.open());

    act(() => first.close(1006));
    expect(result.current.wsState).toBe("closed");
    expect(MockWebSocket.instances).toHaveLength(1);

    act(() => vi.advanceTimersByTime(500));
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = last();
    // erneut fehlgeschlagen -> doppelte Wartezeit
    act(() => second.close(1006));
    act(() => vi.advanceTimersByTime(900));
    expect(MockWebSocket.instances).toHaveLength(2);
    act(() => vi.advanceTimersByTime(100));
    expect(MockWebSocket.instances).toHaveLength(3);

    act(() => last().open());
    expect(onOpen).toHaveBeenLastCalledWith({ reconnect: true });
    expect(last().sent[0]).toEqual({ op: "subscribe", symbol: "EURUSD", timeframe: "M1" });
  });

  it("verbindet nicht neu, wenn die Verbindung durch einen anderen Tab/Reload ersetzt wurde (4000)", () => {
    setup();
    const ws = last();
    act(() => ws.open());
    act(() => ws.close(4000));
    act(() => vi.advanceTimersByTime(60_000));
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("sendet Heartbeats und trennt hängende Verbindungen", () => {
    setup();
    const ws = last();
    act(() => ws.open());
    act(() => vi.advanceTimersByTime(10_000));
    expect(ws.sent.some((m) => m.op === "ping")).toBe(true);

    act(() => ws.receive({ type: "pong" })); // lebt
    act(() => vi.advanceTimersByTime(10_000));
    act(() => vi.advanceTimersByTime(10_000));
    act(() => vi.advanceTimersByTime(10_000)); // 30 s ohne Nachricht
    expect(ws.readyState).toBe(3); // wurde geschlossen
    act(() => vi.advanceTimersByTime(600));
    expect(MockWebSocket.instances.length).toBeGreaterThan(1);
  });

  it("räumt beim Unmount sauber auf", () => {
    const { unmount } = setup();
    const ws = last();
    act(() => ws.open());
    unmount();
    expect(ws.readyState).toBe(3);
    act(() => vi.advanceTimersByTime(60_000));
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it("gibt Stream-Fehler weiter", () => {
    const { onStreamError } = setup();
    const ws = last();
    act(() => ws.open());
    act(() => ws.receive({ type: "error", symbol: "NOPE", code: "symbol_not_found", message: "unbekannt" }));
    expect(onStreamError).toHaveBeenCalledWith({ code: "symbol_not_found", message: "unbekannt" });
  });
});
