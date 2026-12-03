from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

from app.indicators.base import Indicator, IndicatorContext, IndicatorMeta, IndicatorResult
from app.indicators.builtin import (
    EmaIndicator,
    FairValueGapIndicator,
    HtfEmaIndicator,
    MaCrossIndicator,
    RsiIndicator,
)
from app.indicators.calc import ema, rsi, sma
from app.indicators.mtf import align_htf, htf_count_needed
from app.indicators.registry import IndicatorRegistry, default_registry
from app.main import create_app
from app.models import Candle, Timeframe
from app.services.indicators import IndicatorService
from app.services.market import MarketService
from tests.fake_provider import FakeProvider, make_candles
from tests.helpers import make_settings

H = 3600
T0 = 20 * H  # beliebiger, auf Stunden ausgerichteter Startpunkt


def mk(time: int, o: float, h: float, l: float, c: float, closed: bool = True) -> Candle:
    return Candle(time=time, open=o, high=h, low=l, close=c, volume=1, closed=closed)


def flat(times, price: float = 10.0) -> list[Candle]:
    return [mk(t, price, price, price, price) for t in times]


def ctx_for(ind: Indicator, candles, tf: Timeframe, mtf=None, **params) -> IndicatorContext:
    return IndicatorContext("EURUSD", tf, candles, ind.resolve_params(params), mtf or {})


# -- calc -----------------------------------------------------------------------------


def test_sma_ema_rsi_values():
    assert sma([1, 2, 3, 4], 2) == [None, 1.5, 2.5, 3.5]
    assert ema([1, 2, 3, 4, 5], 3) == [None, None, 2, 3, 4]
    assert rsi([1, 2, 3, 4], 2)[-1] == 100.0
    assert rsi([4, 3, 2, 1], 2)[-1] == 0.0
    assert rsi([5, 5, 5, 5], 2)[-1] == 50.0
    assert rsi([1, 2], 14) == [None, None]  # zu wenig Daten


# -- Multi-Timeframe: kein Lookahead ----------------------------------------------------


def test_align_htf_uses_only_closed_htf_candles():
    base = flat([T0 + 300 * k for k in range(14)])  # M5, 20:00 .. 21:05
    htf = flat([T0 - H, T0, T0 + H])  # H1: 19:00, 20:00, 21:00
    aligned = align_htf(base, Timeframe.M5, htf, Timeframe.H1)
    assert aligned[0].time == T0 - H  # 19:00-Kerze schloss um 20:00 <= 20:05
    assert aligned[10].time == T0 - H  # 20:50 (bekannt 20:55): 20:00-Kerze noch offen
    assert aligned[11].time == T0  # 20:55 schließt um 21:00 -> 20:00-Kerze abgeschlossen
    assert aligned[12].time == T0 and aligned[13].time == T0


def test_align_htf_is_none_before_first_closed_candle():
    base = flat([T0 - H + 300 * k for k in range(3)])
    assert align_htf(base, Timeframe.M5, flat([T0 - H]), Timeframe.H1) == [None, None, None]


def test_htf_count_needed():
    assert htf_count_needed(1500, Timeframe.M5, Timeframe.H1) == 125 + 60
    assert htf_count_needed(1500, Timeframe.M1, Timeframe.D1, cap=5000) == 2 + 60
    assert htf_count_needed(5000, Timeframe.M1, Timeframe.M5, cap=100) == 100


# -- Built-ins --------------------------------------------------------------------------


def test_htf_ema_is_a_step_line_without_lookahead():
    ind = HtfEmaIndicator()
    htf = [mk(T0 + i * H, c, c, c, c) for i, c in enumerate([10, 20, 30, 40])]  # H1-Closes
    base = flat([T0 + 3 * H + 300 * k for k in range(12)])  # M5 in der 4. Stunde
    base += flat([T0 + 300 * k for k in range(12)])
    base.sort(key=lambda c: c.time)
    result = ind.compute(ctx_for(ind, base, Timeframe.M5, {Timeframe.H1: htf}, timeframe="H1", period=2))
    line = result.series[0]
    assert line.style == "step"
    values = {p.time: p.value for p in line.points}
    assert T0 not in values  # noch keine abgeschlossene HTF-EMA
    assert values[T0 + 3 * H] == pytest.approx(25)  # EMA der um 23:00 geschlossenen 3. Kerze
    assert values[T0 + 3 * H + 55 * 60] == pytest.approx(35)  # 4. Kerze schließt um 24:00 = Ende dieser Basiskerze


