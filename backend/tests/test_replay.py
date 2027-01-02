"""Tests für den Backtest (Replay): Kerzenaufbau, kein Zukunftsleck, Datenlücken, Fehlerfälle, API."""

from __future__ import annotations

import time
import math
import random
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.errors import InvalidReplayStart, NoReplayData, NotSupported, ReplayNotFound
from app.indicators.base import Indicator, IndicatorContext, IndicatorMeta, IndicatorResult
from app.indicators.registry import IndicatorRegistry
from app.main import create_app
from app.models import Candle, Timeframe
from app.providers.base import MarketDataProvider
from app.services.indicators import IndicatorService
from app.services.replay import MAX_PER_USER, ReplayService, bucket_start
from tests.fake_provider import FakeProvider
from tests.helpers import make_settings

M1, M15, D1 = Timeframe.M1, Timeframe.M15, Timeframe.D1


def utc(d: int, h: int = 0, m: int = 0, month: int = 1, year: int = 2024) -> int:
    return int(datetime(year, month, d, h, m, tzinfo=timezone.utc).timestamp())


NOW = utc(10, 12)  # Mittwoch 2024-01-10 12:00 UTC
SPIKE_AT = utc(3, 10, 12)  # Ausreißer-Kerze mitten in der M15-Kerze 10:00
TRADING_DAYS = [1, 2, 3, 4, 5, 8, 9]  # Mo-Fr und Mo-Di; 6./7. (Wochenende) und ab 10. fehlen


def build_m1() -> list[Candle]:
    bars: list[Candle] = []
    prev = 100.0
    i = 0
    for day in TRADING_DAYS:
        for minute in range(1440):
            t = utc(day) + minute * 60
            close = 100 + math.sin(i / 50) * 3
            high, low = max(prev, close) + 0.05, min(prev, close) - 0.05
            if t == SPIKE_AT:
                high = 999.0
            bars.append(Candle(time=t, open=prev, high=high, low=low, close=close, volume=10, closed=True))
            prev = close
            i += 1
    return bars


def aggregate(bars: list[Candle], tf: Timeframe) -> list[Candle]:
    out: dict[int, Candle] = {}
    for b in bars:
        k = bucket_start(b.time, tf, 0)
        c = out.get(k)
        if c is None:
            out[k] = Candle(time=k, open=b.open, high=b.high, low=b.low, close=b.close, volume=b.volume, closed=True)
        else:
            out[k] = Candle(
                time=k, open=c.open, high=max(c.high, b.high), low=min(c.low, b.low), close=b.close,
                volume=c.volume + b.volume, closed=True,
            )
    return [out[k] for k in sorted(out)]


M1_BARS = build_m1()


def make_provider() -> FakeProvider:
    p = FakeProvider()
    p.candles = list(M1_BARS)
    p.tf_candles = {M1: list(M1_BARS), M15: aggregate(M1_BARS, M15), D1: aggregate(M1_BARS, D1)}
    return p


@pytest.fixture
def provider() -> FakeProvider:
    return make_provider()


@pytest.fixture
def service(provider) -> ReplayService:
    return ReplayService(lambda: provider, clock=lambda: NOW, rng=random.Random(7))


# -- Start und Kerzenaufbau ------------------------------------------------------------------------


async def test_create_starts_at_requested_minute(service):
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    st = s.state()
    assert (st.start_time, st.cursor_time, st.now_time) == (utc(3, 10, 7), utc(3, 10, 7), utc(3, 10, 8))
    assert st.notice is None and not st.ended and st.requested_start == utc(3, 10, 7)
    last = (await s.get_candles("EURUSD", M1, 5))[-1]
    assert last.time == utc(3, 10, 7) and last.closed is True


