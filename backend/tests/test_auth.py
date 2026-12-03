from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.websockets import WebSocketDisconnect

from app.auth import SESSION_COOKIE, LoginThrottle, create_user, set_password
from app.db import Database
from app.db_models import AuthSession, User
from app.main import create_app
from app.security import hash_password, verify_password
from tests.fake_provider import FakeProvider
from tests.helpers import make_settings

PASSWORD = "correct horse battery"


@pytest.fixture
def db() -> Database:
    database = Database("sqlite://")
    database.create_all()
    with database.session() as s:
        create_user(s, "raaa", PASSWORD)
    return database


def make_client(db: Database, base_url: str = "http://testserver", **settings) -> TestClient:
    app = create_app(provider=FakeProvider(), settings=make_settings(auth_enabled=True, **settings), database=db)
    return TestClient(app, base_url=base_url)


@pytest.fixture
def client(db):
    with make_client(db) as c:
        yield c


def login(c: TestClient, password: str = PASSWORD, username: str = "raaa"):
    return c.post("/api/auth/login", json={"username": username, "password": password})


# -- Passwörter -----------------------------------------------------------------


def test_password_hash_roundtrip_and_no_plaintext(db):
    stored = hash_password("geheim-geheim-1")
    assert "geheim" not in stored and stored.startswith("scrypt$")
    assert verify_password("geheim-geheim-1", stored)
    assert not verify_password("falsch", stored)
    assert not verify_password("x", "kaputt")
    with db.session() as s:
        assert PASSWORD not in s.scalar(select(User.password_hash))


def test_user_rules(db):
    with db.session() as s:
        with pytest.raises(ValueError, match="mindestens"):
            create_user(s, "zweiter", "kurz")
        with pytest.raises(ValueError, match="existiert bereits"):
            create_user(s, "raaa", PASSWORD)


# -- Zugriffsschutz ---------------------------------------------------------------


def test_health_is_public_everything_else_requires_login(client):
    assert client.get("/api/health").status_code == 200
    for path in ("/api/market/status", "/api/market/symbols", "/api/market/timeframes", "/api/indicators", "/api/auth/me"):
        r = client.get(path)
        assert r.status_code == 401, path
        assert r.json()["detail"]["error"] == "unauthorized"
    assert client.post("/api/indicators/sma/compute", json={"symbol": "EURUSD"}).status_code == 401


def test_login_logout_flow(client):
    r = login(client)
    assert r.status_code == 200 and r.json() == {"username": "raaa", "auth_enabled": True}
    assert client.get("/api/market/status").status_code == 200
    assert client.get("/api/auth/me").json()["username"] == "raaa"

    assert client.post("/api/auth/logout").status_code == 204
    assert client.get("/api/market/status").status_code == 401


def test_cookie_flags(db):
    with make_client(db) as c:
        header = login(c).headers["set-cookie"].lower()
        assert "httponly" in header and "samesite=lax" in header and "secure" not in header
    with make_client(db, base_url="https://testserver") as c:  # HTTPS (z. B. Tailscale Serve)
        assert "secure" in login(c).headers["set-cookie"].lower()


def test_token_is_stored_only_as_hash(client, db):
    login(client)
    token = client.cookies.get(SESSION_COOKIE)
    with db.session() as s:
        row = s.scalar(select(AuthSession))
        assert row.token_hash != token and len(row.token_hash) == 64


def test_wrong_credentials_are_indistinguishable(client):
    a = login(client, password="falsch-falsch-1")
    b = login(client, username="unbekannt")
    assert a.status_code == b.status_code == 401
    assert a.json() == b.json()
    assert SESSION_COOKIE not in client.cookies


def test_login_is_throttled_after_repeated_failures(db):
    with make_client(db, login_max_failures=3) as c:
        for _ in range(3):
            assert login(c, password="falsch-falsch-1").status_code == 401
        blocked = login(c)  # selbst das richtige Passwort wird jetzt abgelehnt
        assert blocked.status_code == 429 and int(blocked.headers["retry-after"]) > 0


def test_throttle_window_expires():
    now = [1000.0]
    t = LoginThrottle(2, 60, clock=lambda: now[0])
    t.record_failure("k")
    t.record_failure("k")
    assert t.retry_after("k") > 0
    now[0] += 61
    assert t.retry_after("k") == 0


def test_expired_session_is_rejected(client, db):
    login(client)
    with db.session() as s:
        row = s.scalar(select(AuthSession))
        row.expires_at = 1
    assert client.get("/api/market/status").status_code == 401


def test_password_change_ends_sessions(client, db):
    login(client)
    with db.session() as s:
        set_password(s, "raaa", "ein ganz neues passwort")
    assert client.get("/api/market/status").status_code == 401
    assert login(client).status_code == 401
    assert login(client, password="ein ganz neues passwort").status_code == 200


# -- CSRF / Origin ----------------------------------------------------------------


def test_cross_origin_post_is_rejected(client):
    r = client.post(
        "/api/auth/login",
        json={"username": "raaa", "password": PASSWORD},
        headers={"Origin": "http://evil.example"},
    )
    assert r.status_code == 403 and r.json()["error"] == "forbidden_origin"


def test_same_host_and_allowed_origin_post_is_accepted(client):
    body = {"username": "raaa", "password": PASSWORD}
    assert client.post("/api/auth/login", json=body, headers={"Origin": "http://testserver"}).status_code == 200
    assert client.post("/api/auth/login", json=body, headers={"Origin": "http://localhost:3000"}).status_code == 200


# -- WebSocket ----------------------------------------------------------------------


def test_websocket_requires_login(client):
    with client.websocket_connect("/ws/market") as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
        assert exc.value.code == 4401

    login(client)
    with client.websocket_connect("/ws/market") as ws:
        assert ws.receive_json()["type"] == "status"


def test_websocket_same_host_origin_allowed(client):
    login(client)
    with client.websocket_connect("/ws/market", headers={"origin": "https://pc.tailnet.ts.net", "host": "pc.tailnet.ts.net"}) as ws:
        assert ws.receive_json()["type"] == "status"
    with pytest.raises(WebSocketDisconnect) as exc:
        with client.websocket_connect("/ws/market", headers={"origin": "https://evil.example"}):
            pass
    assert exc.value.code == 4403
