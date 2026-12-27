"""Git-Stand des laufenden Backends (einmal beim Start gelesen, damit ein späteres `git pull` ihn nicht verfälscht)."""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Optional

from pydantic import BaseModel

from app import __version__

_ROOT = Path(__file__).resolve().parents[2]
# npm install schreibt die Lock-Datei gern um; das ist keine lokale Code-Änderung.
_STATUS = ("status", "--porcelain", "--untracked-files=no", "--", ":/", ":(top,exclude)frontend/package-lock.json")


class BuildInfo(BaseModel):
    version: str
    commit: Optional[str] = None
    commit_date: Optional[str] = None  # ISO 8601
    dirty: bool = False  # lokale Änderungen gegenüber dem Commit


def _git(cwd: Path, *args: str) -> Optional[str]:
    try:
        result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=5, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip()


def read_build_info(root: Path = _ROOT) -> BuildInfo:
    head = _git(root, "log", "-1", "--abbrev=7", "--format=%h|%cI")
    if not head:
        return BuildInfo(version=__version__)
    commit, date = head.split("|", 1)
    return BuildInfo(version=__version__, commit=commit, commit_date=date, dirty=bool(_git(root, *_STATUS)))


BUILD_INFO = read_build_info()