async def test_running_candle_grows_and_never_shows_the_future(service):
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    m15 = await s.get_candles("EURUSD", M15, 3)
    assert m15[-1].time == utc(3, 10, 0) and m15[-1].closed is False
    assert m15[-1].high < 900  # die Ausreißer-Kerze (10:12) liegt noch in der Zukunft
    assert m15[-1].volume == 80  # 10:00 .. 10:07 = 8 Kerzen
    assert max(c.time for c in await s.get_candles("EURUSD", M1, 5000)) == utc(3, 10, 7)

    res = await s.step(5, "m1", M15)  # zeigt 10:08 .. 10:12
    assert res.advanced == 5 and res.state.cursor_time == utc(3, 10, 12)
    live = res.candles[-1]
    assert live.time == utc(3, 10, 0) and live.high == 999.0 and live.closed is False and live.volume == 130


async def test_replay_candles_match_real_aggregation(service):
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    await s.step(400, "m1", M15)
    cursor = s.cursor_time
    expected = aggregate([b for b in M1_BARS if b.time <= cursor], M15)
    got = await s.get_candles("EURUSD", M15, 60)
    assert got[-1].closed is False or cursor + 60 >= got[-1].time + 900
    # Alles außer der Kerze am Cursor ist identisch zur echten Aggregation
    for g in got[:-1]:
        e = next(x for x in expected if x.time == g.time)
        assert (g.open, g.high, g.low, g.close, g.volume) == (e.open, e.high, e.low, e.close, e.volume)
    assert [c.time for c in got] == sorted({c.time for c in got})  # aufsteigend, keine Duplikate
    last_expected = expected[-1]
    assert (got[-1].time, got[-1].high, got[-1].low, got[-1].close) == (
        last_expected.time, last_expected.high, last_expected.low, last_expected.close,
    )


async def test_history_before_start_comes_from_provider_without_leak(service):
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    d1 = await s.get_candles("EURUSD", D1, 10)
    assert [c.time for c in d1] == [utc(1), utc(2), utc(3)]  # nur bis zum Starttag, der Starttag ist unfertig
    assert d1[-1].closed is False and d1[-1].volume == 10 * (10 * 60 + 8)
    older = await s.get_candles("EURUSD", M15, 5, before=utc(3, 10, 0))
    assert older[-1].time == utc(3, 9, 45) and all(c.closed for c in older)


async def test_step_to_candle_end_and_next_candle(service):
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    res = await s.step(1, "candle", M15)  # Rest der laufenden M15-Kerze
    assert (res.advanced, res.state.cursor_time) == (7, utc(3, 10, 14))
    assert res.candles[-1].time == utc(3, 10, 0) and res.candles[-1].closed is True

    res = await s.step(1, "candle", M15)  # komplette nächste Kerze
    assert (res.advanced, res.state.cursor_time) == (15, utc(3, 10, 29))
    assert [c.time for c in res.candles] == [utc(3, 10, 0), utc(3, 10, 15)] and res.candles[-1].closed is True


# -- Marktlücken ------------------------------------------------------------------------------------------


async def test_start_in_weekend_gap_snaps_to_next_candle(service):
    s = await service.create(1, "EURUSD", start=utc(6, 12))
    assert s.start_time == utc(8, 0)
    assert "verschoben" in (s.state().notice or "")


async def test_step_across_weekend_gap(service):
    s = await service.create(1, "EURUSD", start=utc(5, 23, 58))
    res = await s.step(3, "m1", M1)
    assert res.advanced == 3 and [c.time for c in res.candles][-3:] == [utc(5, 23, 59), utc(8, 0), utc(8, 0, 1)]
    nxt = await s.step(1, "candle", Timeframe.D1)  # Rest des Montags in einem Schritt, ohne Absturz
    assert nxt.state.cursor_time == utc(8, 23, 59)


async def test_replay_ends_cleanly_at_end_of_data(service):
    s = await service.create(1, "EURUSD", start=utc(9, 20))
    for _ in range(10):
        res = await s.step(1500, "m1", M15)
        if res.state.ended:
            break
    assert res.state.ended and res.state.end_reason == "Gegenwart erreicht"
    again = await s.step(10, "m1", M15)  # weitere Schritte sind harmlos
    assert again.advanced == 0 and again.candles == [] and again.state.ended


