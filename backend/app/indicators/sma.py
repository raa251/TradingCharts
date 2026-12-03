"""Simple Moving Average (Referenzimplementierung der Indikator-Schnittstelle)."""

from __future__ import annotations

from app.indicators.base import (
    Indicator,
    IndicatorContext,
    IndicatorMeta,
    IndicatorParam,
    IndicatorResult,
    LineSeries,
    SeriesPoint,
)
from app.indicators.calc import sma


class SmaIndicator(Indicator):
    meta = IndicatorMeta(
        id="sma",
        name="Simple Moving Average",
        description="Gleitender Durchschnitt der Schlusskurse",
        overlay=True,
        params=[IndicatorParam(name="period", type="int", default=20, min=1, max=1000, label="Periode")],
    )

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        period = ctx.params["period"]
        values = sma([c.close for c in ctx.candles], period)
        points = [SeriesPoint(time=c.time, value=v) for c, v in zip(ctx.candles, values) if v is not None]
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=ctx.params,
            series=[LineSeries(id=f"sma_{period}", name=f"SMA {period}", points=points, color="#f0b90b")],
        )
