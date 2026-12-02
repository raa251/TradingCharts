from __future__ import annotations

import asyncio
from typing import Any, Hashable, Optional


class ConflatingOutbox:
    """Ausgangspuffer pro Client mit Konflation.

    Nachrichten mit gleichem Schlüssel überschreiben sich (nur der neueste Stand zählt,
    z. B. Tick pro Symbol oder laufende Kerze pro Zeitstempel). Dadurch ist der Speicher
    begrenzt und ein langsamer Client staut keine Updates auf.
    """

    def __init__(self) -> None:
        self._items: dict[Hashable, Any] = {}
        self._event = asyncio.Event()
        self._closed = False

    def put(self, key: Hashable, message: Any) -> None:
        if self._closed:
            return
        self._items[key] = message
        self._event.set()

    def clear(self) -> None:
        self._items.clear()

    def close(self) -> None:
        self._closed = True
        self._event.set()

    @property
    def closed(self) -> bool:
        return self._closed

    async def get_batch(self) -> Optional[list[Any]]:
        """Wartet auf Nachrichten. Gibt None zurück, sobald der Outbox geschlossen wurde."""
        while True:
            if self._items:
                batch = list(self._items.values())
                self._items.clear()
                return batch
            if self._closed:
                return None
            self._event.clear()
            await self._event.wait()
