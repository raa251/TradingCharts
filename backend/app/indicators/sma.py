"""Referenzimplementierung: Simple Moving Average.

Dient nur als Vorlage für die Indikator-Schnittstelle (kein Trading-Indikator im MVP-Umfang).
"""

from __future__ import annotations

from typing import Any

from app.indicators.base import Indicator, IndicatorMeta, IndicatorParam, IndicatorResult, LineSeries, SeriesPoint
from app.models import Candle


class SmaIndicator(Indicator):
    meta = IndicatorMeta(
        id="sma",
        name="Simple Moving Average",
        description="Gleitender Durchschnitt der Schlusskurse",
        overlay=True,
        params=[IndicatorParam(name="period", type="int", default=20, min=1, max=1000)],
    )

    def compute(self, candles: list[Candle], params: dict[str, Any]) -> IndicatorResult:
        p = self.resolve_params(params)
        period = p["period"]
        points: list[SeriesPoint] = []
        window_sum = 0.0
        for i, candle in enumerate(candles):
            window_sum += candle.close
            if i >= period:
                window_sum -= candles[i - period].close
            if i >= period - 1:
                points.append(SeriesPoint(time=candle.time, value=window_sum / period))
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=p,
            series=[LineSeries(id=f"sma_{period}", name=f"SMA {period}", points=points)],
        )
