"""Nutzungszeit: Heartbeat des Frontends und Auswertung (gesamt, letzte 7 Tage)."""

from __future__ import annotations

import datetime as dt
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth import AuthUser, get_db, require_user
from app.db_models import UsageDay

router = APIRouter(prefix="/api/usage", tags=["usage"])

DAY_PATTERN = r"^\d{4}-\d{2}-\d{2}$"


class Heartbeat(BaseModel):
    seconds: int = Field(ge=1, le=120)
    mode: Literal["chart", "backtest"]
    day: str = Field(pattern=DAY_PATTERN)  # Datum des Benutzers (Lokalzeit)
    replay_id: Optional[str] = Field(default=None, max_length=64)


class DayUsage(BaseModel):
    day: str
    chart: int = 0
    backtest: int = 0


class UsageSummary(BaseModel):
    total_chart: int
    total_backtest: int
    days: list[DayUsage]  # letzte 7 Tage, älteste zuerst


@router.post("/heartbeat", status_code=204)
def heartbeat(body: Heartbeat, request: Request, user: AuthUser = Depends(require_user), db: Session = Depends(get_db)) -> None:
    row = db.get(UsageDay, (user.id, body.day, body.mode))
    if row is None:
        db.add(UsageDay(user_id=user.id, day=body.day, kind=body.mode, seconds=body.seconds))
    else:
        row.seconds += body.seconds
    if body.mode == "backtest" and body.replay_id:
        service = request.app.state.replay
        session = service.peek(user.id, body.replay_id)
        if session is not None:
            session.active_seconds += body.seconds
    db.flush()


@router.get("/summary", response_model=UsageSummary)
def summary(
    today: str = Query(pattern=DAY_PATTERN), user: AuthUser = Depends(require_user), db: Session = Depends(get_db)
) -> UsageSummary:
    totals = {
        kind: int(total or 0)
        for kind, total in db.execute(
            select(UsageDay.kind, func.sum(UsageDay.seconds)).where(UsageDay.user_id == user.id).group_by(UsageDay.kind)
        )
    }
    try:
        end = dt.date.fromisoformat(today)
    except ValueError:
        end = dt.date.today()
    days = [(end - dt.timedelta(days=n)).isoformat() for n in range(6, -1, -1)]
    rows = db.scalars(select(UsageDay).where(UsageDay.user_id == user.id, UsageDay.day.in_(days)))
    per: dict[str, DayUsage] = {d: DayUsage(day=d) for d in days}
    for r in rows:
        setattr(per[r.day], r.kind, r.seconds)
    return UsageSummary(total_chart=totals.get("chart", 0), total_backtest=totals.get("backtest", 0), days=list(per.values()))
