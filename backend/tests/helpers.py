from __future__ import annotations

from typing import Any

from app.config import Settings


def make_settings(**overrides: Any) -> Settings:
    """Settings für Tests: In-Memory-DB, Login standardmäßig aus (eigene Tests prüfen ihn gezielt)."""
    base: dict[str, Any] = {"auth_enabled": False, "database_url": "sqlite://", "indicators_dir": "/nonexistent-plugin-dir"}
    base.update(overrides)
    return Settings(_env_file=None, **base)