# -- Fehlerfälle: nie ein Absturz ------------------------------------------------------------------------------


async def test_no_data_for_period_gives_clear_error(service):
    with pytest.raises(NoReplayData) as err:
        await service.create(1, "EURUSD", start=utc(5, 12, month=6, year=2015))
    assert "keine M1-Kursdaten" in str(err.value) and "Historie beginnt" in str(err.value)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"start": utc(5, month=1, year=1990)},  # vor dem Jahr 2000
        {"start": NOW + 3600},  # Zukunft
        {"start": NOW - 600},  # zu nah an der Gegenwart
        {},  # weder Start noch Zufall
        {"start": utc(3), "random_start": True},  # beides
    ],
)
async def test_invalid_start_values(service, kwargs):
    with pytest.raises(InvalidReplayStart):
        await service.create(1, "EURUSD", **kwargs)


async def test_unknown_symbol_is_a_normal_error(service):
    from app.errors import SymbolNotFound

    with pytest.raises(SymbolNotFound):
        await service.create(1, "NOPE", start=utc(3, 10))


async def test_provider_without_range_support_fails_gracefully():
    class NoRange(FakeProvider):
        get_candles_range = MarketDataProvider.get_candles_range

    p = NoRange()
    svc = ReplayService(lambda: p, clock=lambda: NOW)
    with pytest.raises(NotSupported):
        await svc.create(1, "EURUSD", start=utc(3, 10))


async def test_provider_unavailable_is_reported(provider, service):
    from app.errors import ProviderUnavailable
    from app.models import ConnectionState

    provider.set_state  # nur Existenz; wir setzen den Zustand direkt (kein Event-Loop-Hook nötig)
    provider._status = provider._status.model_copy(update={"state": ConnectionState.DISCONNECTED, "message": "MT5 aus"})
    with pytest.raises(ProviderUnavailable):
        await service.create(1, "EURUSD", start=utc(3, 10))


# -- Zufallsstart --------------------------------------------------------------------------------------------------


async def test_random_start_picks_a_weekday_with_data(provider):
    svc = ReplayService(lambda: provider, clock=lambda: NOW, rng=random.Random(3))
    s = await svc.create(1, "EURUSD", random_start=True, range_from=utc(1), range_to=utc(9, 23))
    assert utc(1) <= s.start_time <= utc(9, 23)
    assert datetime.fromtimestamp(s.start_time, timezone.utc).weekday() < 5


async def test_random_start_without_any_data_stops_after_few_attempts(provider):
    svc = ReplayService(lambda: provider, clock=lambda: NOW, rng=random.Random(3))
    provider.range_calls.clear()
    with pytest.raises(NoReplayData):
        await svc.create(1, "EURUSD", random_start=True, range_from=utc(1, year=2010), range_to=utc(1, month=6, year=2010))
    assert len(provider.range_calls) < 40  # begrenzte Versuche, keine Endlosschleife


async def test_random_start_gives_up_after_bounded_attempts_inside_a_data_hole():
    """Historie reicht laut Tageskerzen weit zurück, M1 fehlt aber: es wird nur begrenzt oft probiert."""
    p = make_provider()
    p.tf_candles[D1] = [Candle(time=utc(1, year=2010) + i * 86_400, open=1, high=1, low=1, close=1, closed=True) for i in range(5000)]
    svc = ReplayService(lambda: p, clock=lambda: NOW, rng=random.Random(5))
    p.range_calls.clear()
    with pytest.raises(NoReplayData):
        await svc.create(1, "EURUSD", random_start=True, range_from=utc(1, year=2015), range_to=utc(1, year=2016))
    m1_calls = [c for c in p.range_calls if c[1] == M1]
    assert 0 < len(m1_calls) <= 8


# -- Sitzungen -------------------------------------------------------------------------------------------------------


