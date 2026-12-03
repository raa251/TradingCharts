"""MarketService: Brücke zwischen Provider und API.

- Fan-out: ein Provider-Abo pro (Symbol, Timeframe), egal wie viele Clients zuschauen.
- Konflation pro Client (siehe ConflatingOutbox).
- Coalescing: identische gleichzeitige Kerzenabfragen teilen sich einen Provider-Aufruf.
- Eine Verbindung pro client_id: eine neue Verbindung ersetzt die alte (z. B. Tab-Reload).
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass, field
from typing import Callable, Optional

from app.models import (
    Candle,
    CandleEvent,
    ConnectionStatus,
    ErrorEvent,
    MarketEvent,
    StatusEvent,
    SubscribedEvent,
    SymbolInfo,
    Tick,
    TickEvent,
    Timeframe,
)
from app.providers.base import MarketDataProvider, Subscription
from app.services.outbox import ConflatingOutbox

logger = logging.getLogger(__name__)

StreamKey = tuple[str, Timeframe]


@dataclass(eq=False)
class StreamClient:
    """Eine WebSocket-Verbindung (protokollunabhängig)."""

    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    outbox: ConflatingOutbox = field(default_factory=ConflatingOutbox)
    key: Optional[StreamKey] = None
    close_code: int = 1000


@dataclass(eq=False)
class _Stream:
    subscription: Optional[Subscription] = None
    clients: set[StreamClient] = field(default_factory=set)
    listeners: set[Callable[[MarketEvent], None]] = field(default_factory=set)  # interne Verbraucher (z. B. Alarm-Engine)
    last_tick: Optional[TickEvent] = None
    last_candles: dict[int, CandleEvent] = field(default_factory=dict)


class MarketService:
    def __init__(self, provider: MarketDataProvider) -> None:
        self.provider = provider
        self._clients: dict[str, StreamClient] = {}
        self._streams: dict[StreamKey, _Stream] = {}
        self._lock = asyncio.Lock()
        self._inflight: dict[tuple, asyncio.Future] = {}
        self._started = False

    # -- Lebenszyklus ---------------------------------------------------------
    async def start(self) -> None:
        if self._started:
            return
        self._started = True
        self.provider.add_status_listener(self._on_status)
        await self.provider.connect()

    async def stop(self) -> None:
        if not self._started:
            return
        self._started = False
        self.provider.remove_status_listener(self._on_status)
        for client in list(self._clients.values()):
            client.close_code = 1001  # going away
            client.outbox.close()
        self._clients.clear()
        self._streams.clear()
        await self.provider.close()

    # -- REST-nahe Funktionen -------------------------------------------------
    def status(self) -> ConnectionStatus:
        return self.provider.status()

    async def list_symbols(self, search: str = "", visible_only: bool = False, limit: int = 0) -> list[SymbolInfo]:
        symbols = await self.provider.list_symbols()
        if visible_only:
            symbols = [s for s in symbols if s.visible]
        needle = search.strip().lower()
        if needle:
            symbols = [s for s in symbols if needle in s.name.lower() or needle in s.description.lower()]
        symbols = sorted(symbols, key=lambda s: (not s.visible, s.name))
        return symbols[:limit] if limit > 0 else symbols

    async def get_candles(
        self, symbol: str, timeframe: Timeframe, count: int, before: Optional[int] = None
    ) -> list[Candle]:
        key = ("candles", symbol, timeframe, count, before)
        future = self._inflight.get(key)
        if future is None:
            future = asyncio.ensure_future(self.provider.get_candles(symbol, timeframe, count, before))
            self._inflight[key] = future

            def _done(f: asyncio.Future, k: tuple = key) -> None:
                self._inflight.pop(k, None)
                if not f.cancelled():
                    f.exception()  # markiert Fehler als abgeholt

            future.add_done_callback(_done)
        return await asyncio.shield(future)

    async def get_tick(self, symbol: str) -> Optional[Tick]:
        return await self.provider.get_tick(symbol)

    # -- Streaming ------------------------------------------------------------
    def register_client(self, client: StreamClient) -> Optional[StreamClient]:
        """Registriert einen Client. Liefert den ersetzten alten Client mit gleicher ID."""
        replaced = self._clients.get(client.id)
        if replaced is not None and replaced is not client:
            replaced.close_code = 4000
            replaced.outbox.close()
            asyncio.ensure_future(self.detach(replaced))
        self._clients[client.id] = client
        client.outbox.put("status", StatusEvent(data=self.provider.status()).model_dump(mode="json"))
        return replaced

    async def unregister_client(self, client: StreamClient) -> None:
        await self.detach(client)
        if self._clients.get(client.id) is client:
            del self._clients[client.id]
        client.outbox.close()

    async def attach(self, client: StreamClient, symbol: str, timeframe: Timeframe) -> None:
        """Abonniert (Symbol, Timeframe) für den Client; ersetzt ein vorheriges Abo."""
        key: StreamKey = (symbol, timeframe)
        async with self._lock:
            if client.key == key:
                return
            await self._detach_locked(client)
            stream = await self._acquire_locked(key)
            stream.clients.add(client)
            client.key = key
            client.outbox.clear()
            client.outbox.put("status", StatusEvent(data=self.provider.status()).model_dump(mode="json"))
            client.outbox.put("subscribed", SubscribedEvent(symbol=symbol, timeframe=timeframe).model_dump(mode="json"))
            # Späteinsteiger sofort mit dem letzten bekannten Stand versorgen
            if stream.last_tick:
                client.outbox.put(("tick", symbol), stream.last_tick.model_dump(mode="json"))
            for time_key, candle_event in stream.last_candles.items():
                client.outbox.put(("candle", symbol, timeframe, time_key), candle_event.model_dump(mode="json"))

    async def detach(self, client: StreamClient) -> None:
        async with self._lock:
            await self._detach_locked(client)

    async def _detach_locked(self, client: StreamClient) -> None:
        key = client.key
        client.key = None
        if key is None:
            return
        stream = self._streams.get(key)
        if stream is None:
            return
        stream.clients.discard(client)
        await self._release_locked(key, stream)

    async def _acquire_locked(self, key: StreamKey) -> _Stream:
        stream = self._streams.get(key)
        if stream is None:
            stream = _Stream()
            self._streams[key] = stream
            symbol, timeframe = key
            stream.subscription = await self.provider.subscribe(
                symbol, timeframe, lambda event, k=key: self._on_event(k, event)
            )
        return stream

    async def _release_locked(self, key: StreamKey, stream: _Stream) -> None:
        if stream.clients or stream.listeners:
            return
        self._streams.pop(key, None)
        if stream.subscription is not None:
            try:
                await self.provider.unsubscribe(stream.subscription)
            except Exception:
                logger.exception("Abmelden vom Provider fehlgeschlagen")

    # -- Interne Listener (ohne WebSocket) ------------------------------------
    async def add_listener(
        self, symbol: str, timeframe: Timeframe, callback: Callable[[MarketEvent], None]
    ) -> tuple[StreamKey, Callable[[MarketEvent], None]]:
        """Abonniert (Symbol, Timeframe) für interne Dienste. Teilt sich das Provider-Abo mit den Browsern."""
        key: StreamKey = (symbol, timeframe)
        async with self._lock:
            stream = await self._acquire_locked(key)
            stream.listeners.add(callback)
        return key, callback

    async def remove_listener(self, handle: tuple[StreamKey, Callable[[MarketEvent], None]]) -> None:
        key, callback = handle
        async with self._lock:
            stream = self._streams.get(key)
            if stream is None:
                return
            stream.listeners.discard(callback)
            await self._release_locked(key, stream)

    # -- Provider-Callbacks ---------------------------------------------------
    def _on_status(self, status: ConnectionStatus) -> None:
        message = StatusEvent(data=status).model_dump(mode="json")
        for client in list(self._clients.values()):
            client.outbox.put("status", message)

    def _on_event(self, key: StreamKey, event: MarketEvent) -> None:
        stream = self._streams.get(key)
        if stream is None:
            return
        symbol, timeframe = key
        if isinstance(event, TickEvent):
            stream.last_tick = event
            out_key: tuple = ("tick", symbol)
        elif isinstance(event, CandleEvent):
            stream.last_candles[event.data.time] = event
            # nur die letzten Kerzen für Späteinsteiger vorhalten
            if len(stream.last_candles) > 3:
                for old in sorted(stream.last_candles)[:-3]:
                    del stream.last_candles[old]
            out_key = ("candle", symbol, timeframe, event.data.time)
        elif isinstance(event, ErrorEvent):
            out_key = ("error", symbol)
        else:  # pragma: no cover
            return
        message = event.model_dump(mode="json")
        if isinstance(event, CandleEvent):
            message["timeframe"] = timeframe.value
        for client in list(stream.clients):
            client.outbox.put(out_key, message)
        for callback in list(stream.listeners):
            try:
                callback(event)
            except Exception:
                logger.exception("Interner Listener fehlgeschlagen")
