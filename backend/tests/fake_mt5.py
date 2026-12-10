"""Minimaler Fake des MetaTrader5-Moduls für Tests (nur die lesend genutzten Funktionen)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Optional

TF_SECONDS = {1: 60, 5: 300, 15: 900, 30: 1800, 16385: 3600, 16388: 14400, 16408: 86400}


class FakeMt5:
    TIMEFRAME_M1 = 1
    TIMEFRAME_M5 = 5
    TIMEFRAME_M15 = 15
    TIMEFRAME_M30 = 30
    TIMEFRAME_H1 = 16385
    TIMEFRAME_H4 = 16388
    TIMEFRAME_D1 = 16408

    def __init__(self, now: float = 1_700_000_000.0, server_offset: int = 7200) -> None:
        self.now = now  # "echte" UTC-Zeit des Tests
        self.server_offset = server_offset
        self.initialize_ok = True
        self.terminal_alive = True
        self.broker_connected = True
        self.initialize_calls = 0
        self.symbols: dict[str, SimpleNamespace] = {
            "EURUSD": SimpleNamespace(name="EURUSD", description="Euro vs US Dollar", path="Forex\\EURUSD", digits=5, visible=True, point=0.00001, trade_tick_size=0.00001, trade_tick_value=1.0, trade_contract_size=100000.0, volume_min=0.01, volume_step=0.01, volume_max=100.0, currency_profit="USD"),
            "XAUUSD": SimpleNamespace(name="XAUUSD", description="Gold", path="Metals\\XAUUSD", digits=2, visible=True),
            "HIDDEN": SimpleNamespace(name="HIDDEN", description="", path="Other\\HIDDEN", digits=3, visible=False),
        }
        self.bars: dict[tuple[str, int], list[dict]] = {}
        self.ticks: dict[str, SimpleNamespace] = {}
        self.selected: list[str] = []

    # -- Testhilfen -----------------------------------------------------------
    @property
    def server_now(self) -> int:
        return int(self.now) + self.server_offset

    def add_bars(self, symbol: str, tf: int, count: int, start_close: float = 1.1) -> None:
        step = TF_SECONDS[tf]
        last_open = (self.server_now // step) * step
        bars = []
        for i in range(count):
            t = last_open - (count - 1 - i) * step
            price = start_close + i * 0.0001
            bars.append(
                {"time": t, "open": price, "high": price + 0.0005, "low": price - 0.0005, "close": price + 0.0001,
                 "tick_volume": 100 + i, "spread": 1, "real_volume": 0}
            )
        self.bars[(symbol, tf)] = bars

    def set_tick(self, symbol: str, bid: float, ask: float, age_s: float = 0.5) -> None:
        t = self.now - age_s + self.server_offset
        self.ticks[symbol] = SimpleNamespace(
            time=int(t), bid=bid, ask=ask, last=0.0, time_msc=int(t * 1000), volume=0, flags=0, volume_real=0.0
        )

    # -- MT5-API --------------------------------------------------------------
    def initialize(self, **kwargs) -> bool:
        self.initialize_calls += 1
        return self.initialize_ok

    def shutdown(self) -> None:
        pass

    def last_error(self):
        return (-10003, "IPC initialize failed") if not self.initialize_ok else (1, "Success")

    def terminal_info(self):
        if not self.terminal_alive:
            return None
        return SimpleNamespace(connected=self.broker_connected)

    def account_info(self):
        return SimpleNamespace(server="Demo-Server")

    def symbols_get(self):
        return list(self.symbols.values())

    def symbol_info(self, name: str):
        return self.symbols.get(name)

    def symbol_select(self, name: str, enable: bool) -> bool:
        if name not in self.symbols:
            return False
        self.symbols[name].visible = enable
        self.selected.append(name)
        return True

    def symbol_info_tick(self, name: str) -> Optional[SimpleNamespace]:
        return self.ticks.get(name)

    def copy_rates_from_pos(self, symbol: str, tf: int, pos: int, count: int):
        bars = self.bars.get((symbol, tf))
        if bars is None:
            return None
        end = len(bars) - pos
        return bars[max(0, end - count) : end]

    def copy_rates_range(self, symbol: str, tf: int, date_from, date_to):
        bars = self.bars.get((symbol, tf))
        if bars is None:
            return None
        lo, hi = int(date_from.timestamp()), int(date_to.timestamp())
        return [b for b in bars if lo <= b["time"] <= hi]

    def copy_rates_from(self, symbol: str, tf: int, date_from, count: int):
        bars = self.bars.get((symbol, tf))
        if bars is None:
            return None
        limit = int(date_from.timestamp())
        eligible = [b for b in bars if b["time"] <= limit]
        return eligible[-count:]
