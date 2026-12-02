"""Einheitliche Indikator-Schnittstelle.

Indikatoren sind reine Funktionen über Kerzen und kennen weder Chart noch Provider.
Ihr Ergebnis (`IndicatorResult`) ist ein generischer Container, den das Frontend ohne
Indikator-spezifischen Code zeichnen kann:

- series:  Linien (MA, RSI, ...)       -> LineSeries
- markers: Signale (Buy/Sell, ...)     -> Marker
- zones:   Rechtecke (FVG, Order Blocks, Liquidity-Zonen) -> Zone
- levels:  horizontale Linien (Liquidity Levels, S/R)     -> Level

Neue Indikatoren (SMC etc.) erben von `Indicator`, definieren `meta` und `compute`
und werden in `registry.py` registriert.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from app.models import Candle


class IndicatorParam(BaseModel):
    name: str
    type: Literal["int", "float", "bool", "string"] = "int"
    default: Any
    min: Optional[float] = None
    max: Optional[float] = None


class IndicatorMeta(BaseModel):
    id: str
    name: str
    description: str = ""
    overlay: bool = Field(default=True, description="True = im Preis-Chart, False = eigenes Panel")
    params: list[IndicatorParam] = []


class SeriesPoint(BaseModel):
    time: int
    value: float


class LineSeries(BaseModel):
    id: str
    name: str
    points: list[SeriesPoint]
    color: Optional[str] = None


class Marker(BaseModel):
    time: int
    kind: Literal["buy", "sell", "info"] = "info"
    text: str = ""
    price: Optional[float] = None


class Zone(BaseModel):
    kind: str  # z. B. "fvg", "order_block", "liquidity"
    time_from: int
    time_to: Optional[int] = None  # None = bis zur aktuellen Kerze
    price_top: float
    price_bottom: float
    label: str = ""


class Level(BaseModel):
    kind: str
    price: float
    time_from: int
    time_to: Optional[int] = None
    label: str = ""


class IndicatorResult(BaseModel):
    indicator_id: str
    params: dict[str, Any] = {}
    series: list[LineSeries] = []
    markers: list[Marker] = []
    zones: list[Zone] = []
    levels: list[Level] = []


class Indicator(ABC):
    meta: IndicatorMeta

    @abstractmethod
    def compute(self, candles: list[Candle], params: dict[str, Any]) -> IndicatorResult: ...

    def resolve_params(self, params: dict[str, Any]) -> dict[str, Any]:
        """Füllt Defaults auf und validiert Grenzen."""
        resolved: dict[str, Any] = {}
        for p in self.meta.params:
            value = params.get(p.name, p.default)
            if p.type == "int":
                value = int(value)
            elif p.type == "float":
                value = float(value)
            if p.type in ("int", "float"):
                if p.min is not None and value < p.min:
                    raise ValueError(f"Parameter '{p.name}' muss >= {p.min} sein")
                if p.max is not None and value > p.max:
                    raise ValueError(f"Parameter '{p.name}' muss <= {p.max} sein")
            resolved[p.name] = value
        return resolved
