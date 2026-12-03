"""Web-Push (VAPID) für Alarme auf dem Smartphone.

- Der VAPID-Schlüssel wird beim ersten Start erzeugt und als Datei gespeichert (nicht im Code).
- Der Versand läuft über den Push-Dienst des Browsers/Geräts (FCM, Apple, Mozilla); dafür braucht
  der Server ausgehendes HTTPS. Die Nachricht ist Ende-zu-Ende verschlüsselt.
- Abos, die der Push-Dienst als erloschen meldet (404/410), werden automatisch entfernt.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Protocol

from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import delete, select

from app.db import Database
from app.db_models import PushSubscription

logger = logging.getLogger(__name__)

MAX_DEVICES_PER_USER = 10
SEND_TIMEOUT_S = 10


class VapidKeys:
    def __init__(self, key_file: Path) -> None:
        from py_vapid import Vapid

        self.path = key_file
        if key_file.exists():
            self._vapid = Vapid.from_file(str(key_file))
        else:
            key_file.parent.mkdir(parents=True, exist_ok=True)
            self._vapid = Vapid()
            self._vapid.generate_keys()
            self._vapid.save_key(str(key_file))
            try:
                os.chmod(key_file, 0o600)
            except OSError:  # z. B. Windows
                pass
            logger.info("Neuer VAPID-Schlüssel erzeugt: %s", key_file)

    @property
    def public_key(self) -> str:
        """Application-Server-Key für `pushManager.subscribe` (base64url, unkomprimierter EC-Punkt)."""
        raw = self._vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


@dataclass
class SendResult:
    ok: bool
    gone: bool = False  # Abo ist erloschen und kann gelöscht werden
    error: Optional[str] = None


class PushSender(Protocol):
    def send(self, subscription: dict[str, Any], payload: dict[str, Any]) -> SendResult: ...


class WebPushSender:
    """Blockierend (requests) – wird im Thread-Pool aufgerufen."""

    def __init__(self, keys: VapidKeys, subject: str) -> None:
        self._keys = keys
        self._subject = subject

    def send(self, subscription: dict[str, Any], payload: dict[str, Any]) -> SendResult:
        from pywebpush import WebPushException, webpush

        try:
            webpush(
                subscription_info=subscription,
                data=json.dumps(payload, ensure_ascii=False),
                vapid_private_key=str(self._keys.path),
                vapid_claims={"sub": self._subject},
                ttl=3600,
                timeout=SEND_TIMEOUT_S,
            )
            return SendResult(ok=True)
        except WebPushException as exc:
            status = getattr(exc.response, "status_code", None)
            return SendResult(ok=False, gone=status in (404, 410), error=f"HTTP {status}: {exc}")
        except Exception as exc:  # Netzwerkfehler etc.
            return SendResult(ok=False, error=f"{type(exc).__name__}: {exc}")


class PushService:
    def __init__(self, db: Database, sender: PushSender, keys: Optional[VapidKeys] = None) -> None:
        self.db = db
        self.sender = sender
        self.keys = keys

    @property
    def public_key(self) -> Optional[str]:
        return self.keys.public_key if self.keys else None

    # -- Abos (synchron, im Thread-Pool aufzurufen) -------------------------------
    def subscribe(self, user_id: int, endpoint: str, p256dh: str, auth: str, user_agent: Optional[str]) -> None:
        with self.db.session() as s:
            existing = s.scalar(select(PushSubscription).where(PushSubscription.endpoint == endpoint))
            if existing is not None:
                existing.user_id, existing.p256dh, existing.auth = user_id, p256dh, auth
                return
            mine = list(s.scalars(select(PushSubscription).where(PushSubscription.user_id == user_id).order_by(PushSubscription.id)))
            for old in mine[: max(0, len(mine) - MAX_DEVICES_PER_USER + 1)]:  # älteste verdrängen
                s.delete(old)
            s.add(
                PushSubscription(
                    user_id=user_id,
                    endpoint=endpoint,
                    p256dh=p256dh,
                    auth=auth,
                    user_agent=(user_agent or "")[:256] or None,
                    created_at=int(time.time()),
                )
            )

    def unsubscribe(self, user_id: int, endpoint: str) -> None:
        with self.db.session() as s:
            s.execute(delete(PushSubscription).where(PushSubscription.user_id == user_id, PushSubscription.endpoint == endpoint))

    def count(self, user_id: int) -> int:
        with self.db.session() as s:
            return len(list(s.scalars(select(PushSubscription.id).where(PushSubscription.user_id == user_id))))

    # -- Versand ---------------------------------------------------------------------
    def _targets(self, user_id: int) -> list[tuple[int, dict[str, Any]]]:
        with self.db.session() as s:
            rows = s.scalars(select(PushSubscription).where(PushSubscription.user_id == user_id))
            return [(r.id, {"endpoint": r.endpoint, "keys": {"p256dh": r.p256dh, "auth": r.auth}}) for r in rows]

    def _apply_results(self, results: list[tuple[int, SendResult]]) -> None:
        now = int(time.time())
        with self.db.session() as s:
            for sub_id, result in results:
                if result.gone:
                    s.execute(delete(PushSubscription).where(PushSubscription.id == sub_id))
                elif result.ok:
                    row = s.get(PushSubscription, sub_id)
                    if row is not None:
                        row.last_ok_at = now

    async def send_to_user(self, user_id: int, payload: dict[str, Any]) -> tuple[int, int]:
        """Sendet an alle Geräte des Benutzers. Gibt (erfolgreich, fehlgeschlagen) zurück."""
        targets = await asyncio.to_thread(self._targets, user_id)
        if not targets:
            return 0, 0

        async def one(sub_id: int, info: dict[str, Any]) -> tuple[int, SendResult]:
            result = await asyncio.to_thread(self.sender.send, info, payload)
            if not result.ok:
                logger.warning("Push an Abo %s fehlgeschlagen: %s", sub_id, result.error)
            return sub_id, result

        results = await asyncio.gather(*(one(i, info) for i, info in targets))
        await asyncio.to_thread(self._apply_results, list(results))
        ok = sum(1 for _, r in results if r.ok)
        return ok, len(results) - ok
