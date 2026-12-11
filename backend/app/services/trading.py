"""Simulierter Handel im Backtest: Marktausführung zum Replay-Preis, SL/TP, Trade-Liste und Statistik.

Regeln (bewusst einfach und transparent, wie im MT5-Tester mit "1-Minuten-OHLC"):
- Ausführung nur direkt zum aktuellen Replay-Preis (Schlusskurs der letzten sichtbaren M1-Kerze). Keine Pending-Orders.
  Die Kerzen sind Bid-Preise; ein Spread wird nicht simuliert.
- SL und TP lassen sich jederzeit ändern oder entfernen. Sie müssen auf der richtigen Seite des aktuellen Preises liegen.
- SL/TP werden an den M1-Kerzen *nach* der Eröffnung geprüft. Berühren Stopp und Ziel dieselbe Kerze, gilt konservativ
  der Stopp (die Reihenfolge innerhalb einer Minute ist unbekannt). Eröffnet eine Kerze jenseits des Levels (Gap),
  wird zum Eröffnungskurs gefüllt.
- Gewinn/Verlust: Preisdifferenz * Wert je Preiseinheit und Lot (aus Tickwert/Ticksize des Brokers; sonst Näherung).
"""

from __future__ import annotations

import math
from typing import Literal, Optional

from pydantic import BaseModel

from app.errors import InvalidOrder, PositionNotFound
from app.models import Candle, SymbolInfo

Side = Literal["long", "short"]
MAX_POSITIONS = 20
MAX_TRADES = 5_000


class ContractSpec(BaseModel):
    digits: int = 5
    pip_size: float = 0.0001
    value_per_unit_lot: float = 100_000.0
    approximate: bool = True
    currency: str = "USD"
    volume_min: float = 0.01
    volume_step: float = 0.01
    volume_max: float = 1_000.0


def spec_from(info: Optional[SymbolInfo]) -> ContractSpec:
    """Kontraktdaten aus den Symbolinformationen; ohne Tickwert wird eine Näherung verwendet (`approximate`)."""
    if info is None:
        return ContractSpec()
    point = info.point if info.point and info.point > 0 else 10 ** -info.digits
    pip = point * 10 if info.digits in (3, 5) else point
    if info.tick_value and info.tick_size and info.tick_value > 0 and info.tick_size > 0:
        value, approx = info.tick_value / info.tick_size, False
    else:
        value, approx = (info.contract_size if info.contract_size and info.contract_size > 0 else 100_000.0), True
    return ContractSpec(
        digits=info.digits,
        pip_size=pip,
        value_per_unit_lot=value,
        approximate=approx,
        currency=info.currency_profit or "USD",
        volume_min=info.volume_min or 0.01,
        volume_step=info.volume_step or 0.01,
        volume_max=info.volume_max or 1_000.0,
    )


class Position(BaseModel):
    id: str
    side: Side
    lots: float
    entry_time: int
    entry_price: float
    sl: Optional[float] = None
    tp: Optional[float] = None
    # laufend aktualisiert (aktueller Replay-Preis)
    price: float = 0.0
    pnl: float = 0.0
    pips: float = 0.0


class Trade(BaseModel):
    id: str
    side: Side
    lots: float
    entry_time: int
    entry_price: float
    exit_time: int
    exit_price: float
    exit_reason: Literal["sl", "tp", "manual", "end"]
    sl: Optional[float] = None  # zuletzt gesetzter Stopp (zum Zeitpunkt des Schlusses)
    tp: Optional[float] = None
    pnl: float
    pips: float
    #: Ergebnis in Vielfachen des anfänglichen Risikos (nur wenn beim Einstieg ein Stopp gesetzt war)
    r_multiple: Optional[float] = None


class Stats(BaseModel):
    initial_balance: float
    final_balance: float
    currency: str
    trades: int
    wins: int
    losses: int
    win_rate: Optional[float] = None  # 0..1
    net_profit: float
    gross_profit: float
    gross_loss: float
    profit_factor: Optional[float] = None
    avg_win: Optional[float] = None
    avg_loss: Optional[float] = None
    expectancy: Optional[float] = None
    best_trade: Optional[float] = None
    worst_trade: Optional[float] = None
    avg_r: Optional[float] = None
    max_drawdown: float = 0.0  # absolut, positiv
    max_drawdown_pct: float = 0.0
    total_pips: float = 0.0
    approximate: bool = False


class _Open:
    def __init__(self, pos: Position, risk_money: Optional[float]) -> None:
        self.pos = pos
        self.risk_money = risk_money


