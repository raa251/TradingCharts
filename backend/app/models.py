"""Einheitliche, providerunabhängige Datenmodelle.

Zeitkonvention: Alle Zeitstempel sind UTC.
- Candle.time: Öffnungszeit der Kerze, Unix-Sekunden (UTC)
- Tick.time_ms: Unix-Millisekunden (UTC)
Die Umrechnung von der Broker-Serverzeit nach UTC passiert ausschließlich im Provider.
"""

from __future__ import annotations

import time
from enum import Enum
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field


class Timeframe(str, Enum):
    M1 = "M1"
    M5 = "M5"
    M15 = "M15"
    M30 = "M30"
    H1 = "H1"
    H4 = "H4"
    D1 = "D1"

    @property
    def seconds(self) -> int:
        return _TIMEFRAME_SECONDS[self.value]


_TIMEFRAME_SECONDS = {
    "M1": 60,
    "M5": 300,
    "M15": 900,
    "M30": 1800,
    "H1": 3600,
    "H4": 14400,
    "D1": 86400,
}


class Candle(BaseModel):
    time: int = Field(description="Öffnungszeit, Unix-Sekunden UTC")
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0
    closed: bool = Field(description="False = laufende (noch nicht abgeschlossene) Kerze")


class Tick(BaseModel):
    symbol: str
    time_ms: int = Field(description="Unix-Millisekunden UTC")
    bid: float
    ask: float
    last: Optional[float] = None


class SymbolInfo(BaseModel):
    name: str
    description: str = ""
    path: str = ""
    digits: int = 5
    visible: bool = Field(default=False, description="Im Market Watch des Terminals sichtbar")
    # Kontraktdaten für Lotsize-/P&L-Berechnung (None, wenn der Provider sie nicht liefert)
    point: Optional[float] = Field(default=None, description="Kleinste Preisänderung")
    tick_size: Optional[float] = None
    tick_value: Optional[float] = Field(default=None, description="Wert eines Ticks pro 1 Lot in Kontowährung")
    contract_size: Optional[float] = None
    volume_min: Optional[float] = None
    volume_step: Optional[float] = None
    volume_max: Optional[float] = None
    currency_profit: Optional[str] = None


class ConnectionState(str, Enum):
    CONNECTED = "connected"
    CONNECTING = "connecting"
    DISCONNECTED = "disconnected"


class OffsetSource(str, Enum):
    OVERRIDE = "override"
    DETECTED = "detected"
    UNKNOWN = "unknown"


def now_ms() -> int:
    return int(time.time() * 1000)


class ConnectionStatus(BaseModel):
    provider: str
    state: ConnectionState
    message: Optional[str] = None
    server: Optional[str] = Field(default=None, description="Name des Broker-Servers")
    server_utc_offset_seconds: Optional[int] = None
    offset_source: OffsetSource = OffsetSource.UNKNOWN
    read_only: bool = True
    updated_at_ms: int = Field(default_factory=now_ms)

    def same_as(self, other: "ConnectionStatus") -> bool:
        """Vergleich ohne Zeitstempel (zur Vermeidung von Status-Spam)."""
        return self.model_dump(exclude={"updated_at_ms"}) == other.model_dump(exclude={"updated_at_ms"})


# ---- Streaming-Ereignisse (Provider -> Service -> WebSocket) ----------------


class TickEvent(BaseModel):
    type: Literal["tick"] = "tick"
    symbol: str
    data: Tick


class CandleEvent(BaseModel):
    type: Literal["candle"] = "candle"
    symbol: str
    timeframe: Timeframe
    data: Candle


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    symbol: Optional[str] = None
    code: str
    message: str


MarketEvent = Union[TickEvent, CandleEvent, ErrorEvent]


class StatusEvent(BaseModel):
    type: Literal["status"] = "status"
    data: ConnectionStatus


class SubscribedEvent(BaseModel):
    type: Literal["subscribed"] = "subscribed"
    symbol: str
    timeframe: Timeframe


# ---- REST-Antworten ---------------------------------------------------------


class CandlesResponse(BaseModel):
    symbol: str
    timeframe: Timeframe
    candles: list[Candle]
    server_utc_offset_seconds: Optional[int] = None


class MultiCandlesResponse(BaseModel):
    symbol: str
    candles: dict[Timeframe, list[Candle]]
    server_utc_offset_seconds: Optional[int] = None
