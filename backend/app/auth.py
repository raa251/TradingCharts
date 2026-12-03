"""Login, Sessions und Zugriffsschutz.

- Ein Benutzer (per CLI angelegt), Passwort als scrypt-Hash in der DB.
- Login setzt ein zufälliges Token als HttpOnly-Cookie (SameSite=Lax, Secure bei HTTPS);
  in der DB liegt nur dessen SHA-256-Hash.
- Alle /api-Routen außer /api/health und /api/auth/login sowie /ws/market erfordern eine Session.
- Zustandsändernde Requests mit fremdem Origin werden abgelehnt (CSRF-Zusatzschutz).
"""

from __future__ import annotations

import time
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Callable, Iterator, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db_models import AuthSession, User
from app.security import (
    DUMMY_HASH,
    MIN_PASSWORD_LENGTH,
    hash_password,
    hash_token,
    new_session_token,
    verify_password,
)

SESSION_COOKIE = "tc_session"
LOCAL_USERNAME = "local"


@dataclass(frozen=True)
class AuthUser:
    id: int
    username: str


def unauthorized() -> HTTPException:
    return HTTPException(status_code=401, detail={"error": "unauthorized", "message": "Nicht angemeldet"})


# -- Origin-Prüfung -------------------------------------------------------------


def origin_allowed(origin: Optional[str], host: Optional[str], settings: Settings) -> bool:
    """Fehlender Origin (kein Browser) ist erlaubt. Sonst: in der Liste oder identisch mit dem Host."""
    if origin is None:
        return True
    if origin in settings.cors_origins:
        return True
    return bool(host) and urlparse(origin).netloc == host


# -- Benutzer / Sessions --------------------------------------------------------


def create_user(db: Session, username: str, password: str, now: Optional[int] = None) -> User:
    username = username.strip()
    if not username or len(username) > 64:
        raise ValueError("Benutzername muss 1–64 Zeichen lang sein")
    if len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"Passwort muss mindestens {MIN_PASSWORD_LENGTH} Zeichen lang sein")
    if db.scalar(select(User).where(User.username == username)):
        raise ValueError(f"Benutzer '{username}' existiert bereits")
    user = User(username=username, password_hash=hash_password(password), created_at=now or int(time.time()))
    db.add(user)
    db.flush()
    return user


def set_password(db: Session, username: str, password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"Passwort muss mindestens {MIN_PASSWORD_LENGTH} Zeichen lang sein")
    user = db.scalar(select(User).where(User.username == username))
    if user is None:
        raise ValueError(f"Benutzer '{username}' existiert nicht")
    user.password_hash = hash_password(password)
    # alle bestehenden Sessions beenden
    db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))


def start_session(db: Session, user: User, ttl_s: int, user_agent: Optional[str], now: Optional[float] = None) -> str:
    now_i = int(now if now is not None else time.time())
    db.execute(delete(AuthSession).where(AuthSession.expires_at < now_i))  # Aufräumen
    token = new_session_token()
    db.add(
        AuthSession(
            token_hash=hash_token(token),
            user_id=user.id,
            created_at=now_i,
            expires_at=now_i + ttl_s,
            user_agent=(user_agent or "")[:256] or None,
        )
    )
    return token


def lookup_session(db: Session, token: str, ttl_s: int, now: Optional[float] = None) -> Optional[AuthUser]:
    now_i = int(now if now is not None else time.time())
    row = db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_token(token)))
    if row is None or row.expires_at < now_i:
        return None
    user = db.get(User, row.user_id)
    if user is None:
        return None
    if row.expires_at - now_i < ttl_s // 2:  # gleitende Verlängerung
        row.expires_at = now_i + ttl_s
    return AuthUser(id=user.id, username=user.username)


def end_session(db: Session, token: str) -> None:
    db.execute(delete(AuthSession).where(AuthSession.token_hash == hash_token(token)))


