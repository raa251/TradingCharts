from __future__ import annotations

import asyncio

import pytest

from app.errors import ProviderUnavailable, SymbolNotFound
from app.models import CandleEvent, ConnectionState, TickEvent, Timeframe
from app.providers.mt5 import Mt5Provider, estimate_server_offset
from tests.fake_mt5 import FakeMt5

NOW = 1_700_000_000.0


async def wait_for(cond, timeout: float = 2.0):
    end = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < end:
        if cond():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("Bedingung nicht rechtzeitig erfüllt")


def make_provider(fake: FakeMt5, **kw) -> Mt5Provider:
    return Mt5Provider(
        mt5_module=fake,
        clock=lambda: fake.now,
        poll_interval_s=0.01,
        health_interval_s=0.02,
        max_backoff_s=0.05,
        **{"history_wait_s": 0.3, **kw},
    )


@pytest.fixture
def fake() -> FakeMt5:
    f = FakeMt5(now=NOW)
    f.set_tick("EURUSD", 1.1000, 1.1002)
    f.set_tick("XAUUSD", 2000.0, 2000.3)
    f.add_bars("EURUSD", f.TIMEFRAME_M1, 10)
    return f


# -- Server-Offset ------------------------------------------------------------


def test_offset_detected_from_fresh_ticks():
    ticks = [int(NOW + 7200 - 1), int(NOW + 7200 - 3)]
    assert estimate_server_offset(ticks, NOW) == 7200


def test_offset_ignores_stale_ticks():
    stale = int(NOW + 7200 - 4000)
    assert estimate_server_offset([stale], NOW) is None
    # ein frischer + ein veralteter Tick: nicht eindeutig
    assert estimate_server_offset([int(NOW + 7200 - 1), stale], NOW) is None
    # zwei frische überstimmen veraltete
    assert estimate_server_offset([int(NOW + 7200 - 1), int(NOW + 7200 - 2), stale], NOW) == 7200


def test_offset_negative_and_half_hour():
    assert estimate_server_offset([int(NOW - 18000), int(NOW - 18001)], NOW) == -18000
    assert estimate_server_offset([int(NOW + 19800 - 1), int(NOW + 19800 - 2)], NOW) == 19800


# -- Verbindung ---------------------------------------------------------------


async def test_connect_and_status(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        status = p.status()
        assert status.server == "Demo-Server"
        assert status.server_utc_offset_seconds == 7200
        assert status.offset_source.value == "detected"
        assert status.read_only is True
    finally:
        await p.close()


async def test_offset_override_wins(fake):
    p = make_provider(fake, offset_override_seconds=3600)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        assert p.status().server_utc_offset_seconds == 3600
        assert p.status().offset_source.value == "override"
    finally:
        await p.close()


async def test_unavailable_then_reconnect(fake):
    fake.initialize_ok = False
    p = make_provider(fake)
    states = []
    p.add_status_listener(lambda s: states.append(s.state))
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.DISCONNECTED and p.status().message)
        assert "MetaTrader 5" in p.status().message
        with pytest.raises(ProviderUnavailable):
            await p.get_candles("EURUSD", Timeframe.M1, 5)

        fake.initialize_ok = True  # MT5 wird gestartet
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        assert ConnectionState.CONNECTED in states
        assert len(await p.get_candles("EURUSD", Timeframe.M1, 5)) == 5
    finally:
        await p.close()


async def test_connection_loss_is_detected_and_recovers(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        fake.terminal_alive = False
        await wait_for(lambda: p.status().state != ConnectionState.CONNECTED)
        fake.terminal_alive = True
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
    finally:
        await p.close()


async def test_broker_disconnected_reports_connecting(fake):
    fake.broker_connected = False
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTING and "Broker" in (p.status().message or ""))
    finally:
        await p.close()


# -- Daten --------------------------------------------------------------------


