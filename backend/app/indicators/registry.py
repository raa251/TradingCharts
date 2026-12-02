from __future__ import annotations

from app.indicators.base import Indicator, IndicatorMeta


class IndicatorRegistry:
    def __init__(self) -> None:
        self._items: dict[str, Indicator] = {}

    def register(self, indicator: Indicator) -> None:
        if indicator.meta.id in self._items:
            raise ValueError(f"Indikator '{indicator.meta.id}' ist bereits registriert")
        self._items[indicator.meta.id] = indicator

    def get(self, indicator_id: str) -> Indicator:
        try:
            return self._items[indicator_id]
        except KeyError:
            raise KeyError(f"Unbekannter Indikator '{indicator_id}'") from None

    def list(self) -> list[IndicatorMeta]:
        return [i.meta for i in self._items.values()]


def default_registry() -> IndicatorRegistry:
    from app.indicators.sma import SmaIndicator

    registry = IndicatorRegistry()
    registry.register(SmaIndicator())
    return registry
