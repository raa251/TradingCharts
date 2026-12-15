from __future__ import annotations

import time
from typing import Any, Callable

import pytest
from fastapi.testclient import TestClient

from app.auth import create_user
from app.db import Database
from app.indicators.base import Indicator, IndicatorContext, IndicatorMeta, IndicatorParam, IndicatorResult, Marker
from app.indicators.registry import IndicatorRegistry
from app.main import create_app
from app.models import Timeframe
from app.services.push import SendResult
from tests.fake_provider import BASE_TIME, FakeProvider, candle_event, tick_event
from tests.helpers import make_settings

PW = "ein langes passwort"


class FakeSender:
    def __init__(self) -> None:
        self.sent: list[tuple[dict, dict]] = []
        self.result = SendResult(ok=True)

    def send(self, subscription: dict[str, Any], payload: dict[str, Any]) -> SendResult:
        self.sent.append((subscription, payload))
        return self.result


class Flagger(Indicator):
    """Testindikator: Kaufsignal auf jeder Kerze mit close >= level."""

    meta = IndicatorMeta(
        id="flagger", name="Flagger", params=[IndicatorParam(name="level", type="float", default=140.0, min=0)]
    )

    def compute(self, ctx: IndicatorContext) -> IndicatorResult:
        level = ctx.params["level"]
        markers = [Marker(time=c.time, kind="buy", text="Flag", price=c.close) for c in ctx.candles if c.close >= level]
        return IndicatorResult(indicator_id="flagger", params=ctx.params, markers=markers)


def wait_until(fn: Callable[[], Any], timeout: float = 3.0, message: str = "Bedingung nicht erfüllt") -> Any:
    end = time.time() + timeout
    while time.time() < end:
        value = fn()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError(message)


@pytest.fixture
def db(tmp_path) -> Database:
    # Datei-DB statt In-Memory: der StaticPool teilt eine Verbindung zwischen Threads und ist für
    # die parallelen Schreibzugriffe von Engine und API ungeeignet (produktiv gibt es einen echten Pool).
    database = Database(f"sqlite:///{tmp_path / 'test.db'}")
    database.create_all()
    with database.session() as s:
        create_user(s, "a", PW)
        create_user(s, "b", PW)
    yield database
    database.dispose()


class Env:
    def __init__(self, db: Database) -> None:
        self.provider = FakeProvider()
        self.sender = FakeSender()
        registry = IndicatorRegistry()
        registry.register(Flagger())
        self.app = create_app(
            provider=self.provider,
            settings=make_settings(auth_enabled=True),
            database=db,
            indicators=registry,
            push_sender=self.sender,
        )
        self.clients: list[TestClient] = []

    def login(self, username: str) -> TestClient:
        """Meldet einen Benutzer an. Alle Clients teilen sich einen Event-Loop (Lifespan läuft nur einmal)."""
        c = TestClient(self.app)
        if self.clients:
            c.portal = self.clients[0].portal
        else:
            c.__enter__()
        self.clients.append(c)
        r = c.post("/api/auth/login", json={"username": username, "password": PW})
        assert r.status_code == 200, r.text
        return c

    def close(self) -> None:
        if self.clients:
            self.clients[0].__exit__(None, None, None)


@pytest.fixture
def env(db):
    e = Env(db)
    yield e
    e.close()


@pytest.fixture
def a(env):
    return env.login("a")


def price_alert(**over: Any) -> dict[str, Any]:
    body = {"type": "price", "symbol": "EURUSD", "config": {"direction": "above", "price": 1.105}}
    body.update(over)
    return body


def indicator_alert(**over: Any) -> dict[str, Any]:
    body = {
        "type": "indicator",
        "symbol": "EURUSD",
        "timeframes": ["M1"],
        "config": {"indicator_id": "flagger", "params": {"level": 140}},
        "repeat": "every",
        "cooldown_s": 0,
    }
    body.update(over)
    return body


# -- API ----------------------------------------------------------------------------------------


