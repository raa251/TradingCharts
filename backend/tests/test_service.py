from __future__ import annotations

import asyncio

from app.models import Timeframe
from app.services.market import MarketService, StreamClient
from app.services.outbox import ConflatingOutbox
from tests.fake_provider import FakeProvider, candle_event, tick_event


async def test_concurrent_identical_candle_requests_are_coalesced():
    provider = FakeProvider()
    provider.delay = 0.05
    service = MarketService(provider)
    await service.start()
    try:
        results = await asyncio.gather(*[service.get_candles("EURUSD", Timeframe.M1, 20) for _ in range(8)])
        assert provider.candle_calls == 1
        assert all(len(r) == 20 for r in results)
        # andere Parameter -> eigener Aufruf
        await service.get_candles("EURUSD", Timeframe.M5, 20)
        assert provider.candle_calls == 2
    finally:
        await service.stop()


async def test_coalesced_failure_reaches_all_callers():
    import pytest

    from app.errors import SymbolNotFound

    provider = FakeProvider()
    provider.delay = 0.02
    service = MarketService(provider)
    await service.start()
    try:
        results = await asyncio.gather(
            *[service.get_candles("NOPE", Timeframe.M1, 5) for _ in range(3)], return_exceptions=True
        )
        assert provider.candle_calls == 1
        assert all(isinstance(r, SymbolNotFound) for r in results)
        # nach dem Fehler ist ein neuer Versuch möglich
        with pytest.raises(SymbolNotFound):
            await service.get_candles("NOPE", Timeframe.M1, 5)
        assert provider.candle_calls == 2
    finally:
        await service.stop()


async def test_outbox_conflates_by_key_and_keeps_order():
    box = ConflatingOutbox()
    box.put(("tick", "A"), 1)
    box.put(("candle", "A", 100), "c1")
    box.put(("tick", "A"), 2)  # überschreibt 1
    box.put(("candle", "A", 160), "c2")
    assert await box.get_batch() == [2, "c1", "c2"]


async def test_outbox_close_wakes_waiter():
    box = ConflatingOutbox()
    waiter = asyncio.create_task(box.get_batch())
    await asyncio.sleep(0)
    box.close()
    assert await asyncio.wait_for(waiter, 1) is None
    box.put("x", 1)  # nach close ignoriert
    assert await box.get_batch() is None


async def test_stop_closes_clients_with_going_away():
    provider = FakeProvider()
    service = MarketService(provider)
    await service.start()
    client = StreamClient(id="x")
    service.register_client(client)
    await service.attach(client, "EURUSD", Timeframe.M1)
    await service.stop()
    assert provider.closed and client.outbox.closed and client.close_code == 1001


async def test_slow_client_does_not_accumulate_updates():
    provider = FakeProvider()
    service = MarketService(provider)
    await service.start()
    try:
        client = StreamClient(id="slow")
        service.register_client(client)
        await service.attach(client, "EURUSD", Timeframe.M1)
        for i in range(1000):
            provider.push(tick_event(bid=1.0 + i / 1000))
            provider.push(candle_event(close=1.0 + i / 1000))
        await asyncio.sleep(0.05)
        batch = await client.outbox.get_batch()
        ticks = [m for m in batch if m["type"] == "tick"]
        candles = [m for m in batch if m["type"] == "candle"]
        assert len(ticks) == 1 and ticks[0]["data"]["bid"] == 1.0 + 999 / 1000
        assert len(candles) == 1
    finally:
        await service.stop()
