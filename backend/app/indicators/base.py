"""Einheitliche Indikator-Schnittstelle (inkl. Multi-Timeframe).

Indikatoren sind reine Funktionen über Kerzen und kennen weder Chart noch Provider.
Sie bekommen einen `IndicatorContext` mit den Kerzen des Chart-Timeframes und – falls der
Indikator sie über `extra_timeframes()` anfordert – den Kerzen weiterer Timeframes.

Das Ergebnis (`IndicatorResult`) ist ein generischer Container, den das Frontend ohne
indikatorspezifischen Code zeichnen kann:

- series:  Linien (MA, RSI, ...)                          -> LineSeries
- markers: Signale (Buy/Sell/Info)                        -> Marker   (auch Grundlage für Alarme)
- zones:   Rechtecke (FVG, Order Blocks, Liquidity-Zonen) -> Zone
- levels:  horizontale Linien (Liquidity Levels, S/R)     -> Level

Neue Indikatoren: `Indicator` erben, `meta` setzen, `compute(ctx)` implementieren und
als Plugin-Datei in `user_indicators/` ablegen (siehe dort die Vorlage).
"""

from __future__ import annotations

import re

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

from app.models import Candle, Timeframe


class IndicatorParam(BaseModel):
    name: str
    type: Literal["int", "float", "bool", "string", "timeframe", "color"] = "int"
    default: Any
    min: Optional[float] = None
    max: Optional[float] = None
    label: Optional[str] = None


class IndicatorMeta(BaseModel):
    id: str
    name: str
    description: str = ""
    overlay: bool = Field(default=True, description="True = im Preis-Chart, False = eigenes Panel")
    params: list[IndicatorParam] = []
    source: Literal["builtin", "plugin"] = "builtin"


class SeriesPoint(BaseModel):
    time: int
    value: float


class LineSeries(BaseModel):
    id: str
    name: str
    points: list[SeriesPoint]
    color: Optional[str] = None
    style: Literal["line", "step", "histogram"] = "line"


class Marker(BaseModel):
    time: int
    kind: Literal["buy", "sell", "info"] = "info"
    text: str = ""
    price: Optional[float] = None
    #: Im Backtest hier automatisch pausieren (Stopppunkt); nur ein Hinweis, der Indikator löst nichts aus
    pause: bool = False
    #: Außerhalb der Indikator-Zeiten (z. B. Session): im Chart sichtbar, löst aber nie einen Alarm aus
    silent: bool = False


class Zone(BaseModel):
    kind: str  # z. B. "fvg_bull", "fvg_bear", "order_block", "liquidity"
    time_from: int
    time_to: Optional[int] = None  # None = bis zur aktuellen Kerze
    price_top: float
    price_bottom: float
    label: str = ""
    color: Optional[str] = None


class Level(BaseModel):
    kind: str
    price: float
    time_from: int
    time_to: Optional[int] = None
    label: str = ""
    color: Optional[str] = None


class IndicatorResult(BaseModel):
    indicator_id: str
    params: dict[str, Any] = {}
    series: list[LineSeries] = []
    markers: list[Marker] = []
    zones: list[Zone] = []
    levels: list[Level] = []


@dataclass
class IndicatorContext:
    symbol: str
    timeframe: Timeframe
    candles: list[Candle]
    params: dict[str, Any]
    #: Kerzen weiterer Timeframes (nur die, die der Indikator angefordert hat)
    mtf: dict[Timeframe, list[Candle]] = field(default_factory=dict)

    def candles_for(self, timeframe: Timeframe) -> list[Candle]:
        """Kerzen eines angeforderten Timeframes (der Chart-Timeframe ist immer verfügbar)."""
        if timeframe == self.timeframe:
            return self.candles
        try:
            return self.mtf[timeframe]
        except KeyError:
            raise KeyError(
                f"Timeframe {timeframe.value} wurde nicht angefordert (extra_timeframes() des Indikators ergänzen)"
            ) from None


class Indicator(ABC):
    meta: IndicatorMeta

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        """Weitere Timeframes, die `compute` benötigt (Standard: keine)."""
        return []

    @abstractmethod
    def compute(self, ctx: IndicatorContext) -> IndicatorResult: ...

    def resolve_params(self, params: dict[str, Any]) -> dict[str, Any]:
        """Füllt Defaults auf, wandelt Typen und prüft Grenzen. Wirft ValueError."""
        resolved: dict[str, Any] = {}
        for p in self.meta.params:
            value = params.get(p.name, p.default)
            try:
                if p.type == "int":
                    value = int(value)
                elif p.type == "float":
                    value = float(value)
                elif p.type == "bool":
                    value = bool(value)
                elif p.type == "timeframe":
                    value = Timeframe(value).value
                elif p.type == "color":
                    value = str(value)
                    if not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
                        raise ValueError(value)
                else:
                    value = str(value)
            except (TypeError, ValueError):
                raise ValueError(f"Parameter '{p.name}' hat einen ungültigen Wert: {value!r}") from None
            if p.type in ("int", "float"):
                if p.min is not None and value < p.min:
                    raise ValueError(f"Parameter '{p.name}' muss >= {p.min:g} sein")
                if p.max is not None and value > p.max:
                    raise ValueError(f"Parameter '{p.name}' muss <= {p.max:g} sein")
            resolved[p.name] = value
        return resolved
