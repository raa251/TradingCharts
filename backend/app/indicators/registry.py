from __future__ import annotations

import importlib.util
import inspect
import logging
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional

from app.indicators.base import Indicator, IndicatorMeta

logger = logging.getLogger(__name__)

ID_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,39}$")


@dataclass
class PluginIssue:
    file: str
    message: str


class IndicatorRegistry:
    def __init__(self, plugin_dir: Optional[str] = None) -> None:
        self._items: dict[str, Indicator] = {}
        self.plugin_dir = plugin_dir
        self.issues: list[PluginIssue] = []

    # -- Verwaltung -----------------------------------------------------------
    def register(self, indicator: Indicator, source: str = "builtin") -> None:
        meta = indicator.meta
        if not ID_PATTERN.match(meta.id):
            raise ValueError(f"Ungültige Indikator-ID '{meta.id}' (erlaubt: a-z, 0-9, _; beginnt mit Buchstabe)")
        if meta.id in self._items:
            raise ValueError(f"Indikator '{meta.id}' ist bereits registriert")
        indicator.meta = meta.model_copy(update={"source": source})
        self._items[meta.id] = indicator

    def get(self, indicator_id: str) -> Indicator:
        try:
            return self._items[indicator_id]
        except KeyError:
            raise KeyError(f"Unbekannter Indikator '{indicator_id}'") from None

    def list(self) -> list[IndicatorMeta]:
        return [i.meta for i in self._items.values()]

    # -- Plugins --------------------------------------------------------------
    def reload_plugins(self) -> None:
        """Entfernt alle Plugin-Indikatoren und lädt das Plugin-Verzeichnis neu."""
        self._items = {k: v for k, v in self._items.items() if v.meta.source == "builtin"}
        for name in [m for m in sys.modules if m.startswith("tc_user_indicator_")]:
            del sys.modules[name]
        self.issues = []
        if self.plugin_dir:
            self._load_directory(Path(self.plugin_dir))

    def _load_directory(self, directory: Path) -> None:
        if not directory.is_dir():
            logger.info("Kein Plugin-Verzeichnis '%s' – übersprungen", directory)
            return
        for path in sorted(directory.glob("*.py")):
            if path.name.startswith("_"):
                continue  # Vorlagen/Hilfsdateien
            try:
                found = list(_indicators_from_file(path))
                if not found:
                    raise ValueError("Keine Indikatoren gefunden (INDICATORS-Liste oder Indicator-Unterklasse fehlt)")
                for indicator in found:
                    self.register(indicator, source="plugin")
                    logger.info("Plugin-Indikator '%s' aus %s geladen", indicator.meta.id, path.name)
            except Exception as exc:  # ein kaputtes Plugin darf nichts anderes stören
                logger.error("Plugin %s konnte nicht geladen werden: %s", path.name, exc)
                self.issues.append(PluginIssue(file=path.name, message=f"{type(exc).__name__}: {exc}"))


def _indicators_from_file(path: Path) -> Iterable[Indicator]:
    module_name = f"tc_user_indicator_{path.stem}"
    spec = importlib.util.spec_from_file_location(module_name, path)
    if spec is None or spec.loader is None:
        raise ImportError("Datei kann nicht importiert werden")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        # Direkt aus dem Quelltext kompilieren statt über den Bytecode-Cache: Dessen Gültigkeitsprüfung
        # (Zeitstempel in Sekunden + Dateigröße) übersieht schnelle Änderungen gleicher Länge,
        # und es entsteht kein __pycache__ im Plugin-Verzeichnis.
        exec(compile(path.read_text(encoding="utf-8"), str(path), "exec"), module.__dict__)
    except Exception:
        sys.modules.pop(module_name, None)
        raise

    declared = getattr(module, "INDICATORS", None)
    candidates = list(declared) if declared is not None else [
        obj
        for _, obj in inspect.getmembers(module, inspect.isclass)
        if issubclass(obj, Indicator) and obj is not Indicator and obj.__module__ == module_name and not inspect.isabstract(obj)
    ]
    for item in candidates:
        indicator = item() if inspect.isclass(item) else item
        if not isinstance(indicator, Indicator):
            raise TypeError(f"{item!r} ist kein Indicator")
        yield indicator


def default_registry(plugin_dir: Optional[str] = None) -> IndicatorRegistry:
    from app.indicators.builtin import builtin_indicators

    registry = IndicatorRegistry(plugin_dir)
    for indicator in builtin_indicators():
        registry.register(indicator)
    registry.reload_plugins()
    return registry
