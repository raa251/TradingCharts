"""Steuerbarer Provider für API-/Service-Tests (kein MT5 nötig)."""

from __future__ import annotations

import asyncio
from typing import Optional

from app.errors import ProviderUnavailable, SymbolNotFound
from app.models import (
    Candle,
    CandleEvent,
    ConnectionState,
    ConnectionStatus,
    SymbolInfo,
    Tick,
    TickEvent,
    Timeframe,
)
from app.providers.base import MarketDataProvider, MarketListener, Subscription

BASE_TIME = 1_700_000_040  # durch 60 teilbar


def make_candles(n: int, tf: Timeframe = Timeframe.M1, last_open: int = BASE_TIME) -> list[Candle]:
    out = []
    for i in range(n):
        price = 100.0 + i
        out.append(
            Candle(
                time=last_open - (n - 1 - i) * tf.seconds,
                open=price,
                high=price + 1,
                low=price - 1,
                close=price + 0.5,
                volume=10 + i,
                closed=i < n - 1,
            )
        )
    return out


class FakeProvider(MarketDataProvider):
    name = "fake"

    def __init__(self) -> None:
        super().__init__()
        self._status = ConnectionStatus(
            provider="fake", state=ConnectionState.CONNECTED, server="Fake-Server", server_utc_offset_seconds=0
        )
        self.symbols = [
            SymbolInfo(name="EURUSD", description="Euro vs US Dollar", visible=True),
            SymbolInfo(name="XAUUSD", description="Gold", visible=True),
            SymbolInfo(name="BTCUSD", description="Bitcoin", visible=False),
        ]
        self.candles = make_candles(50)
        self.tf_candles: dict[Timeframe, list[Candle]] = {}  # optional je Timeframe; sonst self.candles
        self.subs: list[Subscription] = []
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self.candle_calls = 0
        self.requests: list[tuple] = []
        self.range_calls: list[tuple] = []
        self.delay = 0.0
        self.closed = False
        self.tick: Optional[Tick] = None

    async def connect(self) -> None:
        self.loop = asyncio.get_running_loop()

    async def close(self) -> None:
        self.closed = True

    def status(self) -> ConnectionStatus:
        return self._status

    def set_state(self, state: ConnectionState, message: Optional[str] = None) -> None:
        self._status = ConnectionStatus(provider="fake", state=state, message=message)
        assert self.loop is not None
        self.loop.call_soon_threadsafe(self._emit_status, self._status)

    def _require(self) -> None:
        if self._status.state != ConnectionState.CONNECTED:
            raise ProviderUnavailable(self._status.message or "nicht verbunden")

    def _known(self, symbol: str) -> None:
        if symbol not in {s.name for s in self.symbols}:
            raise SymbolNotFound(f"Symbol '{symbol}' unbekannt")

    async def list_symbols(self) -> list[SymbolInfo]:
        self._require()
        return list(self.symbols)

    async def get_candles(self, symbol, timeframe, count, before=None) -> list[Candle]:
        self._require()
        self.candle_calls += 1
        self.requests.append((symbol, timeframe, count, before))
        if self.delay:
            await asyncio.sleep(self.delay)
        self._known(symbol)
        source = self.tf_candles.get(timeframe, self.candles)
        items = [c for c in source if before is None or c.time < before]
        return items[-count:]

    async def get_candles_range(self, symbol, timeframe, start, end, limit=50_000) -> list[Candle]:
        self._require()
        self.range_calls.append((symbol, timeframe, start, end))
        if self.delay:
            await asyncio.sleep(self.delay)
        self._known(symbol)
        source = self.tf_candles.get(timeframe, self.candles)
        return [c for c in source if start <= c.time < end][:limit]

    async def get_tick(self, symbol: str) -> Optional[Tick]:
        self._require()
        self._known(symbol)
        return self.tick

    async def subscribe(self, symbol: str, timeframe: Timeframe, listener: MarketListener) -> Subscription:
        sub = Subscription(symbol=symbol, timeframe=timeframe, listener=listener)
        self.subs.append(sub)
        return sub

    async def unsubscribe(self, subscription: Subscription) -> None:
        subscription.cancelled = True
        if subscription in self.subs:
            self.subs.remove(subscription)

    # -- Teststeuerung (threadsicher) ----------------------------------------
    def push(self, event) -> None:
        assert self.loop is not None
        self.loop.call_soon_threadsafe(self._dispatch, event)

    def _dispatch(self, event) -> None:
        for sub in list(self.subs):
            if sub.symbol != event.symbol:
                continue
            if isinstance(event, CandleEvent) and sub.timeframe != event.timeframe:
                continue
            sub.listener(event)


def tick_event(symbol: str = "EURUSD", bid: float = 1.1, ask: float = 1.1002, time_ms: int = 1_700_000_000_000) -> TickEvent:
    return TickEvent(symbol=symbol, data=Tick(symbol=symbol, time_ms=time_ms, bid=bid, ask=ask))


def candle_event(
    symbol: str = "EURUSD", tf: Timeframe = Timeframe.M1, time: int = BASE_TIME, close: float = 1.1, closed: bool = False
) -> CandleEvent:
    return CandleEvent(
        symbol=symbol,
        timeframe=tf,
        data=Candle(time=time, open=1.0, high=1.2, low=0.9, close=close, volume=5, closed=closed),
    )