def test_requires_login(env):
    anon = TestClient(env.app)
    with anon:
        assert anon.get("/api/alerts").status_code == 401
        assert anon.post("/api/alerts", json=price_alert()).status_code == 401
        assert anon.get("/api/alert-events").status_code == 401
        assert anon.get("/api/push/config").status_code == 401


def test_create_list_patch_delete(a):
    r = a.post("/api/alerts", json=price_alert())
    assert r.status_code == 201, r.text
    alert = r.json()
    assert alert["name"] == "EURUSD > 1.105"
    assert alert["active"] is True and alert["repeat"] == "once" and alert["timeframes"] == []

    assert [x["id"] for x in a.get("/api/alerts").json()] == [alert["id"]]

    patched = a.patch(f"/api/alerts/{alert['id']}", json={"name": "Breakout", "repeat": "every", "cooldown_s": 300}).json()
    assert patched["name"] == "Breakout" and patched["repeat"] == "every" and patched["cooldown_s"] == 300

    assert a.delete(f"/api/alerts/{alert['id']}").status_code == 204
    assert a.get("/api/alerts").json() == []
    assert a.delete(f"/api/alerts/{alert['id']}").status_code == 404


def test_validation(a):
    cases = [
        price_alert(config={"direction": "sideways", "price": 1.1}),
        price_alert(config={"direction": "above", "price": 0}),
        price_alert(config={"direction": "above", "price": "viel"}),
        price_alert(config={"direction": "above"}),
        indicator_alert(timeframes=[]),
        indicator_alert(timeframes=["M1", "M5", "M15", "M30", "H1"]),
        indicator_alert(config={"indicator_id": "flagger", "params": {"level": -5}}),
        indicator_alert(config={"indicator_id": "flagger", "signals": ["jump"]}),
        indicator_alert(config={"params": {}}),
        {"type": "price", "symbol": "", "config": {"direction": "above", "price": 1}},
        {"type": "volume", "symbol": "EURUSD", "config": {}},
    ]
    for body in cases:
        r = a.post("/api/alerts", json=body)
        assert r.status_code == 422, (body, r.status_code, r.text)
    assert a.post("/api/alerts", json=indicator_alert(config={"indicator_id": "nope"})).status_code == 404
    assert a.post("/api/alerts", json=price_alert(symbol="NOPE")).status_code == 404
    assert a.get("/api/alerts").json() == []


def test_indicator_alert_resolves_params_and_dedupes_timeframes(a):
    r = a.post("/api/alerts", json=indicator_alert(timeframes=["M1", "H1", "M1"], config={"indicator_id": "flagger"}))
    assert r.status_code == 201, r.text
    alert = r.json()
    assert alert["timeframes"] == ["M1", "H1"]
    assert alert["config"] == {"indicator_id": "flagger", "params": {"level": 140.0}, "signals": ["buy", "sell"]}
    assert alert["name"] == "Flagger EURUSD M1/H1"


def test_alert_limit(a, monkeypatch):
    import app.api.alerts as alerts_api

    monkeypatch.setattr(alerts_api, "MAX_ALERTS_PER_USER", 2)
    assert a.post("/api/alerts", json=price_alert()).status_code == 201
    assert a.post("/api/alerts", json=price_alert()).status_code == 201
    assert a.post("/api/alerts", json=price_alert()).status_code == 422


def test_users_are_isolated(env):
    a, b = env.login("a"), env.login("b")
    alert_id = a.post("/api/alerts", json=price_alert()).json()["id"]
    assert b.get("/api/alerts").json() == []
    assert b.patch(f"/api/alerts/{alert_id}", json={"name": "x"}).status_code == 404
    assert b.delete(f"/api/alerts/{alert_id}").status_code == 404
    assert len(a.get("/api/alerts").json()) == 1


def test_unknown_symbol_is_accepted_while_source_is_offline(env, a):
    from app.models import ConnectionState

    env.provider.set_state(ConnectionState.DISCONNECTED, "MT5 aus")
    assert a.post("/api/alerts", json=price_alert(symbol="WHATEVER")).status_code == 201


