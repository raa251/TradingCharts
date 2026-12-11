"""Benutzerdaten: Favoriten und geräteübergreifende Einstellungen."""

from __future__ import annotations

import json
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.auth import AuthUser, get_db, require_user
from app.db_models import Favorite, UserSetting

router = APIRouter(prefix="/api")

MAX_FAVORITES = 200
MAX_SETTING_BYTES = 20_000
# Nur bekannte Schlüssel (mit eigener Größengrenze): verhindert, dass der Client beliebige Daten ablegt.
SETTING_LIMITS: dict[str, int] = {
    "indicators": MAX_SETTING_BYTES,
    "view": MAX_SETTING_BYTES,
    "chartTheme": 2_000,  # Farben und Gitter des Charts
    "prefs": 1_000,  # allgemeine Einstellungen (Backtest-Pausen, Zeitzone)
    "riskAccount": 500,  # Kontostand/Risiko für den Positionsrechner
    "drawings": 300_000,  # Zeichnungen (Linien, Boxen, ...) aller Symbole
}
SETTING_KEYS = set(SETTING_LIMITS)


def _favorites(db: Session, user: AuthUser) -> list[str]:
    rows = db.scalars(select(Favorite).where(Favorite.user_id == user.id).order_by(Favorite.position, Favorite.id))
    return [f.symbol for f in rows]


def _check_symbol(symbol: str) -> str:
    symbol = symbol.strip()
    if not symbol or len(symbol) > 64:
        raise HTTPException(status_code=422, detail={"error": "invalid_symbol", "message": "Ungültiges Symbol"})
    return symbol


@router.get("/favorites", response_model=list[str])
def list_favorites(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[str]:
    return _favorites(db, user)


@router.put("/favorites/{symbol}", response_model=list[str])
def add_favorite(symbol: str, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[str]:
    symbol = _check_symbol(symbol)
    exists = db.scalar(select(Favorite).where(Favorite.user_id == user.id, Favorite.symbol == symbol))
    if exists is None:
        count = db.scalar(select(func.count()).select_from(Favorite).where(Favorite.user_id == user.id)) or 0
        if count >= MAX_FAVORITES:
            raise HTTPException(status_code=422, detail={"error": "too_many", "message": "Zu viele Favoriten"})
        last = db.scalar(select(func.max(Favorite.position)).where(Favorite.user_id == user.id))
        db.add(Favorite(user_id=user.id, symbol=symbol, position=(last if last is not None else -1) + 1))
        db.flush()
    return _favorites(db, user)


@router.delete("/favorites/{symbol}", response_model=list[str])
def remove_favorite(symbol: str, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> list[str]:
    db.execute(delete(Favorite).where(Favorite.user_id == user.id, Favorite.symbol == symbol.strip()))
    return _favorites(db, user)


class FavoriteOrder(BaseModel):
    symbols: list[str] = Field(max_length=MAX_FAVORITES)


@router.put("/favorites", response_model=list[str])
def reorder_favorites(
    body: FavoriteOrder, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> list[str]:
    """Setzt die Reihenfolge. Unbekannte Symbole werden ignoriert, nicht genannte bleiben hinten."""
    rows = {f.symbol: f for f in db.scalars(select(Favorite).where(Favorite.user_id == user.id))}
    position = 0
    seen: set[str] = set()
    for symbol in body.symbols:
        if symbol in rows and symbol not in seen:
            rows[symbol].position = position
            position += 1
            seen.add(symbol)
    for symbol, row in sorted(rows.items(), key=lambda kv: kv[1].position):
        if symbol not in seen:
            row.position = position
            position += 1
    db.flush()
    return _favorites(db, user)


class SettingBody(BaseModel):
    value: Any


@router.get("/settings")
def get_settings(user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.scalars(select(UserSetting).where(UserSetting.user_id == user.id))
    return {row.key: row.value for row in rows}


@router.put("/settings/{key}")
def put_setting(
    key: str, body: SettingBody, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> dict[str, Any]:
    if key not in SETTING_KEYS:
        raise HTTPException(status_code=404, detail={"error": "unknown_setting", "message": f"Unbekannte Einstellung '{key}'"})
    if len(json.dumps(body.value)) > SETTING_LIMITS[key]:
        raise HTTPException(status_code=413, detail={"error": "too_large", "message": "Einstellung zu groß"})
    row = db.get(UserSetting, (user.id, key))
    if row is None:
        db.add(UserSetting(user_id=user.id, key=key, value=body.value, updated_at=int(time.time())))
    else:
        row.value = body.value
        row.updated_at = int(time.time())
    return {key: body.value}