def closes_to_candles(closes, start=T0, step=300):
    return [mk(start + i * step, c, c, c, c) for i, c in enumerate(closes)]


def test_ma_cross_signals_and_htf_filter():
    closes = [10] * 6 + [5] * 4 + [15] * 6
    base = closes_to_candles(closes)
    ind = MaCrossIndicator()
    fast, slow = ema(closes, 2), ema(closes, 4)
    expected_sell = [i for i in range(1, len(closes)) if None not in (fast[i], slow[i], fast[i-1], slow[i-1]) and fast[i-1] >= slow[i-1] and fast[i] < slow[i]]
    expected_buy = [i for i in range(1, len(closes)) if None not in (fast[i], slow[i], fast[i-1], slow[i-1]) and fast[i-1] <= slow[i-1] and fast[i] > slow[i]]
    assert expected_sell and expected_buy

    result = ind.compute(ctx_for(ind, base, Timeframe.M5, fast=2, slow=4))
    assert [m.time for m in result.markers if m.kind == "sell"] == [base[i].time for i in expected_sell]
    assert [m.time for m in result.markers if m.kind == "buy"] == [base[i].time for i in expected_buy]

    # HTF im Abwärtstrend (Close unter EMA): Buy wird unterdrückt, Sell bleibt
    down = [mk(T0 - 70 * H + i * H, 200 - i, 200 - i, 200 - i, 200 - i) for i in range(72)]
    filtered = ind.compute(
        ctx_for(ind, base, Timeframe.M5, {Timeframe.H1: down}, fast=2, slow=4, use_htf=True, htf="H1", htf_period=5)
    )
    assert [m.kind for m in filtered.markers] == ["sell"]


def test_ma_cross_ignores_running_candle():
    closes = [10] * 6 + [5] * 4 + [15] * 6
    base = closes_to_candles(closes)
    base[-1] = base[-1].model_copy(update={"closed": False})
    ind = MaCrossIndicator()
    full = ind.compute(ctx_for(ind, closes_to_candles(closes), Timeframe.M5, fast=2, slow=4)).markers
    running = ind.compute(ctx_for(ind, base, Timeframe.M5, fast=2, slow=4)).markers
    assert all(m.time != base[-1].time for m in running)
    assert len(running) <= len(full)


def test_ma_cross_param_validation():
    with pytest.raises(ValueError, match="kleiner"):
        MaCrossIndicator().resolve_params({"fast": 10, "slow": 5})
    with pytest.raises(ValueError, match="ungültigen Wert"):
        MaCrossIndicator().resolve_params({"htf": "W1"})
    with pytest.raises(ValueError, match=">="):
        EmaIndicator().resolve_params({"period": 0})


def test_rsi_in_own_panel():
    ind = RsiIndicator()
    assert ind.meta.overlay is False
    result = ind.compute(ctx_for(ind, closes_to_candles(range(1, 40)), Timeframe.M5, period=14))
    assert result.series[0].points[-1].value == 100.0


def fvg_candles():
    t = [T0 + 300 * i for i in range(8)]
    return [
        mk(t[0], 9, 10, 8, 9.5),
        mk(t[1], 10, 14, 9, 13),
        mk(t[2], 13, 15, 12, 14),  # low 12 > high(c0) 10 -> bullische Lücke 10..12
        mk(t[3], 14, 15, 13, 14),
        mk(t[4], 14, 15, 13, 14),
        mk(t[5], 14, 14, 8, 9),  # schließt unter 10 -> Lücke aufgelöst
        mk(t[6], 9, 9, 8, 8.5),
        mk(t[7], 8.5, 9, 8, 8.8, closed=False),
    ]


