from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.auth import create_user
from app.db import Database
from app.main import create_app
from tests.fake_provider import FakeProvider
from tests.helpers import make_settings

PW = "ein langes passwort"


@pytest.fixture
def db() -> Database:
    database = Database("sqlite://")
    database.create_all()
    with database.session() as s:
        create_user(s, "a", PW)
        create_user(s, "b", PW)
    return database


def client_for(db: Database, username: str) -> TestClient:
    app = create_app(provider=FakeProvider(), settings=make_settings(auth_enabled=True), database=db)
    c = TestClient(app)
    c.__enter__()
    assert c.post("/api/auth/login", json={"username": username, "password": PW}).status_code == 200
    return c


@pytest.fixture
def a(db):
    c = client_for(db, "a")
    yield c
    c.__exit__(None, None, None)


def test_requires_login(db):
    app = create_app(provider=FakeProvider(), settings=make_settings(auth_enabled=True), database=db)
    with TestClient(app) as c:
        assert c.get("/api/favorites").status_code == 401
        assert c.put("/api/favorites/EURUSD").status_code == 401
        assert c.get("/api/settings").status_code == 401


def test_favorites_add_remove_idempotent_and_ordered(a):
    assert a.get("/api/favorites").json() == []
    assert a.put("/api/favorites/EURUSD").json() == ["EURUSD"]
    assert a.put("/api/favorites/XAUUSD").json() == ["EURUSD", "XAUUSD"]
    assert a.put("/api/favorites/EURUSD").json() == ["EURUSD", "XAUUSD"]  # kein Duplikat
    assert a.delete("/api/favorites/EURUSD").json() == ["XAUUSD"]
    assert a.delete("/api/favorites/NICHT_DA").json() == ["XAUUSD"]


def test_favorites_reorder(a):
    for s in ("A", "B", "C"):
        a.put(f"/api/favorites/{s}")
    assert a.put("/api/favorites", json={"symbols": ["C", "A", "UNBEKANNT", "A"]}).json() == ["C", "A", "B"]


def test_favorites_are_per_user(db, a):
    a.put("/api/favorites/EURUSD")
    b = client_for(db, "b")
    try:
        assert b.get("/api/favorites").json() == []
        b.put("/api/favorites/XAUUSD")
        assert a.get("/api/favorites").json() == ["EURUSD"]
    finally:
        b.__exit__(None, None, None)


def test_favorite_symbol_validation(a):
    assert a.put("/api/favorites/%20").status_code == 422
    assert a.put("/api/favorites/" + "X" * 65).status_code == 422


def test_settings_roundtrip_allowlist_and_limits(a):
    assert a.get("/api/settings").json() == {}
    value = [{"id": "sma", "params": {"period": 50}}]
    assert a.put("/api/settings/indicators", json={"value": value}).status_code == 200
    assert a.get("/api/settings").json() == {"indicators": value}
    a.put("/api/settings/indicators", json={"value": []})
    assert a.get("/api/settings").json() == {"indicators": []}
    assert a.put("/api/settings/beliebig", json={"value": 1}).status_code == 404
    assert a.put("/api/settings/view", json={"value": "x" * 30_000}).status_code == 413


def test_settings_are_per_user(db, a):
    a.put("/api/settings/view", json={"value": {"symbol": "EURUSD"}})
    b = client_for(db, "b")
    try:
        assert b.get("/api/settings").json() == {}
    finally:
        b.__exit__(None, None, None)