# -- Web-Push ------------------------------------------------------------------------------------


def sub(endpoint: str = "https://push.example/abc") -> dict[str, Any]:
    return {"endpoint": endpoint, "keys": {"p256dh": "BPkey", "auth": "authsecret"}}


def test_push_config_and_subscribe(a):
    cfg = a.get("/api/push/config").json()
    assert cfg["enabled"] is True and len(cfg["public_key"]) > 60 and cfg["devices"] == 0

    assert a.post("/api/push/subscribe", json=sub()).status_code == 204
    assert a.post("/api/push/subscribe", json=sub()).status_code == 204  # idempotent
    assert a.get("/api/push/config").json()["devices"] == 1
    assert a.post("/api/push/subscribe", json=sub("http://insecure.example/x")).status_code == 422
    assert a.post("/api/push/subscribe", json={"endpoint": "https://x", "keys": {}}).status_code == 422

    assert a.post("/api/push/unsubscribe", json={"endpoint": "https://push.example/abc"}).status_code == 204
    assert a.get("/api/push/config").json()["devices"] == 0


def test_push_test_and_expired_subscription_cleanup(env, a):
    a.post("/api/push/subscribe", json=sub())
    assert a.post("/api/push/test").json() == {"sent": 1, "failed": 0}
    subscription, payload = env.sender.sent[-1]
    assert subscription["endpoint"] == "https://push.example/abc" and subscription["keys"]["auth"] == "authsecret"
    assert payload["title"] == "TradingCharts"

    env.sender.result = SendResult(ok=False, gone=True, error="HTTP 410")
    assert a.post("/api/push/test").json() == {"sent": 0, "failed": 1}
    assert a.get("/api/push/config").json()["devices"] == 0  # erloschenes Abo wurde entfernt


# -- Engine: Preisalarme ---------------------------------------------------------------------------


def test_price_alert_fires_on_cross_and_pushes(env, a):
    a.post("/api/push/subscribe", json=sub())
    alert = a.post("/api/alerts", json=price_alert()).json()

    env.provider.push(tick_event(bid=1.1000, ask=1.1002))  # Vorwert
    env.provider.push(tick_event(bid=1.1040, ask=1.1042))  # noch darunter
    time.sleep(0.2)
    assert a.get("/api/alert-events").json() == []

    env.provider.push(tick_event(bid=1.1060, ask=1.1062))  # kreuzt 1.105
    # Erst wird der Verlaufseintrag geschrieben, danach der Push gesendet und `pushed` nachgetragen.
    events = wait_until(
        lambda: (e := a.get("/api/alert-events").json()) and e[0]["pushed"] == 1 and e,
        message="Alarm wurde nicht ausgelöst oder nicht gepusht",
    )
    assert len(events) == 1
    assert events[0]["alert_id"] == alert["id"] and events[0]["symbol"] == "EURUSD"
    assert "über 1.105" in events[0]["message"]

    _, payload = wait_until(lambda: env.sender.sent[-1:] and env.sender.sent[-1])
    assert payload["body"] == events[0]["message"] and payload["url"].startswith("/?symbol=EURUSD")

    stored = a.get("/api/alerts").json()[0]
    assert stored["active"] is False and stored["trigger_count"] == 1  # "once" deaktiviert sich

    env.provider.push(tick_event(bid=1.1000, ask=1.1002))
    env.provider.push(tick_event(bid=1.1070, ask=1.1072))
    time.sleep(0.2)
    assert len(a.get("/api/alert-events").json()) == 1


def test_price_alert_needs_a_real_cross_not_just_being_above(env, a):
    a.post("/api/alerts", json=price_alert(config={"direction": "above", "price": 1.1}))
    env.provider.push(tick_event(bid=1.2000, ask=1.2002))  # schon darüber: erster Tick ist nur Vorwert
    env.provider.push(tick_event(bid=1.2010, ask=1.2012))
    time.sleep(0.25)
    assert a.get("/api/alert-events").json() == []


