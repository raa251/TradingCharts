import pytest

from app.errors import InvalidOrder, PositionNotFound
from app.models import Candle
from app.services.trading import ContractSpec, Trader, spec_from
from app.models import SymbolInfo

SPEC = ContractSpec(digits=5, pip_size=0.0001, value_per_unit_lot=100_000.0, approximate=False)


def bar(t: int, o: float, h: float, l: float, c: float) -> Candle:
    return Candle(time=t, open=o, high=h, low=l, close=c, volume=1, closed=True)


def trader() -> Trader:
    return Trader(SPEC, 10_000.0)


def test_spec_from_symbol_info():
    s = spec_from(SymbolInfo(name="EURUSD", digits=5, point=0.00001, tick_size=0.00001, tick_value=1.0, currency_profit="USD"))
    assert s.pip_size == pytest.approx(0.0001) and s.value_per_unit_lot == pytest.approx(100_000) and not s.approximate
    assert spec_from(SymbolInfo(name="X", digits=2)).approximate  # ohne Tickwert: Näherung
    assert spec_from(None).approximate


def test_long_take_profit_pnl_and_pips():
    t = trader()
    p = t.open("long", 0.5, 1.1000, 1000, sl=1.0980, tp=1.1040)
    assert t.on_bar(bar(1000, 1.1, 1.2, 1.0, 1.1)) == []  # Eröffnungskerze zählt nicht
    closed = t.on_bar(bar(1060, 1.1, 1.1045, 1.0995, 1.103))
    assert len(closed) == 1 and closed[0].exit_reason == "tp" and closed[0].id == p.id
    assert closed[0].exit_price == pytest.approx(1.1040)
    assert closed[0].pnl == pytest.approx(200.0)  # 40 Pips * 0.5 Lot
    assert closed[0].pips == pytest.approx(40.0)
    assert closed[0].r_multiple == pytest.approx(2.0)  # Risiko 100
    assert t.positions == []


def test_short_stop_loss():
    t = trader()
    t.open("short", 1.0, 1.1000, 0, sl=1.1020, tp=1.0950)
    (c,) = t.on_bar(bar(60, 1.1, 1.1030, 1.0990, 1.1))
    assert c.exit_reason == "sl" and c.pnl == pytest.approx(-200.0) and c.r_multiple == pytest.approx(-1.0)


def test_stop_wins_when_both_levels_in_same_bar():
    t = trader()
    t.open("long", 1.0, 1.1, 0, sl=1.099, tp=1.101)
    (c,) = t.on_bar(bar(60, 1.1, 1.102, 1.098, 1.1))
    assert c.exit_reason == "sl"


def test_gap_fills_at_open():
    t = trader()
    t.open("long", 1.0, 1.1, 0, sl=1.099, tp=None)
    (c,) = t.on_bar(bar(60, 1.095, 1.096, 1.094, 1.095))  # öffnet unter dem Stopp
    assert c.exit_price == pytest.approx(1.095)


def test_modify_sl_tp_and_validation():
    t = trader()
    p = t.open("long", 1.0, 1.1, 0, sl=None, tp=None)
    t.modify(p.id, 1.1, set_sl=True, sl=1.095, set_tp=True, tp=1.11)
    assert (p.sl, p.tp) == (1.095, 1.11)
    t.modify(p.id, 1.1, set_sl=False, sl=None, set_tp=True, tp=None)  # Ziel entfernen, Stopp bleibt
    assert (p.sl, p.tp) == (1.095, None)
    with pytest.raises(InvalidOrder):
        t.modify(p.id, 1.1, set_sl=True, sl=1.105, set_tp=False, tp=None)  # Long-Stopp über dem Preis
    with pytest.raises(PositionNotFound):
        t.modify("nope", 1.1, set_sl=True, sl=1.0, set_tp=False, tp=None)


def test_open_validation():
    t = trader()
    with pytest.raises(InvalidOrder):
        t.open("short", 1.0, 1.1, 0, sl=1.09, tp=None)  # Short-Stopp unter dem Preis
    with pytest.raises(InvalidOrder):
        t.open("long", 0.001, 1.1, 0, sl=None, tp=None)  # unter Mindest-Lot
    with pytest.raises(InvalidOrder):
        t.open("long", 1.0, 1.1, 0, sl=float("nan"), tp=None)


def test_manual_close_mark_and_stats():
    t = trader()
    a = t.open("long", 1.0, 1.1000, 0, sl=1.0950, tp=None)
    t.mark(1.1020)
    assert t.positions[0].pnl == pytest.approx(200.0) and t.positions[0].pips == pytest.approx(20.0)
    t.close(a.id, 1.1020, 600)
    b = t.open("short", 1.0, 1.1020, 600, sl=1.1070, tp=None)
    t.close(b.id, 1.1050, 1200)  # -30 Pips
    s = t.stats()
    assert s.trades == 2 and s.wins == 1 and s.losses == 1 and s.win_rate == 0.5
    assert s.net_profit == pytest.approx(-100.0) and s.final_balance == pytest.approx(9900.0)
    assert s.profit_factor == pytest.approx(200 / 300)
    assert s.max_drawdown == pytest.approx(300.0)  # von 10200 auf 9900
    assert s.best_trade == pytest.approx(200.0) and s.worst_trade == pytest.approx(-300.0)
    assert s.total_pips == pytest.approx(-10.0)


def test_stats_empty():
    s = trader().stats()
    assert s.trades == 0 and s.win_rate is None and s.profit_factor is None and s.net_profit == 0