async def test_sessions_are_per_user_and_limited(service):
    a = await service.create(1, "EURUSD", start=utc(3, 10))
    with pytest.raises(ReplayNotFound):
        service.get(2, a.id)  # fremde Sitzung
    ids = [a.id]
    for h in range(MAX_PER_USER):
        ids.append((await service.create(1, "EURUSD", start=utc(3, 11 + h))).id)
    alive = {s.id for s in service.list(1)}
    assert len(alive) == MAX_PER_USER and ids[0] not in alive  # die älteste wurde verdrängt
    service.delete(1, ids[-1])
    with pytest.raises(ReplayNotFound):
        service.get(1, ids[-1])


async def test_idle_sessions_expire(provider):
    t = [float(NOW)]
    svc = ReplayService(lambda: provider, clock=lambda: t[0])
    s = await svc.create(1, "EURUSD", start=utc(3, 10))
    t[0] += 7 * 3600
    with pytest.raises(ReplayNotFound):
        svc.get(1, s.id)


# -- Indikatoren im Backtest --------------------------------------------------------------------------------------------


class Probe(Indicator):
    meta = IndicatorMeta(id="probe", name="Probe", overlay=True, params=[])
    seen: list[tuple[int, bool]] = []

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        Probe.seen = [(c.time, c.closed) for c in ctx.candles]
        return IndicatorResult(indicator_id="probe", params=ctx.params)


async def test_indicators_only_see_candles_up_to_the_replay_time(service):
    registry = IndicatorRegistry()
    registry.register(Probe())
    ind = IndicatorService(market=None, registry=registry)  # type: ignore[arg-type]
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    await ind.compute("probe", "EURUSD", M1, 200, {}, source=s)
    assert max(t for t, _ in Probe.seen) == utc(3, 10, 7) and all(closed for _, closed in Probe.seen)
    await s.step(3, "m1", M1)
    await ind.compute("probe", "EURUSD", M1, 200, {}, source=s)
    assert max(t for t, _ in Probe.seen) == utc(3, 10, 10)


async def test_custom_smc_scaler_runs_in_replay(service):
    plugins = Path(__file__).resolve().parent.parent / "user_indicators"
    registry = IndicatorRegistry(plugin_dir=str(plugins))
    registry.reload_plugins()
    ind = IndicatorService(market=None, registry=registry)  # type: ignore[arg-type]
    s = await service.create(1, "EURUSD", start=utc(3, 10, 7))
    for _ in range(3):
        res = await ind.compute("smc_scaler", "EURUSD", M1, 600, {"session_tz": "UTC"}, source=s)
        await s.step(120, "m1", M1)
    assert res.indicator_id == "smc_scaler"
    # keine Marker oder Zonen aus der Zukunft des Replays
    assert all(m.time <= s.cursor_time for m in res.markers)
    assert all(z.time_from <= s.cursor_time for z in res.zones)


# -- API --------------------------------------------------------------------------------------------------------------------


@pytest.fixture
def client(provider):
    app = create_app(provider=provider, settings=make_settings())
    with TestClient(app) as c:
        app.state.replay._clock = lambda: float(NOW)  # feste Uhr für den im Lifespan erzeugten Service
        yield c


def test_api_flow(client):
    r = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 10, 7)})
    assert r.status_code == 201
    st = r.json()
    rid = st["id"]
    assert st["cursor_time"] == utc(3, 10, 7)

    candles = client.get(f"/api/replay/{rid}/candles", params={"timeframe": "M15", "count": 5}).json()
    assert candles["candles"][-1]["time"] == utc(3, 10, 0) and candles["candles"][-1]["closed"] is False

    step = client.post(f"/api/replay/{rid}/step", json={"steps": 5, "timeframe": "M15"}).json()
    assert step["advanced"] == 5 and step["state"]["cursor_time"] == utc(3, 10, 12)
    assert step["candles"][-1]["high"] == 999.0

    ind = client.post(f"/api/replay/{rid}/indicators/ema/compute", json={"timeframe": "M1", "count": 100, "params": {}})
    assert ind.status_code == 200 and ind.json()["indicator_id"] == "ema"
    last_point = ind.json()["series"][0]["points"][-1]["time"]
    assert last_point == utc(3, 10, 12)  # Indikator endet am Replay-Zeitpunkt

    assert [x["id"] for x in client.get("/api/replay").json()] == [rid]
    assert client.delete(f"/api/replay/{rid}").status_code == 204
    assert client.get(f"/api/replay/{rid}").status_code == 404


