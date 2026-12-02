"""WebSocket /ws/market

Client -> Server (JSON):
  {"op": "subscribe", "symbol": "EURUSD", "timeframe": "M1"}   (ersetzt ein vorheriges Abo)
  {"op": "unsubscribe"}
  {"op": "ping"}

Server -> Client (JSON):
  {"type": "status", "data": ConnectionStatus}
  {"type": "subscribed", "symbol", "timeframe"}
  {"type": "tick", "symbol", "data": Tick}
  {"type": "candle", "symbol", "timeframe", "data": Candle}   (closed=false: laufende Kerze)
  {"type": "error", "symbol", "code", "message"}
  {"type": "pong"}

Pro `client_id` ist nur eine Verbindung aktiv; eine neue ersetzt die alte (Close-Code 4000).
"""

from __future__ import annotations

import asyncio
import logging
from typing import Literal, Optional

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field, ValidationError

from app.models import Timeframe
from app.services.market import MarketService, StreamClient

logger = logging.getLogger(__name__)
router = APIRouter()

MAX_MESSAGE_BYTES = 4096


class ClientMessage(BaseModel):
    op: Literal["subscribe", "unsubscribe", "ping"]
    symbol: Optional[str] = Field(default=None, min_length=1, max_length=64)
    timeframe: Optional[Timeframe] = None


async def _sender(ws: WebSocket, client: StreamClient) -> None:
    while True:
        batch = await client.outbox.get_batch()
        if batch is None:
            break
        for message in batch:
            await ws.send_json(message)
    try:
        await ws.close(code=client.close_code)
    except RuntimeError:
        pass


@router.websocket("/ws/market")
async def market_ws(ws: WebSocket, client_id: Optional[str] = Query(None, max_length=64)) -> None:
    allowed = ws.app.state.settings.cors_origins
    origin = ws.headers.get("origin")
    if origin is not None and origin not in allowed:
        logger.warning("WebSocket von nicht erlaubter Origin abgelehnt: %s", origin)
        await ws.close(code=4403)
        return

    service: MarketService = ws.app.state.market
    await ws.accept()
    client = StreamClient(id=client_id) if client_id else StreamClient()
    service.register_client(client)
    sender = asyncio.create_task(_sender(ws, client))

    try:
        while True:
            raw = await ws.receive_text()
            if len(raw) > MAX_MESSAGE_BYTES:
                client.outbox.put("error", {"type": "error", "code": "message_too_large", "message": "Nachricht zu groß"})
                continue
            try:
                msg = ClientMessage.model_validate_json(raw)
            except ValidationError:
                client.outbox.put("error", {"type": "error", "code": "bad_message", "message": "Ungültige Nachricht"})
                continue

            if msg.op == "ping":
                client.outbox.put("pong", {"type": "pong"})
            elif msg.op == "unsubscribe":
                await service.detach(client)
            elif msg.op == "subscribe":
                if not msg.symbol or msg.timeframe is None:
                    client.outbox.put(
                        "error",
                        {"type": "error", "code": "bad_message", "message": "subscribe benötigt symbol und timeframe"},
                    )
                    continue
                await service.attach(client, msg.symbol, msg.timeframe)
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("WebSocket-Fehler (client=%s)", client.id)
    finally:
        await service.unregister_client(client)
        sender.cancel()
        await asyncio.gather(sender, return_exceptions=True)
