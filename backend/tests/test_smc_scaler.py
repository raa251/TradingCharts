"""Tests für das Plugin user_indicators/smc_scaler.py (Port des Pine-Indikators)."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.indicators.base import Indicator, IndicatorContext
from app.indicators.registry import IndicatorRegistry
from app.models import Candle, Timeframe

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "user_indicators"
MIN = 60


def utc(hour: int) -> int:
    return int(datetime(2024, 1, 2, hour, 0, tzinfo=timezone.utc).timestamp())


def mk(t: int, o: float, h: float, l: float, c: float, closed: bool = True) -> Candle:
    return Candle(time=t, open=o, high=h, low=l, close=c, volume=1, closed=closed)


@pytest.fixture(scope="module")
def indicator() -> Indicator:
    registry = IndicatorRegistry(plugin_dir=str(PLUGIN_DIR))
    registry.reload_plugins()
    assert registry.issues == []
    return registry.get("smc_scaler")


def htf_candles(t0: int) -> list[Candle]:
    """Drei M15-Kerzen mit bullischem FVG: Zone 101 .. 104 (High der ersten <= Low der dritten)."""
    return [
        mk(t0, 100, 101, 99, 100.5),
        mk(t0 + 15 * MIN, 101, 107, 100.5, 106),  # bullische Mitte
        mk(t0 + 30 * MIN, 106, 109, 104, 108),
    ]


def long_scenario(t0: int) -> list[Candle]:
    """M1-Kerzen: Zone entsteht bei Minute 44, Touch bei 54 (+ bärischer 1m-FVG), IFVG-Touch bei 56, Inversion bei 57."""
    rows: dict[int, tuple[float, float, float, float]] = {}
    for m in range(0, 60):
        rows[m] = (110, 110.5, 109.5, 110)
    rows[52] = (109.5, 109.6, 105.5, 106)  # Impuls nach unten
    rows[53] = (106.5, 107, 105, 105.2)  # rechte Kerze des bärischen FVG: 109.5 .. 107
    rows[54] = (105, 105.5, 103, 103.5)  # berührt die HTF-Zone (Low 103 <= 104)
    rows[55] = (104, 105, 103, 104.5)  # kein neuer FVG
    rows[56] = (104.5, 108, 104, 106)  # läuft in den IFVG (High 108 >= 107)
    rows[57] = (106, 111, 106, 110.5)  # Close über 109.5 -> invertiert
    return [mk(t0 + m * MIN, *rows[m]) for m in range(0, 60)]


def run(indicator: Indicator, candles, tf: Timeframe, mtf=None, **params):
    ctx = IndicatorContext("EURUSD", tf, candles, indicator.resolve_params(params), mtf or {})
    return indicator.compute(ctx)


def test_extra_timeframes(indicator: Indicator):
    params = indicator.resolve_params({})
    assert indicator.extra_timeframes(Timeframe.M1, params) == [Timeframe.M15]
    assert indicator.extra_timeframes(Timeframe.M5, params) == [Timeframe.M15, Timeframe.M1]
    assert indicator.extra_timeframes(Timeframe.M15, params) == [Timeframe.M1]
    assert indicator.extra_timeframes(Timeframe.H1, params) == []


def test_long_setup_found_touched_inversed(indicator: Indicator):
    t0 = utc(10)
    res = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")

    assert [(m.time, m.kind, m.text) for m in res.markers] == [
        (t0 + 54 * MIN, "buy", "LONG IFVG found"),
        (t0 + 56 * MIN, "buy", "LONG IFVG touched"),
        (t0 + 57 * MIN, "buy", "LONG IFVG inversed"),
    ]
    assert res.markers[1].price == 109.5  # Oberkante des IFVG

    htf_zone = next(z for z in res.zones if z.kind == "fvg_bull")
    assert (htf_zone.price_bottom, htf_zone.price_top) == (101, 104)
    assert htf_zone.time_from == t0
    assert htf_zone.time_to == t0 + 55 * MIN  # beim Touch (Close der Berührungskerze) beendet

    ifvg = next(z for z in res.zones if z.kind == "ifvg")
    assert (ifvg.price_bottom, ifvg.price_top) == (107, 109.5)
    assert ifvg.time_from == t0 + 50 * MIN  # eine Kerze vor der linken FVG-Kerze
    assert ifvg.time_to == t0 + 56 * MIN  # keine Fortschreibung auf der Inversionskerze


def test_outside_session_marks_info_only(indicator: Indicator):
    """Außerhalb der Session bleibt das Ereignis im Chart sichtbar, aber ohne Buy/Sell (kein Alarm)."""
    t0 = utc(22)
    res = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")
    assert [m.kind for m in res.markers] == ["info", "info", "info"]
    assert [m.text for m in res.markers][0] == "LONG IFVG found"


def test_event_flags_disable_markers(indicator: Indicator):
    t0 = utc(10)
    res = run(
        indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)},
        session_tz="UTC", alert_found=False, alert_touch=False,
    )
    assert [m.text for m in res.markers] == ["LONG IFVG inversed"]


def test_htf_zone_invalidated_by_close(indicator: Indicator):
    """Ein 1m-Close unter der Long-Zone macht sie ungültig, danach gibt es keinen Touch und kein Setup."""
    t0 = utc(10)
    candles = long_scenario(t0)
    candles[48] = mk(t0 + 48 * MIN, 110, 110.5, 100, 100.5)  # Close 100.5 <= Bottom 101
    res = run(indicator, candles, Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")
    assert res.markers == []
    zone = next(z for z in res.zones if z.kind == "fvg_bull")
    assert zone.time_to == t0 + 49 * MIN


def test_creation_candle_cannot_touch_own_zone(indicator: Indicator):
    t0 = utc(10)
    candles = long_scenario(t0)
    candles[44] = mk(t0 + 44 * MIN, 110, 110.5, 103, 110)  # Entstehungskerze reicht in die Zone
    res = run(indicator, candles, Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")
    zone = next(z for z in res.zones if z.kind == "fvg_bull")
    assert zone.time_to == t0 + 55 * MIN  # erst die Kerze bei Minute 54 holt sie ab, nicht die Entstehungskerze (44)
    assert [m.text for m in res.markers][0] == "LONG IFVG found"


def test_running_candle_is_ignored(indicator: Indicator):
    t0 = utc(10)
    candles = long_scenario(t0)[:58]  # bis einschließlich Minute 57 (Inversionskerze)
    candles[-1] = mk(candles[-1].time, 106, 111, 106, 110.5, closed=False)  # läuft noch
    res = run(indicator, candles, Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")
    assert [m.text for m in res.markers] == ["LONG IFVG found", "LONG IFVG touched"]

    candles[-1] = mk(candles[-1].time, 106, 111, 106, 110.5, closed=True)  # jetzt geschlossen
    res = run(indicator, candles, Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC")
    assert res.markers[-1].text == "LONG IFVG inversed"


def test_chart_timeframe_larger_than_htf_is_empty(indicator: Indicator):
    t0 = utc(10)
    h1 = [mk(t0, 1, 2, 0, 1)]
    res = run(indicator, h1, Timeframe.H1, {}, session_tz="UTC")
    assert res.markers == [] and res.zones == []


def test_m5_chart_shows_zones_but_no_ifvg_markers(indicator: Indicator):
    t0 = utc(10)
    m1 = long_scenario(t0)
    m5 = []
    for k in range(0, 12):
        chunk = m1[k * 5 : k * 5 + 5]
        m5.append(mk(chunk[0].time, chunk[0].open, max(c.high for c in chunk), min(c.low for c in chunk), chunk[-1].close))
    res = run(indicator, m5, Timeframe.M5, {Timeframe.M15: htf_candles(t0), Timeframe.M1: m1}, session_tz="UTC")
    assert res.markers == []
    kinds = [z.kind for z in res.zones]
    assert kinds == ["fvg_bull"]
    # Touch wird mit der exakten 1m-Kerze bestimmt (Minute 54 -> Close 55)
    assert res.zones[0].time_to == t0 + 55 * MIN


def test_short_setup_mirrors_long(indicator: Indicator):
    """Spiegelbild: Preise an 200 gespiegelt ergibt ein SHORT-Setup mit sell-Markern."""

    def mirror(c: Candle) -> Candle:
        return mk(c.time, 200 - c.open, 200 - c.low, 200 - c.high, 200 - c.close)

    t0 = utc(10)
    htf = [mirror(c) for c in htf_candles(t0)]
    m1 = [mirror(c) for c in long_scenario(t0)]
    res = run(indicator, m1, Timeframe.M1, {Timeframe.M15: htf}, session_tz="UTC")
    assert [(m.kind, m.text) for m in res.markers] == [
        ("sell", "SHORT IFVG found"),
        ("sell", "SHORT IFVG touched"),
        ("sell", "SHORT IFVG inversed"),
    ]
    assert any(z.kind == "fvg_bear" for z in res.zones)


def test_pause_markers_default_on_inversed_and_custom_colors(indicator: Indicator):
    t0 = utc(10)
    res = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC",
              color_fvg_bull="#112233", color_ifvg="#445566")
    assert [(m.text, m.pause) for m in res.markers] == [
        ("LONG IFVG found", False), ("LONG IFVG touched", False), ("LONG IFVG inversed", True)]
    assert next(z for z in res.zones if z.kind == "fvg_bull").color == "#112233"
    assert next(z for z in res.zones if z.kind == "ifvg").color == "#445566"


def test_pause_works_with_alert_off_and_invalid_color_rejected(indicator: Indicator):
    t0 = utc(10)
    res = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC",
              alert_inversed=False, pause_touch=True)
    by = {m.text: m for m in res.markers}
    assert by["LONG IFVG inversed"].pause and by["LONG IFVG inversed"].kind == "info"
    assert by["LONG IFVG touched"].pause
    with pytest.raises(ValueError):
        indicator.resolve_params({"color_ifvg": "rot"})


def test_pause_not_triggered_outside_session_hours(indicator: Indicator):
    t0 = utc(10)  # Szenario um 10 Uhr UTC
    res = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC",
              session_start=12, session_end=20)
    assert res.markers and not any(m.pause for m in res.markers)


def test_markers_outside_session_are_silent(indicator: Indicator):
    t0 = utc(10)
    inside = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC", session_start=6, session_end=20)
    outside = run(indicator, long_scenario(t0), Timeframe.M1, {Timeframe.M15: htf_candles(t0)}, session_tz="UTC", session_start=12, session_end=20)
    assert inside.markers and not any(m.silent for m in inside.markers)
    assert outside.markers and all(m.silent and m.kind == "info" for m in outside.markers)
