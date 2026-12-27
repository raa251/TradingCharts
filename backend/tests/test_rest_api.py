from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from tests.helpers import make_settings
from app.main import create_app
from app.models import ConnectionState
from tests.fake_provider import BASE_TIME, FakeProvider


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
def client(provider):
    app = create_app(provider=provider, settings=make_settings())
    with TestClient(app) as c:
        yield c


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_status(client):
    data = client.get("/api/market/status").json()
    assert data["state"] == "connected" and data["read_only"] is True
    assert "login" not in data  # keine Zugangsdaten


def test_timeframes(client):
    assert client.get("/api/market/timeframes").json() == ["M1", "M5", "M15", "M30", "H1", "H4", "D1"]


def test_symbols_filter_and_sort(client):
    names = [s["name"] for s in client.get("/api/market/symbols").json()]
    assert names == ["EURUSD", "XAUUSD", "BTCUSD"]  # sichtbare zuerst
    assert [s["name"] for s in client.get("/api/market/symbols?visible_only=true").json()] == ["EURUSD", "XAUUSD"]
    assert [s["name"] for s in client.get("/api/market/symbols?search=gold").json()] == ["XAUUSD"]
    assert len(client.get("/api/market/symbols?limit=1").json()) == 1


def test_candles_default_and_count(client):
    body = client.get("/api/market/candles", params={"symbol": "EURUSD", "timeframe": "M1"}).json()
    assert body["symbol"] == "EURUSD" and body["timeframe"] == "M1"
    assert len(body["candles"]) == 50
    assert body["candles"][-1]["closed"] is False
    assert body["candles"][-1]["time"] == BASE_TIME
    assert body["server_utc_offset_seconds"] == 0
    assert len(client.get("/api/market/candles", params={"symbol": "EURUSD", "count": 10}).json()["candles"]) == 10


def test_candles_before(client):
    first_page = client.get("/api/market/candles", params={"symbol": "EURUSD", "count": 10}).json()["candles"]
    older = client.get(
        "/api/market/candles", params={"symbol": "EURUSD", "count": 5, "before": first_page[0]["time"]}
    ).json()["candles"]
    assert len(older) == 5 and older[-1]["time"] < first_page[0]["time"]


def test_candles_count_is_capped(client, provider):
    provider.candles = provider.candles * 1  # unverändert
    body = client.get("/api/market/candles", params={"symbol": "EURUSD", "count": 999999}).json()
    assert len(body["candles"]) == 50  # Provider liefert nur 50; Limit greift ohne Fehler


def test_candles_validation_errors(client):
    assert client.get("/api/market/candles", params={"symbol": "EURUSD", "timeframe": "W1"}).status_code == 422
    assert client.get("/api/market/candles").status_code == 422
    assert client.get("/api/market/candles", params={"symbol": "EURUSD", "count": 0}).status_code == 422


def test_candles_unknown_symbol_is_404(client):
    r = client.get("/api/market/candles", params={"symbol": "NOPE"})
    assert r.status_code == 404 and r.json()["error"] == "symbol_not_found"


def test_provider_unavailable_gives_503_not_500(client, provider):
    provider.set_state(ConnectionState.DISCONNECTED, "MT5 nicht gestartet")
    r = client.get("/api/market/candles", params={"symbol": "EURUSD"})
    assert r.status_code == 503
    assert r.json() == {"error": "provider_unavailable", "message": "MT5 nicht gestartet"}
    assert client.get("/api/market/symbols").status_code == 503
    # Status-Endpunkt und Health bleiben erreichbar
    assert client.get("/api/market/status").json()["state"] == "disconnected"
    assert client.get("/api/health").status_code == 200


def test_tick(client, provider):
    assert client.get("/api/market/tick", params={"symbol": "EURUSD"}).status_code == 404  # noch kein Tick
    from tests.fake_provider import tick_event

    provider.tick = tick_event().data
    body = client.get("/api/market/tick", params={"symbol": "EURUSD"}).json()
    assert body["bid"] == 1.1 and body["ask"] == 1.1002


def test_indicators_list_and_compute(client):
    metas = client.get("/api/indicators").json()
    assert {"sma", "ema", "rsi", "htf_ema", "ma_cross", "fvg"} <= {m["id"] for m in metas}
    assert all(m["source"] == "builtin" for m in metas)
    r = client.post(
        "/api/indicators/sma/compute",
        json={"symbol": "EURUSD", "timeframe": "M1", "count": 50, "params": {"period": 5}},
    )
    assert r.status_code == 200
    series = r.json()["series"][0]
    assert series["name"] == "SMA 5" and len(series["points"]) == 46
    # Kerzen 100.5..: SMA(5) der ersten fünf Schlusskurse = 102.5
    assert series["points"][0]["value"] == pytest.approx(102.5)


def test_indicator_errors(client):
    assert client.post("/api/indicators/nope/compute", json={"symbol": "EURUSD"}).status_code == 404
    r = client.post("/api/indicators/sma/compute", json={"symbol": "EURUSD", "params": {"period": 0}})
    assert r.status_code == 422


def test_cors_only_for_allowed_origin(client):
    ok = client.get("/api/health", headers={"Origin": "http://localhost:3000"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:3000"
    bad = client.get("/api/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in bad.headers


def test_version_endpoint(client):
    data = client.get("/api/version").json()
    assert data["version"] and "commit" in data and "dirty" in data
