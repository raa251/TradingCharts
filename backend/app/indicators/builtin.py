"""Mitgelieferte Indikatoren: EMA, RSI, MA-Cross (optional mit HTF-Filter), HTF-EMA, Fair Value Gaps."""

from __future__ import annotations

from bisect import bisect_left
from typing import Any, Optional

from app.indicators.base import (
    Indicator,
    IndicatorContext,
    IndicatorMeta,
    IndicatorParam,
    IndicatorResult,
    LineSeries,
    Marker,
    SeriesPoint,
    Zone,
)
from app.indicators.calc import ema, rsi
from app.indicators.mtf import align_htf
from app.models import Candle, Timeframe


def _points(candles: list[Candle], values: list[Optional[float]]) -> list[SeriesPoint]:
    return [SeriesPoint(time=c.time, value=v) for c, v in zip(candles, values) if v is not None]


class EmaIndicator(Indicator):
    meta = IndicatorMeta(
        id="ema",
        name="Exponential Moving Average",
        overlay=True,
        params=[IndicatorParam(name="period", type="int", default=50, min=1, max=1000, label="Periode")],
    )

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        period = ctx.params["period"]
        values = ema([c.close for c in ctx.candles], period)
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=ctx.params,
            series=[LineSeries(id=f"ema_{period}", name=f"EMA {period}", points=_points(ctx.candles, values), color="#2962ff")],
        )


class RsiIndicator(Indicator):
    meta = IndicatorMeta(
        id="rsi",
        name="Relative Strength Index",
        description="RSI nach Wilder (eigenes Panel)",
        overlay=False,
        params=[IndicatorParam(name="period", type="int", default=14, min=2, max=500, label="Periode")],
    )

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        period = ctx.params["period"]
        values = rsi([c.close for c in ctx.candles], period)
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=ctx.params,
            series=[LineSeries(id=f"rsi_{period}", name=f"RSI {period}", points=_points(ctx.candles, values), color="#b388ff")],
        )


class HtfEmaIndicator(Indicator):
    """EMA eines höheren Timeframes auf dem Chart (Treppenlinie, ohne Lookahead)."""

    meta = IndicatorMeta(
        id="htf_ema",
        name="HTF-EMA (Multi-Timeframe)",
        description="EMA eines anderen Timeframes, auf dem aktuellen Chart dargestellt",
        overlay=True,
        params=[
            IndicatorParam(name="timeframe", type="timeframe", default="H1", label="Timeframe"),
            IndicatorParam(name="period", type="int", default=50, min=1, max=1000, label="Periode"),
        ],
    )

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        return [Timeframe(params["timeframe"])]

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        htf_tf = Timeframe(ctx.params["timeframe"])
        period = ctx.params["period"]
        htf = ctx.candles_for(htf_tf)
        by_time = {c.time: v for c, v in zip(htf, ema([c.close for c in htf], period)) if v is not None}
        points = []
        for base, aligned in zip(ctx.candles, align_htf(ctx.candles, ctx.timeframe, htf, htf_tf)):
            if aligned is not None and aligned.time in by_time:
                points.append(SeriesPoint(time=base.time, value=by_time[aligned.time]))
        name = f"EMA {period} ({htf_tf.value})"
        return IndicatorResult(
            indicator_id=self.meta.id,
            params=ctx.params,
            series=[LineSeries(id=f"htf_ema_{htf_tf.value}_{period}", name=name, points=points, color="#ff9800", style="step")],
        )


class MaCrossIndicator(Indicator):
    """Buy/Sell-Signale bei EMA-Kreuzung, optional nur in Richtung des HTF-Trends."""

    meta = IndicatorMeta(
        id="ma_cross",
        name="MA-Cross (mit optionalem HTF-Filter)",
        description="Buy/Sell bei Kreuzung zweier EMAs; optional nur in Richtung des Trends eines höheren Timeframes",
        overlay=True,
        params=[
            IndicatorParam(name="fast", type="int", default=9, min=1, max=500, label="Schnelle EMA"),
            IndicatorParam(name="slow", type="int", default=21, min=2, max=1000, label="Langsame EMA"),
            IndicatorParam(name="use_htf", type="bool", default=False, label="HTF-Filter"),
            IndicatorParam(name="htf", type="timeframe", default="H1", label="HTF"),
            IndicatorParam(name="htf_period", type="int", default=50, min=2, max=1000, label="HTF-EMA-Periode"),
        ],
    )

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        return [Timeframe(params["htf"])] if params["use_htf"] else []

    def resolve_params(self, params: dict[str, Any]) -> dict[str, Any]:
        resolved = super().resolve_params(params)
        if resolved["fast"] >= resolved["slow"]:
            raise ValueError("Parameter 'fast' muss kleiner als 'slow' sein")
        return resolved

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        p = ctx.params
        candles = ctx.candles
        closes = [c.close for c in candles]
        fast, slow = ema(closes, p["fast"]), ema(closes, p["slow"])

        trend: list[Optional[int]] = [None] * len(candles)  # +1 über HTF-EMA, -1 darunter
        if p["use_htf"]:
            htf_tf = Timeframe(p["htf"])
            htf = ctx.candles_for(htf_tf)
            htf_ema = {c.time: v for c, v in zip(htf, ema([c.close for c in htf], p["htf_period"])) if v is not None}
            for i, aligned in enumerate(align_htf(candles, ctx.timeframe, htf, htf_tf)):
                if aligned is not None and aligned.time in htf_ema:
                    trend[i] = 1 if aligned.close > htf_ema[aligned.time] else -1

        markers: list[Marker] = []
        for i in range(1, len(candles)):
            if not candles[i].closed or None in (fast[i], slow[i], fast[i - 1], slow[i - 1]):
                continue
            crossed_up = fast[i - 1] <= slow[i - 1] and fast[i] > slow[i]
            crossed_down = fast[i - 1] >= slow[i - 1] and fast[i] < slow[i]
            if p["use_htf"]:
                crossed_up = crossed_up and trend[i] == 1
                crossed_down = crossed_down and trend[i] == -1
            if crossed_up:
                markers.append(Marker(time=candles[i].time, kind="buy", text="Buy", price=candles[i].close))
            elif crossed_down:
                markers.append(Marker(time=candles[i].time, kind="sell", text="Sell", price=candles[i].close))

        return IndicatorResult(
            indicator_id=self.meta.id,
            params=p,
            series=[
                LineSeries(id="fast", name=f"EMA {p['fast']}", points=_points(candles, fast), color="#26a69a"),
                LineSeries(id="slow", name=f"EMA {p['slow']}", points=_points(candles, slow), color="#ef5350"),
            ],
            markers=markers,
        )


