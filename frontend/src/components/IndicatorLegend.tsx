"use client";

import { useState } from "react";
import type { IndicatorRenderItem } from "@/components/Chart";
import { legendColor, legendLabel } from "@/lib/indicatorLegend";

interface Props {
  items: IndicatorRenderItem[];
  errors: Record<string, string>;
  onToggle: (uid: string) => void;
  onRemove: (uid: string) => void;
  /** Öffnet das Indikator-Panel (Parameter ändern) */
  onOpenPanel: () => void;
}

const COLLAPSE_FROM = 4;

/** Aktive Indikatoren oben links im Chart: je Zeile Name + Parameter, ein-/ausblenden, Einstellungen, entfernen. */
export function IndicatorLegend({ items, errors, onToggle, onRemove, onOpenPanel }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  if (items.length === 0) return null;
  const rows = collapsed ? [] : items;

  const iconButton = "pointer-events-auto rounded px-1.5 py-0.5 text-muted hover:bg-hover hover:text-text";

  return (
    <div className="mt-1 text-xs" data-testid="indicator-legend">
      {items.length >= COLLAPSE_FROM && (
        <button type="button" onClick={() => setCollapsed((c) => !c)} aria-expanded={!collapsed} className={`${iconButton} mb-0.5 text-[11px]`}>
          {collapsed ? "▸" : "▾"} {items.length} Indikatoren
        </button>
      )}
      <ul className="grid max-h-[40vh] gap-0.5 overflow-y-auto">
        {rows.map((item) => {
          const error = errors[item.uid];
          const waiting = item.visible && !item.result && !error;
          return (
            <li
              key={item.uid}
              className={`pointer-events-auto flex max-w-[min(26rem,85vw)] items-center gap-1 rounded bg-bg/60 pl-1.5 ${item.visible ? "" : "opacity-50"}`}
            >
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: error ? "var(--color-down)" : legendColor(item.result) }}
              />
              <span className="min-w-0 flex-1 truncate" title={error ?? legendLabel(item.meta, item.params, 99)}>
                {legendLabel(item.meta, item.params)}
                {waiting && <span className="text-muted"> · berechne …</span>}
                {error && <span className="text-down"> · Fehler</span>}
              </span>
              <button
                type="button"
                onClick={() => onToggle(item.uid)}
                aria-pressed={item.visible}
                aria-label={item.visible ? `${item.meta.name} ausblenden` : `${item.meta.name} einblenden`}
                title={item.visible ? "Ausblenden" : "Einblenden"}
                className={iconButton}
              >
                {item.visible ? "👁" : "⊘"}
              </button>
              <button type="button" onClick={onOpenPanel} aria-label={`${item.meta.name} Einstellungen`} title="Einstellungen" className={iconButton}>
                ⚙
              </button>
              <button
                type="button"
                onClick={() => onRemove(item.uid)}
                aria-label={`${item.meta.name} entfernen`}
                title="Entfernen"
                className={`${iconButton} hover:text-down`}
              >
                ✕
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