def test_price_alert_below_and_repeat_every(env, a):
    a.post("/api/alerts", json=price_alert(config={"direction": "below", "price": 1.1}, repeat="every", cooldown_s=0))
    for bid in (1.12, 1.09, 1.12, 1.09):
        env.provider.push(tick_event(bid=bid, ask=bid + 0.0002))
        time.sleep(0.05)
    events = wait_until(lambda: len(a.get("/api/alert-events").json()) == 2 and a.get("/api/alert-events").json())
    assert all("unter 1.1" in e["message"] for e in events)
    alert = a.get("/api/alerts").json()[0]
    assert alert["active"] is True and alert["trigger_count"] == 2


def test_cooldown_suppresses_repeated_triggers(env, a):
    a.post("/api/alerts", json=price_alert(config={"direction": "above", "price": 1.1}, repeat="every", cooldown_s=3600))
    for bid in (1.09, 1.11, 1.09, 1.11):
        env.provider.push(tick_event(bid=bid, ask=bid + 0.0002))
        time.sleep(0.05)
    wait_until(lambda: a.get("/api/alert-events").json())
    time.sleep(0.2)
    assert len(a.get("/api/alert-events").json()) == 1


def test_inactive_and_deleted_alerts_do_not_fire(env, a):
    first = a.post("/api/alerts", json=price_alert(config={"direction": "above", "price": 1.1})).json()
    second = a.post("/api/alerts", json=price_alert(config={"direction": "above", "price": 1.1})).json()
    a.patch(f"/api/alerts/{first['id']}", json={"active": False})
    a.delete(f"/api/alerts/{second['id']}")
    for bid in (1.09, 1.11):
        env.provider.push(tick_event(bid=bid, ask=bid + 0.0002))
        time.sleep(0.05)
    time.sleep(0.25)
    assert a.get("/api/alert-events").json() == []
    assert env.provider.subs == []  # keine unnötigen Provider-Abos mehr


def test_alerts_only_notify_their_owner(env):
    a, b = env.login("a"), env.login("b")
    a.post("/api/push/subscribe", json=sub("https://push.example/a"))
    b.post("/api/push/subscribe", json=sub("https://push.example/b"))
    a.post("/api/alerts", json=price_alert(config={"direction": "above", "price": 1.1}))
    for bid in (1.09, 1.11):
        env.provider.push(tick_event(bid=bid, ask=bid + 0.0002))
        time.sleep(0.05)
    wait_until(lambda: a.get("/api/alert-events").json())
    assert b.get("/api/alert-events").json() == []
    assert {s["endpoint"] for s, _ in env.sender.sent} == {"https://push.example/a"}


# -- Engine: Indikator-Alarme (mehrere Timeframes) ----------------------------------------------------


def close_current_bar(env: Env, tf: Timeframe = Timeframe.M1) -> None:
    """Simuliert den Kerzenwechsel: aktuelle Kerze wird abgeschlossen, eine neue läuft."""
    candles = [c.model_copy() for c in env.provider.candles]
    last = candles[-1].model_copy(update={"closed": True})
    new = last.model_copy(update={"time": last.time + tf.seconds, "closed": False})
    env.provider.candles = candles[:-1] + [last, new]
    env.provider.push(candle_event(tf=tf, time=last.time, close=last.close, closed=True))


def engine_state(a: TestClient, env: Env, alert_id: int) -> dict[str, int]:
    alerts = env.app.state.alerts._alerts
    return dict(alerts[alert_id].state) if alert_id in alerts else {}