def test_fvg_on_chart_timeframe_with_mitigation():
    ind = FairValueGapIndicator()
    candles = fvg_candles()
    result = ind.compute(ctx_for(ind, candles, Timeframe.M5, use_htf=False))
    # Die bullische Lücke 10..12 wird aufgelöst; der Absturz danach bildet eine bärische Lücke (9..13), die offen bleibt.
    assert [z.kind for z in result.zones] == ["fvg_bull", "fvg_bear"]
    bull, bear = result.zones
    assert (bull.price_bottom, bull.price_top) == (10, 12)
    assert bull.time_from == candles[1].time and bull.time_to == candles[5].time
    assert (bear.price_bottom, bear.price_top, bear.time_to) == (9, 13, None)  # laufende Kerze 7 zählt nicht
    assert [m.time for m in result.markers] == [candles[2].time, candles[6].time]
    assert all(m.kind == "info" for m in result.markers)


def test_fvg_bearish_and_min_size():
    t = [T0 + 300 * i for i in range(5)]
    candles = [mk(t[0], 20, 21, 19, 20), mk(t[1], 19, 19, 14, 15), mk(t[2], 15, 17, 14, 16), mk(t[3], 16, 17, 15, 16), mk(t[4], 16, 17, 15, 16)]
    ind = FairValueGapIndicator()
    zone = ind.compute(ctx_for(ind, candles, Timeframe.M5, use_htf=False)).zones[0]
    assert (zone.kind, zone.price_bottom, zone.price_top) == ("fvg_bear", 17, 19)
    assert ind.compute(ctx_for(ind, candles, Timeframe.M5, use_htf=False, min_size_pct=50)).zones == []


def test_fvg_from_higher_timeframe_is_mapped_onto_base_chart():
    m15 = [
        mk(T0, 9, 10, 8, 9.5),
        mk(T0 + 900, 10, 14, 9, 13),
        mk(T0 + 1800, 13, 15, 12, 14),  # Lücke 10..12, bekannt ab T0 + 2700
    ]
    base = flat([T0 + 300 * i for i in range(12)], 13.0)  # M5 bis T0 + 3300
    ind = FairValueGapIndicator()
    result = ind.compute(ctx_for(ind, base, Timeframe.M5, {Timeframe.M15: m15}, use_htf=True, htf="M15"))
    zone = result.zones[0]
    assert zone.label == "FVG↑ M15" and zone.time_from == T0 + 900
    # Marker auf der M5-Kerze, die gleichzeitig mit der dritten M15-Kerze schließt (Öffnung T0 + 2700 - 300)
    assert result.markers[0].time == T0 + 2400

    # Basischart endet vor dem Schluss der dritten HTF-Kerze -> Lücke noch nicht bekannt
    early = ind.compute(ctx_for(ind, base[:6], Timeframe.M5, {Timeframe.M15: m15}, use_htf=True, htf="M15"))
    assert early.zones == [] and early.markers == []


# -- Registry & Plugins --------------------------------------------------------------------

GOOD = '''
from app.indicators.base import Indicator, IndicatorContext, IndicatorMeta, IndicatorResult
class MyGood(Indicator):
    meta = IndicatorMeta(id="my_good", name="Good", description="v1")
    def compute(self, ctx): return IndicatorResult(indicator_id="my_good")
'''
DECLARED = '''
from app.indicators.base import Indicator, IndicatorMeta, IndicatorResult
class _Impl(Indicator):
    def __init__(self, i): self.meta = IndicatorMeta(id=f"decl_{i}", name=f"Decl {i}")
    def compute(self, ctx): return IndicatorResult(indicator_id=self.meta.id)
INDICATORS = [_Impl(1), _Impl(2)]
'''
DUPLICATE = GOOD.replace("my_good", "sma")


