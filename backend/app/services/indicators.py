"""IndicatorService: lädt die benötigten Kerzen (inkl. weiterer Timeframes) und berechnet Indikatoren."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional, Protocol

from app.errors import ProviderError
from app.indicators.base import IndicatorContext, IndicatorResult
from app.indicators.mtf import htf_count_needed
from app.indicators.registry import IndicatorRegistry
from app.models import Candle, Timeframe
from app.services.market import MarketService

logger = logging.getLogger(__name__)

COMPUTE_TIMEOUT_S = 15.0


class CandleSource(Protocol):
    """Woher die Kerzen kommen: live der MarketService, im Backtest die Replay-Sitzung."""

    async def get_candles(
        self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int] = None
    ) -> list[Candle]: ...


class IndicatorError(ProviderError):
    code = "indicator_error"
    http_status = 500


class IndicatorNotFound(IndicatorError):
    code = "indicator_not_found"
    http_status = 404


class InvalidIndicatorParams(IndicatorError):
    code = "invalid_params"
    http_status = 422


class IndicatorService:
    def __init__(self, market: MarketService, registry: IndicatorRegistry) -> None:
        self.market = market
        self.registry = registry

    async def fetch(
        self,
        indicator_id: str,
        symbol: str,
        timeframe: Timeframe,
        count: int,
        params: Optional[dict[str, Any]] = None,
        source: Optional[CandleSource] = None,
    ) -> IndicatorContext:
        """Parameter prüfen und alle benötigten Kerzen parallel laden (Standard: Live-Daten, sonst `source`)."""
        candle_source: CandleSource = source or self.market
        try:
            indicator = self.registry.get(indicator_id)
        except KeyError as exc:
            raise IndicatorNotFound(str(exc)) from None
        try:
            resolved = indicator.resolve_params(params or {})
            extra = [tf for tf in dict.fromkeys(indicator.extra_timeframes(timeframe, resolved)) if tf != timeframe]
        except (ValueError, TypeError, KeyError) as exc:
            raise InvalidIndicatorParams(str(exc)) from None

        wanted = [(timeframe, count)] + [(tf, htf_count_needed(count, timeframe, tf)) for tf in extra]
        results = await asyncio.gather(*(candle_source.get_candles(symbol, tf, n) for tf, n in wanted))
        by_tf: dict[Timeframe, list[Candle]] = {tf: candles for (tf, _), candles in zip(wanted, results)}
        return IndicatorContext(
            symbol=symbol,
            timeframe=timeframe,
            candles=by_tf[timeframe],
            params=resolved,
            mtf={tf: c for tf, c in by_tf.items() if tf != timeframe},
        )

    async def compute(
        self,
        indicator_id: str,
        symbol: str,
        timeframe: Timeframe,
        count: int,
        params: Optional[dict[str, Any]] = None,
        source: Optional[CandleSource] = None,
    ) -> IndicatorResult:
        ctx = await self.fetch(indicator_id, symbol, timeframe, count, params, source)
        return await self.run(indicator_id, ctx)

    async def run(self, indicator_id: str, ctx: IndicatorContext) -> IndicatorResult:
        indicator = self.registry.get(indicator_id)
        try:
            # Eigener Thread: Plugin-Code darf den Event-Loop (Live-Daten) nicht blockieren.
            return await asyncio.wait_for(asyncio.to_thread(indicator.compute, ctx), COMPUTE_TIMEOUT_S)
        except asyncio.TimeoutError:
            raise IndicatorError(f"Indikator '{indicator_id}' hat das Zeitlimit überschritten") from None
        except Exception as exc:
            logger.exception("Indikator '%s' ist fehlgeschlagen", indicator_id)
            raise IndicatorError(f"Indikator '{indicator_id}' fehlgeschlagen: {type(exc).__name__}: {exc}") from None