class FairValueGapIndicator(Indicator):
    """Fair Value Gaps (3-Kerzen-Lücken), wahlweise von einem höheren Timeframe.

    Bullisch: low[i] > high[i-2]; bärisch: high[i] < low[i-2]. Eine Lücke gilt erst nach
    Schluss der dritten Kerze als bekannt (kein Lookahead) und endet, sobald eine Basiskerze
    jenseits ihrer fernen Kante schließt. Pro neuer Lücke gibt es einen Info-Marker.
    """

    meta = IndicatorMeta(
        id="fvg",
        name="Fair Value Gaps",
        description="3-Kerzen-Lücken, optional von einem höheren Timeframe auf dem Chart",
        overlay=True,
        params=[
            IndicatorParam(name="use_htf", type="bool", default=True, label="Höherer Timeframe"),
            IndicatorParam(name="htf", type="timeframe", default="M15", label="HTF"),
            IndicatorParam(name="min_size_pct", type="float", default=0.0, min=0, max=100, label="Mindestgröße (% vom Preis)"),
            IndicatorParam(name="max_zones", type="int", default=30, min=1, max=500, label="Max. Zonen"),
        ],
    )

    def extra_timeframes(self, base: Timeframe, params: dict[str, Any]) -> list[Timeframe]:
        return [Timeframe(params["htf"])] if params["use_htf"] else []

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        p = ctx.params
        src_tf = Timeframe(p["htf"]) if p["use_htf"] else ctx.timeframe
        src = [c for c in ctx.candles_for(src_tf)]
        base = ctx.candles
        base_times = [c.time for c in base]
        label_tf = src_tf.value

        zones: list[Zone] = []
        markers: list[Marker] = []
        for i in range(2, len(src)):
            if not src[i].closed:
                continue
            first, middle, last = src[i - 2], src[i - 1], src[i]
            if last.low > first.high:
                kind, bottom, top = "fvg_bull", first.high, last.low
            elif last.high < first.low:
                kind, bottom, top = "fvg_bear", last.high, first.low
            else:
                continue
            if p["min_size_pct"] and (top - bottom) / last.close * 100 < p["min_size_pct"]:
                continue

            known_at = last.time + src_tf.seconds  # Schlusszeit der dritten Kerze
            start = bisect_left(base_times, known_at - ctx.timeframe.seconds)
            if start >= len(base):
                continue  # noch nicht auf dem Basischart sichtbar
            end: Optional[int] = None
            for candle in base[start + 1 :]:
                if (kind == "fvg_bull" and candle.close < bottom) or (kind == "fvg_bear" and candle.close > top):
                    end = candle.time
                    break
            arrow = "↑" if kind == "fvg_bull" else "↓"
            zones.append(
                Zone(
                    kind=kind,
                    time_from=middle.time,
                    time_to=end,
                    price_top=top,
                    price_bottom=bottom,
                    label=f"FVG{arrow} {label_tf}",
                )
            )
            markers.append(Marker(time=base_times[start], kind="info", text=f"FVG{arrow} {label_tf}", price=(top + bottom) / 2))

        zones = zones[-p["max_zones"] :]
        cutoff = zones[0].time_from if zones else 0
        markers = [m for m in markers if m.time >= cutoff]
        return IndicatorResult(indicator_id=self.meta.id, params=p, zones=zones, markers=markers)


def builtin_indicators() -> list[Indicator]:
    from app.indicators.sma import SmaIndicator

    return [SmaIndicator(), EmaIndicator(), RsiIndicator(), HtfEmaIndicator(), MaCrossIndicator(), FairValueGapIndicator()]