def test_plugin_loader_loads_good_and_reports_bad(tmp_path):
    (tmp_path / "good.py").write_text(GOOD)
    (tmp_path / "declared.py").write_text(DECLARED)
    (tmp_path / "broken.py").write_text("def oops(:\n")
    (tmp_path / "dup.py").write_text(DUPLICATE)
    (tmp_path / "empty.py").write_text("x = 1\n")
    (tmp_path / "raises.py").write_text("raise RuntimeError('kaputt')\n")
    (tmp_path / "_template.py").write_text(GOOD.replace("my_good", "never_loaded"))

    registry = default_registry(str(tmp_path))
    ids = {m.id: m.source for m in registry.list()}
    assert ids["my_good"] == "plugin" and ids["decl_1"] == "plugin" and ids["decl_2"] == "plugin"
    assert ids["sma"] == "builtin"  # Plugin darf Built-in nicht überschreiben
    assert "never_loaded" not in ids
    problems = {i.file: i.message for i in registry.issues}
    assert set(problems) == {"broken.py", "dup.py", "empty.py", "raises.py"}
    assert "bereits registriert" in problems["dup.py"] and "kaputt" in problems["raises.py"]


def test_plugin_reload_picks_up_changes(tmp_path):
    file = tmp_path / "good.py"
    file.write_text(GOOD)
    registry = default_registry(str(tmp_path))
    assert registry.get("my_good").meta.description == "v1"

    file.write_text(GOOD.replace('description="v1"', 'description="v2"'))
    registry.reload_plugins()
    assert registry.get("my_good").meta.description == "v2"

    file.unlink()
    registry.reload_plugins()
    with pytest.raises(KeyError):
        registry.get("my_good")
    assert registry.get("sma")  # Built-ins bleiben


def test_registry_validates_ids():
    class Bad(Indicator):
        meta = IndicatorMeta(id="Bad-ID", name="x")

        def compute(self, ctx):
            return IndicatorResult(indicator_id="x")

    with pytest.raises(ValueError, match="Ungültige"):
        IndicatorRegistry().register(Bad())


def test_repo_template_is_valid_when_copied(tmp_path):
    import shutil
    from pathlib import Path

    template = Path(__file__).resolve().parent.parent / "user_indicators" / "_template.py"
    shutil.copy(template, tmp_path / "mein.py")
    registry = default_registry(str(tmp_path))
    assert registry.issues == []
    ind = registry.get("mein_indikator")
    candles = closes_to_candles([10] * 5 + [9] * 5 + [11] * 5)
    htf = [mk(T0 - 30 * H + i * H, 100 + i, 100 + i, 100 + i, 100 + i) for i in range(40)]
    result = ind.compute(ctx_for(ind, candles, Timeframe.M5, {Timeframe.H1: htf}))
    assert result.series and result.indicator_id == "mein_indikator"


# -- Service ---------------------------------------------------------------------------------


@pytest.fixture
async def service():
    provider = FakeProvider()
    provider.tf_candles = {
        Timeframe.M5: make_candles(300, Timeframe.M5, T0 + 20 * H),
        Timeframe.H1: make_candles(100, Timeframe.H1, T0 + 20 * H),
    }
    market = MarketService(provider)
    await market.start()
    yield IndicatorService(market, default_registry(None)), provider
    await market.stop()


async def test_service_fetches_base_and_extra_timeframes_in_parallel(service):
    svc, provider = service
    result = await svc.compute("htf_ema", "EURUSD", Timeframe.M5, 200, {"timeframe": "H1", "period": 10})
    assert result.series[0].style == "step" and result.series[0].points
    requested = {(tf, n) for _, tf, n, _ in provider.requests}
    assert requested == {(Timeframe.M5, 200), (Timeframe.H1, htf_count_needed(200, Timeframe.M5, Timeframe.H1))}


async def test_service_skips_extra_fetch_when_not_needed_or_same_timeframe(service):
    svc, provider = service
    await svc.compute("sma", "EURUSD", Timeframe.M5, 100, {"period": 5})
    assert len(provider.requests) == 1
    provider.requests.clear()
    await svc.compute("htf_ema", "EURUSD", Timeframe.M5, 100, {"timeframe": "M5", "period": 5})  # HTF == Chart
    assert len(provider.requests) == 1


