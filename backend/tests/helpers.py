from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

from app.config import Settings

# Ein Temp-Verzeichnis pro Testlauf: der VAPID-Schlüssel wird einmal erzeugt und wiederverwendet,
# es landen keine Dateien im Projekt.
_TMP = Path(tempfile.mkdtemp(prefix="tc-tests-"))


def make_settings(**overrides: Any) -> Settings:
    """Settings für Tests: In-Memory-DB, Login standardmäßig aus (eigene Tests prüfen ihn gezielt)."""
    base: dict[str, Any] = {
        "auth_enabled": False,
        "database_url": "sqlite://",
        "indicators_dir": "/nonexistent-plugin-dir",
        "vapid_key_file": str(_TMP / "vapid_private.pem"),
    }
    base.update(overrides)
    return Settings(_env_file=None, **base)
