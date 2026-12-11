from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app import auth
from app.api import alerts as alerts_api
from app.api import replay as replay_api
from app.api import usage as usage_api
from app.api import rest, user, ws
from app.db import Database
from app.config import Settings, get_settings
from app.errors import ProviderError
from app.indicators.registry import IndicatorRegistry, default_registry
from app.providers import MarketDataProvider, create_provider
from app.services.alerts import AlertEngine
from app.services.indicators import IndicatorService
from app.services.market import MarketService
from app.services.replay import ReplayService
from app.services.push import PushSender, PushService, SendResult, VapidKeys, WebPushSender

logger = logging.getLogger("app")


class _NoSender:
    def send(self, subscription, payload) -> SendResult:
        return SendResult(ok=False, error="Web-Push nicht verfügbar")


def create_app(
    provider: Optional[MarketDataProvider] = None,
    settings: Optional[Settings] = None,
    indicators: Optional[IndicatorRegistry] = None,
    database: Optional[Database] = None,
    push_sender: Optional[PushSender] = None,
) -> FastAPI:
    settings = settings or get_settings()
    logging.basicConfig(
        level=settings.log_level.upper(),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    def build_push() -> PushService:
        keys: Optional[VapidKeys] = None
        try:
            keys = VapidKeys(Path(settings.vapid_key_file))
        except Exception:
            logger.exception("VAPID-Schlüssel nicht verfügbar – Web-Push ist deaktiviert")
        sender = push_sender or (WebPushSender(keys, settings.vapid_subject) if keys else _NoSender())
        return PushService(app.state.db, sender, keys)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        market = MarketService(provider or create_provider(settings))
        app.state.market = market
        app.state.indicator_service = IndicatorService(market, app.state.indicators)
        app.state.replay = ReplayService(lambda: market.provider)
        app.state.push = build_push()
        app.state.alerts = None
        await market.start()  # wirft nicht, wenn MT5 fehlt; Wiederverbindung läuft im Hintergrund
        if settings.alerts_enabled:
            app.state.alerts = AlertEngine(market, app.state.indicator_service, app.state.db, app.state.push)
            await app.state.alerts.start()
        logger.info("TradingCharts-Backend %s gestartet (Provider: %s)", __version__, market.provider.name)
        try:
            yield
        finally:
            logger.info("Beende Backend …")
            app.state.replay.close_all()
            if app.state.alerts is not None:
                await app.state.alerts.stop()
            await market.stop()
            if owns_db:
                app.state.db.dispose()

    app = FastAPI(title="TradingCharts API", version=__version__, lifespan=lifespan)
    app.state.settings = settings
    app.state.indicators = indicators or default_registry(settings.indicators_dir)
    owns_db = database is None
    app.state.db = database or Database(settings.database_url)
    app.state.db.create_all()
    app.state.login_throttle = auth.LoginThrottle(settings.login_max_failures, settings.login_window_s)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type"],
    )

    @app.middleware("http")
    async def origin_guard(request: Request, call_next):
        """Zustandsändernde Requests nur von eigenem/erlaubtem Origin (CSRF-Zusatzschutz)."""
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            origin = request.headers.get("origin")
            if not auth.origin_allowed(origin, request.headers.get("host"), settings):
                return JSONResponse(
                    status_code=403, content={"error": "forbidden_origin", "message": "Origin nicht erlaubt"}
                )
        return await call_next(request)

    @app.exception_handler(ProviderError)
    async def provider_error_handler(_: Request, exc: ProviderError) -> JSONResponse:
        return JSONResponse(status_code=exc.http_status, content={"error": exc.code, "message": str(exc)})

    app.include_router(auth.router)
    app.include_router(rest.router)
    app.include_router(rest.protected)
    app.include_router(user.router)
    app.include_router(alerts_api.router)
    app.include_router(replay_api.router)
    app.include_router(replay_api.saved_router)
    app.include_router(usage_api.router)
    app.include_router(ws.router)
    return app