async def test_service_errors(service):
    from app.services.indicators import IndicatorError, IndicatorNotFound, InvalidIndicatorParams

    svc, _ = service
    with pytest.raises(IndicatorNotFound):
        await svc.compute("nope", "EURUSD", Timeframe.M5, 10)
    with pytest.raises(InvalidIndicatorParams):
        await svc.compute("ema", "EURUSD", Timeframe.M5, 10, {"period": -1})

    class Crash(Indicator):
        meta = IndicatorMeta(id="crash", name="Crash")

        def compute(self, ctx):
            raise ZeroDivisionError("boom")

    svc.registry.register(Crash())
    with pytest.raises(IndicatorError, match="ZeroDivisionError"):
        await svc.compute("crash", "EURUSD", Timeframe.M5, 10)


async def test_slow_plugin_does_not_block_event_loop(service):
    import time

    svc, _ = service

    class Slow(Indicator):
        meta = IndicatorMeta(id="slow", name="Slow")

        def compute(self, ctx):
            time.sleep(0.3)
            return IndicatorResult(indicator_id="slow")

    svc.registry.register(Slow())
    ticks = 0

    async def heartbeat():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.02)
            ticks += 1

    task = asyncio.create_task(heartbeat())
    await svc.compute("slow", "EURUSD", Timeframe.M5, 10)
    task.cancel()
    assert ticks >= 8  # Event-Loop lief während der Berechnung weiter


# -- REST -------------------------------------------------------------------------------------


@pytest.fixture
def client():
    provider = FakeProvider()
    provider.tf_candles = {
        Timeframe.M5: make_candles(120, Timeframe.M5),
        Timeframe.H1: make_candles(80, Timeframe.H1),
    }
    with TestClient(create_app(provider=provider, settings=make_settings())) as c:
        c.provider = provider
        yield c


def test_multi_timeframe_candles(client):
    r = client.get("/api/market/candles/multi", params={"symbol": "EURUSD", "timeframes": "m5, H1,M5", "count": 30})
    body = r.json()
    assert r.status_code == 200 and list(body["candles"]) == ["M5", "H1"]
    assert len(body["candles"]["M5"]) == len(body["candles"]["H1"]) == 30
    assert body["candles"]["M5"][-1]["closed"] is False


def test_multi_timeframe_candles_validation(client):
    assert client.get("/api/market/candles/multi", params={"symbol": "EURUSD", "timeframes": "M5,W1"}).status_code == 422
    assert client.get("/api/market/candles/multi", params={"symbol": "EURUSD", "timeframes": " , "}).status_code == 422
    assert client.get("/api/market/candles/multi", params={"symbol": "NOPE", "timeframes": "M5"}).status_code == 404


def test_compute_multi_timeframe_indicator_via_api(client):
    r = client.post(
        "/api/indicators/htf_ema/compute",
        json={"symbol": "EURUSD", "timeframe": "M5", "count": 100, "params": {"timeframe": "H1", "period": 5}},
    )
    assert r.status_code == 200
    assert r.json()["params"] == {"timeframe": "H1", "period": 5}
    assert client.post("/api/indicators/htf_ema/compute", json={"symbol": "EURUSD", "timeframe": "M5", "params": {"timeframe": "W1"}}).status_code == 422
    assert client.post("/api/indicators/nope/compute", json={"symbol": "EURUSD"}).status_code == 404
    assert client.post("/api/indicators/sma/compute", json={"symbol": "NOPE", "timeframe": "M5"}).status_code == 404


def test_plugin_issues_and_reload_endpoints(tmp_path):
    (tmp_path / "good.py").write_text(GOOD)
    (tmp_path / "broken.py").write_text("def oops(:\n")
    settings = make_settings(indicators_dir=str(tmp_path))
    with TestClient(create_app(provider=FakeProvider(), settings=settings)) as c:
        assert [i["file"] for i in c.get("/api/indicators/issues").json()] == ["broken.py"]
        assert any(m["id"] == "my_good" and m["source"] == "plugin" for m in c.get("/api/indicators").json())

        (tmp_path / "broken.py").write_text(GOOD.replace("my_good", "fixed_one"))
        body = c.post("/api/indicators/reload").json()
        assert sorted(body["indicators"]) == ["fixed_one", "my_good"] and body["issues"] == []
