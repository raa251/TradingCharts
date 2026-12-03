"""Vorlage für einen eigenen Indikator.

So geht's:
  1. Diese Datei kopieren und umbenennen (ohne führenden Unterstrich, z. B. mein_indikator.py).
  2. ID und Parameter anpassen und `compute` implementieren.
  3. Im Frontend im Indikator-Menü auf "Neu laden" tippen (oder das Backend neu starten).

Dateien, die mit "_" beginnen, werden nicht geladen. Ein Fehler in einer Plugin-Datei
verhindert nur diesen Indikator; die Meldung erscheint unter GET /api/indicators/issues.

Regeln für verlässliche Signale und Alarme:
  - Nur abgeschlossene Kerzen (`candle.closed`) für Signale verwenden.
  - Weitere Timeframes über `extra_timeframes()` anfordern und mit `align_htf()` zuordnen,
    damit keine noch laufende HTF-Kerze verwendet wird (kein "Repainting").
  - `Marker.time` ist die Öffnungszeit der Kerze, auf der das Signal entstanden ist.
"""

from __future__ import annotations

from typing import Any

from app.indicators.base import (
    Indicator,
    IndicatorContext,
    IndicatorMeta,
    IndicatorParam,
    IndicatorResult,
    LineSeries,
    Marker,
    SeriesPoint,
)
from app.indicators.calc import ema
from app.indicators.mtf import align_htf
from app.models import Timeframe


class MeinIndikator(Indicator):
    meta = IndicatorMeta(
        id="mein_indikator",  # a-z, 0-9, _ ; eindeutig
        name="Mein Indikator",
        description="Beispiel: Kreuzung von Kurs und EMA, nur in Richtung des HTF-Trends",
        overlay=True,  # False = eigenes Panel unter dem Chart
        params=[
            IndicatorParam(name="period", type="int", default=20, min=2, max=500, label="EMA-Periode"),
            IndicatorParam(name="htf", type="timeframe", default="H1", label="Trend-Timeframe"),
        ],
    )

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        return [Timeframe(params["htf"])]  # Kerzen dieses Timeframes werden mitgeliefert

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        candles = ctx.candles
        period = ctx.params["period"]
        line = ema([c.close for c in candles], period)

        htf_tf = Timeframe(ctx.params["htf"])
        htf = ctx.candles_for(htf_tf)
        htf_line = {c.time: v for c, v in zip(htf, ema([c.close for c in htf], period)) if v is not None}
        aligned = align_htf(candles, ctx.timeframe, htf, htf_tf)  # je Basiskerze die letzte geschlossene HTF-Kerze

        markers: list[Marker] = []
        for i in range(1, len(candles)):
            if not candles[i].closed or line[i] is None or line[i - 1] is None or aligned[i] is None:
                continue
            htf_value = htf_line.get(aligned[i].time)
            if htf_value is None:
                continue
            up_trend = aligned[i].close > htf_value
            crossed_up = candles[i - 1].close <= line[i - 1] and candles[i].close > line[i]
            crossed_down = candles[i - 1].close >= line[i - 1] and candles[i].close < line[i]
            if crossed_up and up_trend:
                markers.append(Marker(time=candles[i].time, kind="buy", text="Buy", price=candles[i].close))
            elif crossed_down and not up_trend:
                markers.append(Marker(time=candles[i].time, kind="sell", text="Sell", price=candles[i].close))

        points = [SeriesPoint(time=c.time, value=v) for c, v in zip(candles, line) if v is not None]
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=ctx.params,
            series=[LineSeries(id="ema", name=f"EMA {period}", points=points, color="#2962ff")],
            markers=markers,
            # zones=[Zone(...)], levels=[Level(...)]  -> Rechtecke bzw. horizontale Linien (z. B. FVG, Liquidity)
        )
