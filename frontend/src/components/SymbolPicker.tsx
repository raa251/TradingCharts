"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { SymbolInfo } from "@/lib/types";

interface Props {
  value: string | null;
  /** Symbole können nur geladen werden, wenn MT5 verbunden ist */
  enabled: boolean;
  onSelect: (symbol: SymbolInfo) => void;
  /** Favoriten des Benutzers (Namen); optional */
  favorites?: string[];
  onToggleFavorite?: (symbol: string) => void;
}

export function SymbolPicker({ value, enabled, onSelect, favorites = [], onToggleFavorite }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<SymbolInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Suche (entprellt)
  useEffect(() => {
    if (!open || !enabled) return;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const q = query.trim();
        const list = await api.symbols({ search: q, visibleOnly: q === "", limit: 100 }, controller.signal);
        // Ohne Market-Watch-Einträge die komplette Liste zeigen
        const result = q === "" && list.length === 0 ? await api.symbols({ limit: 100 }, controller.signal) : list;
        setItems(result);
        setActive(0);
        setError(null);
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "Symbole konnten nicht geladen werden");
        setItems([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, enabled]);

  // Schließen bei Klick außerhalb / Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const favSet = new Set(favorites);
  const isFav = (name: string) => favSet.has(name);
  // Favoriten zuerst; ohne Suche auch dann, wenn sie nicht in der Market-Watch-Liste stehen
  const shown: SymbolInfo[] = (() => {
    const base = [...items].sort((a, b) => Number(isFav(b.name)) - Number(isFav(a.name)));
    if (query.trim() !== "") return base;
    const missing = favorites
      .filter((f) => !base.some((s) => s.name === f))
      .map((f) => ({ name: f, description: "" }) as SymbolInfo);
    return [...missing, ...base].sort((a, b) => Number(isFav(b.name)) - Number(isFav(a.name)));
  })();

  const choose = (s: SymbolInfo) => {
    onSelect(s);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded px-3 py-1.5 text-sm font-semibold hover:bg-hover"
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid="symbol-button"
      >
        {value ?? "Symbol wählen"}
        <span className="text-xs text-muted">▾</span>
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-80 max-w-[calc(100vw-1.5rem)] rounded-md border border-border bg-panel shadow-xl">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(shown.length - 1, a + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === "Enter" && shown[active]) {
                choose(shown[active]);
              }
            }}
            placeholder="Symbol suchen …"
            className="w-full rounded-t-md border-b border-border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted"
          />
          <ul role="listbox" className="max-h-80 overflow-y-auto py-1">
            {!enabled && <li className="px-3 py-2 text-xs text-muted">MT5 ist nicht verbunden – keine Symbole verfügbar.</li>}
            {enabled && query === "" && items.length > 0 && (
              <li className="px-3 py-1 text-[10px] uppercase tracking-wide text-muted">Market Watch</li>
            )}
            {enabled && error && <li className="px-3 py-2 text-xs text-down">{error}</li>}
            {enabled && !error && !loading && items.length === 0 && (
              <li className="px-3 py-2 text-xs text-muted">Keine Treffer</li>
            )}
            {shown.map((s, i) => (
              <li
                key={s.name}
                role="option"
                aria-selected={s.name === value}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(s)}
                className={`flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-sm ${
                  i === active ? "bg-hover" : ""
                }`}
              >
                <span className="flex items-center gap-2">
                  {onToggleFavorite && (
                    <button
                      type="button"
                      aria-label={isFav(s.name) ? `${s.name} aus Favoriten entfernen` : `${s.name} zu Favoriten`}
                      aria-pressed={isFav(s.name)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite(s.name);
                      }}
                      className={`text-base leading-none ${isFav(s.name) ? "text-yellow-400" : "text-muted hover:text-fg"}`}
                    >
                      {isFav(s.name) ? "★" : "☆"}
                    </button>
                  )}
                  <span className="font-medium">{s.name}</span>
                </span>
                <span className="truncate text-xs text-muted">{s.description}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