def test_api_errors_are_json_not_crashes(client):
    r = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(5, 12, month=6, year=2015)})
    assert r.status_code == 422 and r.json()["error"] == "no_data" and "M1" in r.json()["message"]
    r = client.post("/api/replay", json={"symbol": "EURUSD", "start": NOW})
    assert r.status_code == 422 and r.json()["error"] == "invalid_start"
    r = client.post("/api/replay", json={"symbol": "EURUSD"})
    assert r.status_code == 422 and r.json()["error"] == "invalid_start"
    assert client.post("/api/replay", json={"symbol": "NOPE", "start": utc(3, 10)}).json()["error"] == "symbol_not_found"
    assert client.post("/api/replay", json={"symbol": "EURUSD", "start": "gestern"}).status_code == 422
    assert client.post("/api/replay/xyz/step", json={}).status_code == 404
    assert client.get("/api/health").status_code == 200  # Backend läuft nach allen Fehlern weiter


def test_api_accepts_fractional_seconds_from_browser(client):
    """Date.now()/1000 liefert Bruchteile -> auf ganze Sekunden abrunden statt 422."""
    r = client.post(
        "/api/replay",
        json={"symbol": "EURUSD", "random": True, "range_from": utc(1) + 0.5, "range_to": utc(9, 23) + 0.25},
    )
    assert r.status_code == 201, r.text
    r = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 10, 7) + 0.9})
    assert r.status_code == 201, r.text


def test_api_trading_and_saving(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    price = client.get(f"/api/replay/{rid}").json()["price"]

    # Ordervalidierung: Stopp auf der falschen Seite -> 422 (kein Absturz)
    bad = client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1, "sl": price + 1})
    assert bad.status_code == 422 and bad.json()["error"] == "invalid_order"
    assert client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 0}).status_code == 422

    pos = client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1, "sl": price - 50, "tp": price + 50})
    assert pos.status_code == 201
    pid = pos.json()["id"]

    # SL/TP während des Trades ändern; null entfernt das Ziel
    m = client.patch(f"/api/replay/{rid}/positions/{pid}", json={"sl": price - 40})
    assert m.status_code == 200 and m.json()["sl"] == pytest.approx(price - 40) and m.json()["tp"] == pytest.approx(price + 50)
    m = client.patch(f"/api/replay/{rid}/positions/{pid}", json={"tp": None})
    assert m.json()["tp"] is None

    st = client.post(f"/api/replay/{rid}/step", json={"steps": 30, "timeframe": "M1"}).json()
    assert st["state"]["positions"][0]["id"] == pid  # läuft noch (Stopp weit weg)

    closed = client.post(f"/api/replay/{rid}/positions/{pid}/close")
    assert closed.status_code == 200 and closed.json()["exit_reason"] == "manual"
    assert client.post(f"/api/replay/{rid}/positions/{pid}/close").status_code == 404

    t = client.get(f"/api/replay/{rid}/trades").json()
    assert len(t["trades"]) == 1 and t["stats"]["trades"] == 1 and t["state"]["positions"] == []

    # Speichern, Liste, Laden, Löschen
    saved = client.post(f"/api/replay/{rid}/save", json={"name": "Test-Lauf"})
    assert saved.status_code == 201 and saved.json()["name"] == "Test-Lauf" and len(saved.json()["trades"]) == 1
    sid = saved.json()["id"]
    lst = client.get("/api/backtests").json()
    assert [x["id"] for x in lst] == [sid] and "trades" not in lst[0]
    assert client.get(f"/api/backtests/{sid}").json()["trades"][0]["id"] == pid
    summ = client.get("/api/backtests/summary").json()
    assert len(summ) == 1 and summ[0]["runs"] == 1 and summ[0]["trades"] == 1
    assert summ[0]["net_profit"] == pytest.approx(lst[0]["stats"]["net_profit"], abs=0.01)
    assert client.delete(f"/api/backtests/{sid}").status_code == 204
    assert client.get(f"/api/backtests/{sid}").status_code == 404