class Trader:
    def __init__(self, spec: ContractSpec, initial_balance: float = 10_000.0) -> None:
        self.spec = spec
        self.initial_balance = initial_balance
        self._open: dict[str, _Open] = {}
        self.trades: list[Trade] = []
        self._seq = 0

    def delete_trade(self, trade_id: str) -> bool:
        """Abgeschlossenen Trade aus der Liste entfernen (Statistik wird neu berechnet)."""
        before = len(self.trades)
        self.trades = [t for t in self.trades if t.id != trade_id]
        return len(self.trades) != before

    def preload(self, trades: list[Trade], initial_balance: float) -> None:
        """Gespeicherte Trades übernehmen (Fortsetzen einer Sitzung); es sind keine Positionen offen."""
        self.initial_balance = initial_balance
        self.trades = list(trades)
        nums = [int(t.id[1:]) for t in trades if t.id[1:].isdigit()]
        self._seq = max(nums, default=0)
        self._open.clear()

    # -- Hilfen ---------------------------------------------------------------------------
    def _pnl(self, side: Side, lots: float, entry: float, exit_: float) -> tuple[float, float]:
        diff = (exit_ - entry) if side == "long" else (entry - exit_)
        return diff * self.spec.value_per_unit_lot * lots, diff / self.spec.pip_size

    def _round(self, price: float) -> float:
        return round(price, self.spec.digits)

    def _check_levels(self, side: Side, price: float, sl: Optional[float], tp: Optional[float]) -> None:
        for name, level in (("Stopp", sl), ("Ziel", tp)):
            if level is not None and (not math.isfinite(level) or level <= 0):
                raise InvalidOrder(f"{name}: ungültiger Preis")
        if side == "long":
            if sl is not None and sl >= price:
                raise InvalidOrder("Long: Der Stopp muss unter dem aktuellen Preis liegen")
            if tp is not None and tp <= price:
                raise InvalidOrder("Long: Das Ziel muss über dem aktuellen Preis liegen")
        else:
            if sl is not None and sl <= price:
                raise InvalidOrder("Short: Der Stopp muss über dem aktuellen Preis liegen")
            if tp is not None and tp >= price:
                raise InvalidOrder("Short: Das Ziel muss unter dem aktuellen Preis liegen")

    @property
    def positions(self) -> list[Position]:
        return [o.pos for o in self._open.values()]

    # -- Aktionen -------------------------------------------------------------------------
    def open(self, side: Side, lots: float, price: float, time: int, sl: Optional[float], tp: Optional[float]) -> Position:
        s = self.spec
        if not math.isfinite(lots) or lots < s.volume_min - 1e-12 or lots > s.volume_max + 1e-12:
            raise InvalidOrder(f"Lotsize außerhalb des erlaubten Bereichs ({s.volume_min} – {s.volume_max})")
        if len(self._open) >= MAX_POSITIONS:
            raise InvalidOrder(f"Höchstens {MAX_POSITIONS} gleichzeitige Positionen")
        sl = self._round(sl) if sl is not None else None
        tp = self._round(tp) if tp is not None else None
        self._check_levels(side, price, sl, tp)
        self._seq += 1
        pos = Position(id=f"p{self._seq}", side=side, lots=lots, entry_time=time, entry_price=price, sl=sl, tp=tp, price=price)
        risk = abs(price - sl) * s.value_per_unit_lot * lots if sl is not None else None
        self._open[pos.id] = _Open(pos, risk)
        return pos

    def modify(self, pid: str, price: float, *, set_sl: bool, sl: Optional[float], set_tp: bool, tp: Optional[float]) -> Position:
        entry = self._get(pid)
        pos = entry.pos
        new_sl = (self._round(sl) if sl is not None else None) if set_sl else pos.sl
        new_tp = (self._round(tp) if tp is not None else None) if set_tp else pos.tp
        self._check_levels(pos.side, price, new_sl if set_sl else None, new_tp if set_tp else None)
        pos.sl, pos.tp = new_sl, new_tp
        if entry.risk_money is None and new_sl is not None:
            entry.risk_money = abs(pos.entry_price - new_sl) * self.spec.value_per_unit_lot * pos.lots
        return pos

    def close(self, pid: str, price: float, time: int, reason: Literal["sl", "tp", "manual", "end"] = "manual") -> Trade:
        entry = self._open.pop(pid, None)
        if entry is None:
            raise PositionNotFound("Position nicht gefunden (bereits geschlossen?)")
        pos = entry.pos
        pnl, pips = self._pnl(pos.side, pos.lots, pos.entry_price, price)
        trade = Trade(
            id=pos.id, side=pos.side, lots=pos.lots, entry_time=pos.entry_time, entry_price=pos.entry_price,
            exit_time=time, exit_price=price, exit_reason=reason, sl=pos.sl, tp=pos.tp,
            pnl=pnl, pips=pips,
            r_multiple=(pnl / entry.risk_money) if entry.risk_money else None,
        )
        self.trades.append(trade)
        if len(self.trades) > MAX_TRADES:
            self.trades.pop(0)
        return trade

    def close_all(self, price: float, time: int, reason: Literal["sl", "tp", "manual", "end"] = "end") -> list[Trade]:
        return [self.close(pid, price, time, reason) for pid in list(self._open)]

    def _get(self, pid: str) -> _Open:
        entry = self._open.get(pid)
        if entry is None:
            raise PositionNotFound("Position nicht gefunden (bereits geschlossen?)")
        return entry

    def last_event_time(self) -> int:
        """Zeitpunkt des letzten Handelsvorgangs (Einstieg oder Ausstieg); 0 ohne Trades."""
        times = [t.exit_time for t in self.trades] + [o.pos.entry_time for o in self._open.values()]
        return max(times, default=0)

    # -- Replay-Takt ----------------------------------------------------------------------
    def on_bar(self, bar: Candle) -> list[Trade]:
        """Neue M1-Kerze: SL/TP prüfen (Stopp zuerst, Gap -> Eröffnungskurs)."""
        closed: list[Trade] = []
        for pid in list(self._open):
            pos = self._open[pid].pos
            if bar.time < pos.entry_time + 60:  # Kerze der Eröffnung selbst nicht prüfen
                continue
            hit: Optional[tuple[float, Literal["sl", "tp"]]] = None
            if pos.side == "long":
                if pos.sl is not None and bar.low <= pos.sl:
                    hit = (min(bar.open, pos.sl), "sl")
                elif pos.tp is not None and bar.high >= pos.tp:
                    hit = (max(bar.open, pos.tp), "tp")
            else:
                if pos.sl is not None and bar.high >= pos.sl:
                    hit = (max(bar.open, pos.sl), "sl")
                elif pos.tp is not None and bar.low <= pos.tp:
                    hit = (min(bar.open, pos.tp), "tp")
            if hit:
                closed.append(self.close(pid, hit[0], bar.time + 60, hit[1]))
        return closed

    def mark(self, price: float) -> list[Position]:
        for o in self._open.values():
            o.pos.price = price
            o.pos.pnl, o.pos.pips = self._pnl(o.pos.side, o.pos.lots, o.pos.entry_price, price)
        return self.positions

    # -- Statistik ------------------------------------------------------------------------
    def stats(self) -> Stats:
        return compute_stats(self.trades, self.initial_balance, self.spec.currency, self.spec.approximate)