async def test_candles_are_utc_and_flag_running_bar(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        candles = await p.get_candles("EURUSD", Timeframe.M1, 10)
        assert len(candles) == 10
        assert [c.time for c in candles] == sorted(c.time for c in candles)
        # letzte Kerze = laufende Kerze, Zeit in UTC (Serverzeit - Offset)
        assert candles[-1].closed is False
        assert all(c.closed for c in candles[:-1])
        assert candles[-1].time == ((int(NOW) + 7200) // 60) * 60 - 7200
        assert candles[-1].volume == 109
    finally:
        await p.close()


async def test_candles_before_pages_backwards(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        all_candles = await p.get_candles("EURUSD", Timeframe.M1, 10)
        older = await p.get_candles("EURUSD", Timeframe.M1, 3, before=all_candles[5].time)
        assert [c.time for c in older] == [c.time for c in all_candles[2:5]]
    finally:
        await p.close()


async def test_candles_range_is_utc_half_open_and_handles_gaps(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        every = await p.get_candles("EURUSD", Timeframe.M1, 10)
        start, end = every[2].time, every[6].time
        got = await p.get_candles_range("EURUSD", Timeframe.M1, start, end)
        assert [c.time for c in got] == [c.time for c in every[2:6]]  # [start, end): Ende exklusiv, Zeiten in UTC
        assert await p.get_candles_range("EURUSD", Timeframe.M1, start, start + 1) == [every[2]]
        assert await p.get_candles_range("EURUSD", Timeframe.M1, end, start) == []  # umgekehrter Bereich
        assert await p.get_candles_range("EURUSD", Timeframe.M1, 1_000_000_000, 1_000_100_000) == []  # keine Daten
        assert len(await p.get_candles_range("EURUSD", Timeframe.M1, start, end, limit=2)) == 2
        with pytest.raises(SymbolNotFound):
            await p.get_candles_range("NOPE", Timeframe.M1, start, end)
    finally:
        await p.close()


async def test_unknown_symbol_and_hidden_symbol_selection(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        with pytest.raises(SymbolNotFound):
            await p.get_candles("NOPE", Timeframe.M1, 5)
        fake.add_bars("HIDDEN", fake.TIMEFRAME_M1, 3)
        assert len(await p.get_candles("HIDDEN", Timeframe.M1, 3)) == 3
        assert "HIDDEN" in fake.selected
    finally:
        await p.close()


async def test_missing_history_returns_empty_list(fake):
    fake.bars[("XAUUSD", fake.TIMEFRAME_M1)] = []
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        assert await p.get_candles("XAUUSD", Timeframe.M1, 5, before=1_600_000_000) == []
    finally:
        await p.close()


async def test_list_symbols_and_tick(fake):
    p = make_provider(fake)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        names = {s.name: s for s in await p.list_symbols()}
        assert set(names) == {"EURUSD", "XAUUSD", "HIDDEN"}
        assert names["EURUSD"].visible is True
        eur = names["EURUSD"]
        assert (eur.tick_value, eur.tick_size, eur.contract_size) == (1.0, 0.00001, 100000.0)
        assert (eur.volume_min, eur.volume_step, eur.currency_profit) == (0.01, 0.01, "USD")
        assert names["XAUUSD"].tick_value is None  # fehlende Felder -> None statt Fehler
        tick = await p.get_tick("EURUSD")
        assert tick.bid == 1.1 and tick.ask == 1.1002
        assert tick.time_ms == int((NOW - 0.5) * 1000)  # UTC-ms
    finally:
        await p.close()


# -- Live-Updates ---------------------------------------------------------------


async def test_live_updates_running_candle_and_new_bar(fake):
    p = make_provider(fake)
    await p.connect()
    events = []
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        sub = await p.subscribe("EURUSD", Timeframe.M1, events.append)

        # Snapshot: Tick + aktuelle Kerze
        await wait_for(lambda: any(isinstance(e, CandleEvent) for e in events) and any(isinstance(e, TickEvent) for e in events))
        first_candle = [e for e in events if isinstance(e, CandleEvent)][0].data
        assert first_candle.closed is False

        # Neuer Tick ändert nur die laufende Kerze (kein neuer Zeitstempel)
        events.clear()
        bar = fake.bars[("EURUSD", fake.TIMEFRAME_M1)][-1]
        bar["high"] += 0.01
        bar["close"] += 0.009
        fake.set_tick("EURUSD", 1.1090, 1.1092)
        await wait_for(lambda: any(isinstance(e, CandleEvent) for e in events))
        updated = [e for e in events if isinstance(e, CandleEvent)][-1].data
        assert updated.time == first_candle.time
        assert updated.high > first_candle.high
        assert updated.closed is False

        # Neue Minute: vorherige Kerze wird final (closed=True), neue läuft
        events.clear()
        fake.now += 60
        fake.bars[("EURUSD", fake.TIMEFRAME_M1)].append(
            {"time": bar["time"] + 60, "open": 1.109, "high": 1.109, "low": 1.109, "close": 1.109,
             "tick_volume": 1, "spread": 1, "real_volume": 0}
        )
        fake.set_tick("EURUSD", 1.1091, 1.1093)
        await wait_for(lambda: len([e for e in events if isinstance(e, CandleEvent)]) >= 2)
        candles = [e.data for e in events if isinstance(e, CandleEvent)]
        assert candles[0].time == first_candle.time and candles[0].closed is True
        assert candles[1].time == first_candle.time + 60 and candles[1].closed is False

        # Nach Abmeldung keine Events mehr
        await p.unsubscribe(sub)
        events.clear()
        fake.set_tick("EURUSD", 1.2, 1.2001)
        await asyncio.sleep(0.1)
        assert events == []
    finally:
        await p.close()


async def test_unknown_symbol_subscription_reports_error_once(fake):
    p = make_provider(fake)
    await p.connect()
    events = []
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        await p.subscribe("NOPE", Timeframe.M1, events.append)
        await wait_for(lambda: len(events) >= 1)
        await asyncio.sleep(0.1)
        assert len(events) == 1 and events[0].type == "error" and events[0].code == "symbol_not_found"
    finally:
        await p.close()


async def test_missing_metatrader_package_does_not_crash(monkeypatch):
    import builtins

    real_import = builtins.__import__

    def fake_import(name, *a, **k):
        if name == "MetaTrader5":
            raise ImportError("no module")
        return real_import(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    p = Mt5Provider()
    await p.connect()
    assert p.status().state == ConnectionState.DISCONNECTED
    assert "MetaTrader5" in p.status().message
    await p.close()


async def test_missing_history_is_downloaded_and_awaited(fake):
    """Ältere Historie fehlt zunächst; das Terminal liefert sie erst nach dem Anstoß (copy_rates_from)."""
    old = int(NOW) - 400 * 86_400
    old -= old % 60
    full = [
        {"time": old + fake.server_offset + i * 60, "open": 1.0, "high": 1.1, "low": 0.9, "close": 1.05, "tick_volume": 1, "spread": 1, "real_volume": 0}
        for i in range(5)
    ]
    state = {"polls": 0, "kicked": 0}
    orig_range, orig_from = fake.copy_rates_range, fake.copy_rates_from

    def range_(symbol, tf, a, b):
        state["polls"] += 1
        if state["kicked"] < 2:  # Download läuft noch
            return []
        return [r for r in full if int(a.timestamp()) <= r["time"] <= int(b.timestamp())]

    def from_(symbol, tf, d, count):
        state["kicked"] += 1
        return orig_from(symbol, tf, d, count)

    fake.copy_rates_range, fake.copy_rates_from = range_, from_
    p = make_provider(fake, history_wait_s=5.0)
    await p.connect()
    try:
        await wait_for(lambda: p.status().state == ConnectionState.CONNECTED)
        got = await p.get_candles_range("EURUSD", Timeframe.M1, old, old + 300)
    finally:
        await p.close()
    assert [c.time for c in got] == [old + i * 60 for i in range(5)]
    assert state["kicked"] >= 2
    fake.copy_rates_range, fake.copy_rates_from = orig_range, orig_from