def test_api_save_without_trades_is_rejected(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    r = client.post(f"/api/replay/{rid}/save", json={"name": "leer"})
    assert r.status_code == 422 and r.json()["error"] == "invalid_order"


def test_api_stop_loss_triggers_during_stepping(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    price = client.get(f"/api/replay/{rid}").json()["price"]
    # Short mit enger Stopp-Marke: der sinusförmige Kurs steigt irgendwann darüber
    pid = client.post(f"/api/replay/{rid}/positions", json={"side": "short", "lots": 1, "sl": price + 0.5}).json()["id"]
    hit = None
    for _ in range(40):
        res = client.post(f"/api/replay/{rid}/step", json={"steps": 60, "timeframe": "M1"}).json()
        if res["closed"]:
            hit = res["closed"][0]
            break
    assert hit and hit["id"] == pid and hit["exit_reason"] == "sl"
    assert res["state"]["positions"] == []


def test_api_rewind_m1_and_candle(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    start = client.get(f"/api/replay/{rid}").json()
    client.post(f"/api/replay/{rid}/step", json={"steps": 33, "timeframe": "M5"})
    mid = client.get(f"/api/replay/{rid}").json()
    assert mid["cursor_time"] == start["cursor_time"] + 33 * 60

    r = client.post(f"/api/replay/{rid}/rewind", json={"steps": 3, "unit": "m1", "timeframe": "M5"})
    assert r.status_code == 200 and r.json()["advanced"] == -3
    assert r.json()["state"]["cursor_time"] == mid["cursor_time"] - 3 * 60

    # M5-Kerze: zum Beginn der laufenden Kerze zurück, dann zur vorigen
    c1 = client.post(f"/api/replay/{rid}/rewind", json={"unit": "candle", "timeframe": "M5"}).json()["state"]
    assert c1["now_time"] % 300 == 0
    c2 = client.post(f"/api/replay/{rid}/rewind", json={"unit": "candle", "timeframe": "M5"}).json()["state"]
    assert c2["now_time"] == c1["now_time"] - 300

    # Kerzen sind nach dem Zurückspringen konsistent und enthalten nichts aus der "Zukunft"
    candles = client.get(f"/api/replay/{rid}/candles", params={"timeframe": "M5", "count": 5}).json()["candles"]
    assert candles[-1]["time"] + 300 <= c2["now_time"] + 300 and all(c["time"] < c2["now_time"] for c in candles)

    # Vorwärts spielen liefert wieder dieselben Werte
    again = client.post(f"/api/replay/{rid}/step", json={"steps": 1, "timeframe": "M1"}).json()
    assert again["state"]["cursor_time"] == c2["cursor_time"] + 60


def test_api_rewind_stops_at_start_and_at_last_trade(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    r = client.post(f"/api/replay/{rid}/rewind", json={"steps": 1, "timeframe": "M1"})
    assert r.status_code == 422 and r.json()["error"] == "invalid_order"  # nicht vor den Startpunkt

    client.post(f"/api/replay/{rid}/step", json={"steps": 10, "timeframe": "M1"})
    client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1})
    client.post(f"/api/replay/{rid}/step", json={"steps": 10, "timeframe": "M1"})
    ok = client.post(f"/api/replay/{rid}/rewind", json={"steps": 10, "timeframe": "M1"})
    assert ok.status_code == 200  # bis genau zum Einstieg ist erlaubt
    blocked = client.post(f"/api/replay/{rid}/rewind", json={"steps": 1, "timeframe": "M1"})
    assert blocked.status_code == 422 and "Trade" in blocked.json()["message"]


def test_api_jump_to_candle(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    client.post(f"/api/replay/{rid}/step", json={"steps": 200, "timeframe": "M1"})
    url = f"/api/replay/{rid}/rewind"
    target = utc(3, 10, 0)

    r = client.post(url, json={"unit": "to", "to": target, "timeframe": "M15"})
    assert r.status_code == 200
    assert r.json()["state"]["now_time"] == target + 900  # gewählte Kerze ist vollständig sichtbar
    last = client.get(f"/api/replay/{rid}/candles", params={"timeframe": "M15", "count": 2}).json()["candles"][-1]
    assert last["time"] == target and last["closed"]

    later = client.post(url, json={"unit": "to", "to": utc(3, 11, 0), "timeframe": "M15"})
    assert later.status_code == 422 and "vor dem aktuellen" in later.json()["message"]
    early = client.post(url, json={"unit": "to", "to": utc(3, 8, 0), "timeframe": "M15"})
    assert early.status_code == 422 and "Startpunkt" in early.json()["message"]
    assert client.post(url, json={"unit": "to", "timeframe": "M15"}).status_code == 422


def test_api_jump_to_candle_not_before_last_trade(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    client.post(f"/api/replay/{rid}/step", json={"steps": 30, "timeframe": "M1"})
    client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1})
    client.post(f"/api/replay/{rid}/step", json={"steps": 30, "timeframe": "M1"})
    r = client.post(f"/api/replay/{rid}/rewind", json={"unit": "to", "to": utc(3, 9, 10), "timeframe": "M1"})
    assert r.status_code == 422 and "Trade" in r.json()["message"]


def test_api_resume_saved_run_and_update_on_save(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1})
    client.post(f"/api/replay/{rid}/step", json={"steps": 20, "timeframe": "M1"})
    saved = client.post(f"/api/replay/{rid}/save", json={"name": "Lauf"}).json()  # schließt offene Position
    sid = saved["id"]

    st = client.post(f"/api/backtests/{sid}/resume")
    assert st.status_code == 201
    s = st.json()
    assert s["run_id"] == sid and s["now_time"] == saved["end_time"] and s["start_time"] == saved["start_time"]
    assert s["trades_count"] == 1 and s["positions"] == [] and s["id"] != rid

    # weiterspielen, neuen Trade eröffnen, erneut speichern -> derselbe Eintrag wird aktualisiert
    client.post(f"/api/replay/{s['id']}/step", json={"steps": 10, "timeframe": "M1"})
    new = client.post(f"/api/replay/{s['id']}/positions", json={"side": "short", "lots": 1}).json()
    assert new["id"] != saved["trades"][0]["id"]
    again = client.post(f"/api/replay/{s['id']}/save", json={"name": "Lauf 2"})
    assert again.status_code == 201 and again.json()["id"] == sid
    assert len(again.json()["trades"]) == 2 and again.json()["end_time"] > saved["end_time"]
    assert [x["name"] for x in client.get("/api/backtests").json()] == ["Lauf 2"]
    assert client.post("/api/backtests/9999/resume").status_code == 404


def test_api_step_reports_pause_events(client, monkeypatch):
    from app.indicators.base import IndicatorResult, Marker
    from app.services.indicators import IndicatorService

    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    now = client.get(f"/api/replay/{rid}").json()["now_time"]

    async def fake(self, indicator_id, symbol, timeframe, count, params=None, source=None):
        return IndicatorResult(indicator_id=indicator_id, params={}, markers=[
            Marker(time=now, kind="info", text="x", pause=True), Marker(time=now + 60, kind="info", text="y")])

    monkeypatch.setattr(IndicatorService, "compute", fake)
    r = client.post(f"/api/replay/{rid}/step", json={"steps": 3, "timeframe": "M1", "watch": [{"id": "smc_scaler"}]}).json()
    assert [(p["time"], p["text"]) for p in r["pauses"]] == [(now, "x")]
    assert client.post(f"/api/replay/{rid}/step", json={"steps": 1}).json()["pauses"] == []


def test_api_delete_trade_active_and_saved(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    for _ in range(2):
        pid = client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1}).json()["id"]
        client.post(f"/api/replay/{rid}/step", json={"steps": 3, "timeframe": "M1"})
        client.post(f"/api/replay/{rid}/positions/{pid}/close")
    tr = client.get(f"/api/replay/{rid}/trades").json()
    assert len(tr["trades"]) == 2
    tid = tr["trades"][0]["id"]
    after = client.delete(f"/api/replay/{rid}/trades/{tid}").json()
    assert len(after["trades"]) == 1 and after["stats"]["trades"] == 1
    assert client.delete(f"/api/replay/{rid}/trades/{tid}").status_code == 404

    sid = client.post(f"/api/replay/{rid}/save", json={"name": "x"}).json()["id"]
    keep = client.get(f"/api/backtests/{sid}").json()["trades"][0]["id"]
    d = client.delete(f"/api/backtests/{sid}/trades/{keep}")
    assert d.status_code == 200 and d.json()["trades"] == [] and d.json()["stats"]["trades"] == 0
    assert client.delete(f"/api/backtests/{sid}/trades/{keep}").status_code == 404