def compute_stats(trades: list[Trade], initial_balance: float, currency: str, approximate: bool = False) -> Stats:
    t = trades
    wins = [x.pnl for x in t if x.pnl > 0]
    losses = [x.pnl for x in t if x.pnl < 0]
    net = sum(x.pnl for x in t)
    gp, gl = sum(wins), -sum(losses)
    equity = peak = initial_balance
    max_dd = max_dd_pct = 0.0
    for x in t:
        equity += x.pnl
        peak = max(peak, equity)
        dd = peak - equity
        if dd > max_dd:
            max_dd, max_dd_pct = dd, (dd / peak * 100 if peak > 0 else 0.0)
    rs = [x.r_multiple for x in t if x.r_multiple is not None]
    n = len(t)
    return Stats(
        initial_balance=initial_balance,
        final_balance=initial_balance + net,
        currency=currency,
        trades=n,
        wins=len(wins),
        losses=len(losses),
        win_rate=(len(wins) / n) if n else None,
        net_profit=net,
        gross_profit=gp,
        gross_loss=gl,
        profit_factor=(gp / gl) if gl > 0 else None,
        avg_win=(gp / len(wins)) if wins else None,
        avg_loss=(-gl / len(losses)) if losses else None,
        expectancy=(net / n) if n else None,
        best_trade=max((x.pnl for x in t), default=None),
        worst_trade=min((x.pnl for x in t), default=None),
        avg_r=(sum(rs) / len(rs)) if rs else None,
        max_drawdown=max_dd,
        max_drawdown_pct=max_dd_pct,
        total_pips=sum(x.pips for x in t),
        approximate=approximate,
    )
