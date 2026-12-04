"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

/** Favoriten des Benutzers (geräteübergreifend). Optimistisch aktualisiert, bei Fehler zurückgesetzt. */
export function useFavorites() {
  const [favorites, setFavorites] = useState<string[]>([]);

  useEffect(() => {
    const c = new AbortController();
    api.favorites(c.signal).then(setFavorites).catch(() => {});
    return () => c.abort();
  }, []);

  const toggle = useCallback(
    async (symbol: string) => {
      const had = favorites.includes(symbol);
      const previous = favorites;
      setFavorites(had ? previous.filter((s) => s !== symbol) : [...previous, symbol]);
      try {
        setFavorites(had ? await api.removeFavorite(symbol) : await api.addFavorite(symbol));
      } catch {
        setFavorites(previous);
      }
    },
    [favorites],
  );

  return { favorites, toggle };
}