def test_usage_heartbeat_summary_and_run_time(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    hb = lambda **k: client.post("/api/usage/heartbeat", json={"day": "2026-12-11", **k})  # noqa: E731
    assert hb(seconds=30, mode="chart").status_code == 204
    assert hb(seconds=60, mode="backtest", replay_id=rid).status_code == 204
    assert hb(seconds=45, mode="backtest", replay_id=rid).status_code == 204
    assert client.post("/api/usage/heartbeat", json={"day": "kaputt", "seconds": 5, "mode": "chart"}).status_code == 422
    s = client.get("/api/usage/summary", params={"today": "2026-12-12"}).json()
    assert (s["total_chart"], s["total_backtest"]) == (30, 105)
    assert len(s["days"]) == 7 and s["days"][-1]["day"] == "2026-12-12" and s["days"][-2] == {"day": "2026-12-11", "chart": 30, "backtest": 105}

    client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1})
    sid = client.post(f"/api/replay/{rid}/save", json={"name": "t"}).json()
    assert sid["seconds"] == 105
    assert client.get("/api/backtests").json()[0]["seconds"] == 105
    st = client.post(f"/api/backtests/{sid['id']}/resume").json()
    hb(seconds=20, mode="backtest", replay_id=st["id"])
    again = client.post(f"/api/replay/{st['id']}/save", json={"name": "t"}).json()
    assert again["seconds"] == 125


