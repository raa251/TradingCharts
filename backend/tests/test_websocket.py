from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.main import create_app
from app.models import ConnectionState, Timeframe
from tests.fake_provider import BASE_TIME, FakeProvider, candle_event, tick_event


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
def client(provider):
    app = create_app(provider=provider, settings=Settings(_env_file=None))
    with TestClient(app) as c:
        yield c


def recv_type(ws, type_: str, limit: int = 20) -> dict:
    for _ in range(limit):
        msg = ws.receive_json()
        if msg["type"] == type_:
            return msg
    raise AssertionError(f"Keine Nachricht vom Typ {type_} empfangen")


def subscribe(ws, symbol="EURUSD", tf="M1") -> None:
    ws.send_json({"op": "subscribe", "symbol": symbol, "timeframe": tf})
    recv_type(ws, "subscribed")


def test_initial_status_message(client):
    with client.websocket_connect("/ws/market") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "status" and msg["data"]["state"] == "connected"


def test_ping_pong(client):
    with client.websocket_connect("/ws/market") as ws:
        ws.send_json({"op": "ping"})
        recv_type(ws, "pong")


def test_tick_and_candle_updates(client, provider):
    with client.websocket_connect("/ws/market") as ws:
        subscribe(ws)
        provider.push(tick_event(bid=1.2345))
        tick = recv_type(ws, "tick")
        assert tick["symbol"] == "EURUSD" and tick["data"]["bid"] == 1.2345

        provider.push(candle_event(close=1.15, closed=False))
        c = recv_type(ws, "candle")
        assert c["timeframe"] == "M1" and c["data"]["time"] == BASE_TIME
        assert c["data"]["close"] == 1.15 and c["data"]["closed"] is False

        # laufende Kerze wird ersetzt, nicht neu angelegt (gleicher Zeitstempel)
        provider.push(candle_event(close=1.16, closed=False))
        c2 = recv_type(ws, "candle")
        assert c2["data"]["time"] == BASE_TIME and c2["data"]["close"] == 1.16

        # abgeschlossen + neue Kerze
        provider.push(candle_event(close=1.17, closed=True))
        provider.push(candle_event(time=BASE_TIME + 60, close=1.17, closed=False))
        seen = {recv_type(ws, "candle")["data"]["time"] for _ in range(2)}
        assert seen == {BASE_TIME, BASE_TIME + 60}


def test_events_for_other_symbols_and_timeframes_are_not_delivered(client, provider):
    with client.websocket_connect("/ws/market") as ws:
        subscribe(ws, "EURUSD", "M1")
        provider.push(tick_event("XAUUSD", 2000, 2000.3))
        provider.push(candle_event("EURUSD", Timeframe.M5))
        provider.push(tick_event("EURUSD", bid=1.5, ask=1.5002))
        tick = recv_type(ws, "tick")  # erste Tick-Nachricht muss die EURUSD-Nachricht sein
        assert tick["symbol"] == "EURUSD" and tick["data"]["bid"] == 1.5


def test_switch_subscription_releases_provider_subscription(client, provider):
    with client.websocket_connect("/ws/market") as ws:
        subscribe(ws, "EURUSD", "M1")
        assert [(s.symbol, s.timeframe) for s in provider.subs] == [("EURUSD", Timeframe.M1)]
        subscribe(ws, "XAUUSD", "H1")
        assert [(s.symbol, s.timeframe) for s in provider.subs] == [("XAUUSD", Timeframe.H1)]
        ws.send_json({"op": "unsubscribe"})
        ws.send_json({"op": "ping"})
        recv_type(ws, "pong")
        assert provider.subs == []
    # Verbindung zu -> keine Abos mehr
    assert provider.subs == []


def test_shared_provider_subscription_between_clients(client, provider):
    with client.websocket_connect("/ws/market?client_id=a") as a, client.websocket_connect("/ws/market?client_id=b") as b:
        subscribe(a)
        subscribe(b)
        assert len(provider.subs) == 1  # ein Provider-Abo für beide Clients
        provider.push(tick_event(bid=1.9))
        assert recv_type(a, "tick")["data"]["bid"] == 1.9
        assert recv_type(b, "tick")["data"]["bid"] == 1.9


def test_late_joiner_gets_last_known_state(client, provider):
    with client.websocket_connect("/ws/market?client_id=a") as a:
        subscribe(a)
        provider.push(tick_event(bid=1.7))
        provider.push(candle_event(close=1.7))
        recv_type(a, "tick")
        recv_type(a, "candle")
        with client.websocket_connect("/ws/market?client_id=b") as b:
            subscribe(b)
            assert recv_type(b, "tick")["data"]["bid"] == 1.7
            assert recv_type(b, "candle")["data"]["close"] == 1.7


def test_same_client_id_replaces_old_connection(client, provider):
    with client.websocket_connect("/ws/market?client_id=tab1") as old:
        subscribe(old)
        with client.websocket_connect("/ws/market?client_id=tab1") as new:
            new.receive_json()  # status
            with pytest.raises(WebSocketDisconnect) as exc:
                for _ in range(10):
                    old.receive_json()
            assert exc.value.code == 4000
            subscribe(new)
            assert len(provider.subs) == 1


def test_status_changes_are_broadcast(client, provider):
    with client.websocket_connect("/ws/market") as ws:
        ws.receive_json()
        provider.set_state(ConnectionState.DISCONNECTED, "MT5 getrennt")
        msg = recv_type(ws, "status")
        assert msg["data"]["state"] == "disconnected" and msg["data"]["message"] == "MT5 getrennt"
        provider.set_state(ConnectionState.CONNECTED)
        assert recv_type(ws, "status")["data"]["state"] == "connected"


def test_invalid_messages_do_not_kill_connection(client):
    with client.websocket_connect("/ws/market") as ws:
        ws.send_text("kein json")
        assert recv_type(ws, "error")["code"] == "bad_message"
        ws.send_json({"op": "subscribe", "symbol": "EURUSD"})  # timeframe fehlt
        assert recv_type(ws, "error")["code"] == "bad_message"
        ws.send_json({"op": "subscribe", "symbol": "EURUSD", "timeframe": "W1"})
        assert recv_type(ws, "error")["code"] == "bad_message"
        ws.send_json({"op": "ping"})
        recv_type(ws, "pong")


def test_foreign_origin_is_rejected(client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws/market", headers={"origin": "http://evil.example"}):
            pass
    assert exc.value.code == 4403


def test_allowed_origin_is_accepted(client):
    with client.websocket_connect("/ws/market", headers={"origin": "http://localhost:3000"}) as ws:
        assert ws.receive_json()["type"] == "status"