def test_indicator_alert_fires_once_on_new_closed_candle_with_signal(env, a):
    a.post("/api/push/subscribe", json=sub())
    alert = a.post("/api/alerts", json=indicator_alert()).json()
    wait_until(lambda: engine_state(a, env, alert["id"]).get("M1"), message="Basislinie wurde nicht gesetzt")
    assert a.get("/api/alert-events").json() == []  # alte Signale lösen nichts aus

    close_current_bar(env)
    events = wait_until(lambda: a.get("/api/alert-events").json(), message="Indikator-Alarm wurde nicht ausgelöst")
    assert events[0]["timeframe"] == "M1"
    assert "Flag (Flagger)" in events[0]["message"] and events[0]["message"].startswith("EURUSD M1")
    # Push: Überschrift = Symbol + Indikatorname, Text = nur die Ausgabe des Indikators
    wait_until(lambda: env.sender.sent, message="Push wurde nicht gesendet")
    payload = env.sender.sent[-1][1]
    assert payload["title"] == "EURUSD · Flagger"
    assert payload["body"] and "@" not in payload["body"] and "Flagger" not in payload["body"]

    # dasselbe Kerzenende noch einmal gemeldet -> kein Doppelalarm
    env.provider.push(candle_event(tf=Timeframe.M1, time=BASE_TIME, close=149.5, closed=True))
    time.sleep(0.3)
    assert len(a.get("/api/alert-events").json()) == 1


def test_indicator_alert_without_new_signal_stays_quiet(env, a):
    alert = a.post("/api/alerts", json=indicator_alert(config={"indicator_id": "flagger", "params": {"level": 9999}})).json()
    wait_until(lambda: engine_state(a, env, alert["id"]).get("M1"))
    close_current_bar(env)
    time.sleep(0.4)
    assert a.get("/api/alert-events").json() == []


def test_multi_timeframe_alert_evaluates_each_timeframe_separately(env, a):
    alert = a.post("/api/alerts", json=indicator_alert(timeframes=["M1", "M5"])).json()
    wait_until(lambda: {"M1", "M5"} <= set(engine_state(a, env, alert["id"])), message="Basislinien fehlen")
    assert {s.timeframe for s in env.provider.subs} == {Timeframe.M1, Timeframe.M5}

    close_current_bar(env, Timeframe.M1)  # nur M1 wechselt die Kerze
    events = wait_until(lambda: a.get("/api/alert-events").json())
    time.sleep(0.2)
    events = a.get("/api/alert-events").json()
    assert [e["timeframe"] for e in events] == ["M1"]


def test_reactivating_an_alert_does_not_replay_missed_signals(env, a):
    alert = a.post("/api/alerts", json=indicator_alert()).json()
    wait_until(lambda: engine_state(a, env, alert["id"]).get("M1"))
    a.patch(f"/api/alerts/{alert['id']}", json={"active": False})
    close_current_bar(env)  # Signal entsteht, während der Alarm aus ist
    time.sleep(0.3)
    a.patch(f"/api/alerts/{alert['id']}", json={"active": True})
    wait_until(lambda: engine_state(a, env, alert["id"]).get("M1"))
    time.sleep(0.3)
    assert a.get("/api/alert-events").json() == []


def test_editing_condition_resets_baseline(env, a):
    alert = a.post("/api/alerts", json=indicator_alert()).json()
    wait_until(lambda: engine_state(a, env, alert["id"]).get("M1"))
    r = a.patch(f"/api/alerts/{alert['id']}", json={"timeframes": ["M5"]})
    assert r.status_code == 200 and r.json()["timeframes"] == ["M5"]
    wait_until(lambda: set(engine_state(a, env, alert["id"])) == {"M5"})
    assert {s.timeframe for s in env.provider.subs} == {Timeframe.M5}  # M1-Abo wurde freigegeben


def test_fresh_markers_ignores_silent_markers_even_if_info_selected():
    from app.services.alerts import fresh_markers

    ms = [
        Marker(time=10, kind="info", text="in", price=1.0),
        Marker(time=20, kind="info", text="out", price=1.0, silent=True),
        Marker(time=30, kind="buy", text="out buy", price=1.0, silent=True),
    ]
    got = fresh_markers(ms, 0, 100, {"buy", "sell", "info"})
    assert [m.text for m in got] == ["in"]