def test_resume_keeps_candles_between_start_and_end(client):
    rid = client.post("/api/replay", json={"symbol": "EURUSD", "start": utc(3, 9, 0)}).json()["id"]
    client.post(f"/api/replay/{rid}/positions", json={"side": "long", "lots": 1})
    client.post(f"/api/replay/{rid}/step", json={"steps": 40, "timeframe": "M1"})
    saved = client.post(f"/api/replay/{rid}/save", json={"name": "x"}).json()
    before = client.get(f"/api/replay/{rid}/candles", params={"timeframe": "M1", "count": 80}).json()["candles"]
    st = client.post(f"/api/backtests/{saved['id']}/resume").json()
    after = client.get(f"/api/replay/{st['id']}/candles", params={"timeframe": "M1", "count": 80}).json()["candles"]
    assert [c["time"] for c in after] == [c["time"] for c in before]  # lückenlos, identisch zur Originalsitzung
    assert st["now_time"] == saved["end_time"] and st["start_time"] == saved["start_time"]


def test_history_status_endpoint_reports_loading(client, provider):
    assert client.get("/api/replay/history-status").json()["loading"] is False
    provider.history_loading = {"symbol": "EURUSD", "since": time.time() - 3, "max_s": 25.0}
    body = client.get("/api/replay/history-status").json()
    assert body["loading"] is True and body["symbol"] == "EURUSD" and body["max_s"] == 25.0 and body["elapsed_s"] >= 3
    provider.history_loading = None
    assert client.get("/api/replay/history-status").json()["loading"] is False