def _local_user(db: Session) -> AuthUser:
    user = db.scalar(select(User).where(User.username == LOCAL_USERNAME))
    if user is None:
        user = User(username=LOCAL_USERNAME, password_hash="!", created_at=int(time.time()))
        db.add(user)
        db.flush()
    return AuthUser(id=user.id, username=user.username)


def authenticate_token(db: Session, settings: Settings, token: Optional[str]) -> Optional[AuthUser]:
    """Gemeinsame Prüfung für REST (Dependency) und WebSocket."""
    if not settings.auth_enabled:
        return _local_user(db)
    if not token:
        return None
    return lookup_session(db, token, settings.session_ttl_days * 86400)


# -- Login-Drosselung -----------------------------------------------------------


class LoginThrottle:
    """Begrenzt fehlgeschlagene Logins pro Schlüssel (IP und Benutzername) im Zeitfenster."""

    def __init__(self, max_failures: int, window_s: int, clock: Callable[[], float] = time.time) -> None:
        self.max_failures = max_failures
        self.window_s = window_s
        self._clock = clock
        self._failures: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, key: str) -> deque[float]:
        events = self._failures[key]
        cutoff = self._clock() - self.window_s
        while events and events[0] <= cutoff:
            events.popleft()
        if not events:
            self._failures.pop(key, None)
            return deque()
        return events

    def retry_after(self, *keys: str) -> int:
        """Sekunden bis zur nächsten erlaubten Anmeldung, 0 wenn nicht gesperrt."""
        wait = 0.0
        for key in keys:
            events = self._prune(key)
            if len(events) >= self.max_failures:
                wait = max(wait, events[0] + self.window_s - self._clock())
        return int(wait) + 1 if wait > 0 else 0

    def record_failure(self, *keys: str) -> None:
        for key in keys:
            self._failures[key].append(self._clock())

    def reset(self, *keys: str) -> None:
        for key in keys:
            self._failures.pop(key, None)


# -- Dependencies ---------------------------------------------------------------


def get_db(request: Request) -> Iterator[Session]:
    with request.app.state.db.session() as session:
        yield session


def require_user(request: Request, db: Session = Depends(get_db)) -> AuthUser:
    user = authenticate_token(db, request.app.state.settings, request.cookies.get(SESSION_COOKIE))
    if user is None:
        raise unauthorized()
    return user


# -- Endpunkte ------------------------------------------------------------------

router = APIRouter(prefix="/api/auth")


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class MeResponse(BaseModel):
    username: str
    auth_enabled: bool


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


@router.post("/login", response_model=MeResponse)
def login(body: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)) -> MeResponse:
    settings: Settings = request.app.state.settings
    throttle: LoginThrottle = request.app.state.login_throttle
    keys = (f"ip:{_client_ip(request)}", f"user:{body.username.lower()}")

    wait = throttle.retry_after(*keys)
    if wait:
        raise HTTPException(
            status_code=429,
            detail={"error": "too_many_attempts", "message": "Zu viele Fehlversuche. Bitte später erneut versuchen."},
            headers={"Retry-After": str(wait)},
        )

    user = db.scalar(select(User).where(User.username == body.username))
    ok = verify_password(body.password, user.password_hash if user else DUMMY_HASH)
    if user is None or not ok:
        throttle.record_failure(*keys)
        raise HTTPException(
            status_code=401, detail={"error": "invalid_credentials", "message": "Benutzername oder Passwort falsch"}
        )

    throttle.reset(*keys)
    ttl = settings.session_ttl_days * 86400
    token = start_session(db, user, ttl, request.headers.get("user-agent"))
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=ttl,
        httponly=True,
        samesite="lax",
        secure=request.url.scheme == "https",
        path="/",
    )
    return MeResponse(username=user.username, auth_enabled=settings.auth_enabled)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db: Session = Depends(get_db)) -> None:
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        end_session(db, token)
    response.delete_cookie(SESSION_COOKIE, path="/")


@router.get("/me", response_model=MeResponse)
def me(request: Request, user: AuthUser = Depends(require_user)) -> MeResponse:
    return MeResponse(username=user.username, auth_enabled=request.app.state.settings.auth_enabled)
