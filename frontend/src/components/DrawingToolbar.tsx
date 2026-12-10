"use client";

import { DRAWING_TYPES, TOOL_LABELS, type DrawingType } from "@/lib/drawings";

const ICONS: Record<DrawingType, string> = { trend: "╱", ray: "↗", hline: "─", vline: "│", rect: "▭", fib: "☰", text: "T", long: "⬈$", short: "⬊$" };

interface Props {
  tool: DrawingType | null;
  color: string;
  width: number;
  hasSelection: boolean;
  count: number;
  visible: boolean;
  onToggleVisible: () => void;
  onTool: (t: DrawingType | null) => void;
  onColor: (c: string) => void;
  onWidth: (w: number) => void;
  onDeleteSelected: () => void;
  onClear: () => void;
}

export function DrawingToolbar({ tool, color, width, hasSelection, count, visible, onToggleVisible, onTool, onColor, onWidth, onDeleteSelected, onClear }: Props) {
  const btn = (active: boolean) =>
    `flex h-8 w-8 shrink-0 items-center justify-center rounded text-sm ${active ? "bg-accent/25 text-accent" : "text-text hover:bg-hover"}`;
  if (!visible) {
    return (
      <button
        type="button"
        title="Zeichenwerkzeuge einblenden"
        aria-label="Zeichenwerkzeuge einblenden"
        onClick={onToggleVisible}
        className="absolute left-1 top-1/2 z-20 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg border border-border bg-panel/90 text-sm text-muted shadow hover:text-text"
      >
        ✎
      </button>
    );
  }
  return (
    <div
      role="toolbar"
      aria-label="Zeichenwerkzeuge"
      className="absolute left-1 top-1/2 z-20 flex max-h-[80%] -translate-y-1/2 flex-col items-center gap-0.5 overflow-y-auto rounded-lg border border-border bg-panel/95 p-1 shadow-lg"
    >
      <button type="button" title="Leiste ausblenden" aria-label="Zeichenwerkzeuge ausblenden" className={`${btn(false)} text-muted`} onClick={onToggleVisible}>
        «
      </button>
      <button type="button" title="Auswählen (Esc)" aria-pressed={tool === null} className={btn(tool === null)} onClick={() => onTool(null)}>
        ⌖
      </button>
      {DRAWING_TYPES.map((t) => (
        <button key={t} type="button" title={TOOL_LABELS[t]} aria-label={TOOL_LABELS[t]} aria-pressed={tool === t} className={btn(tool === t)} onClick={() => onTool(tool === t ? null : t)}>
          {ICONS[t]}
        </button>
      ))}
      <div className="my-1 h-px w-6 bg-border" />
      <input type="color" aria-label="Farbe" title="Farbe" value={color} onChange={(e) => onColor(e.target.value)} className="h-7 w-7 cursor-pointer rounded border border-border bg-transparent p-0" />
      <select aria-label="Linienstärke" title="Linienstärke" value={width} onChange={(e) => onWidth(Number(e.target.value))} className="w-9 rounded border border-border bg-bg py-0.5 text-[11px]">
        {[1, 2, 3, 4].map((w) => (
          <option key={w} value={w}>
            {w}px
          </option>
        ))}
      </select>
      <button type="button" title="Auswahl löschen (Entf)" aria-label="Auswahl löschen" disabled={!hasSelection} className={`${btn(false)} disabled:opacity-30`} onClick={onDeleteSelected}>
        🗑
      </button>
      <button type="button" title="Alle Zeichnungen dieses Symbols löschen" aria-label="Alle löschen" disabled={count === 0} className={`${btn(false)} text-[11px] disabled:opacity-30`} onClick={() => window.confirm(`Alle ${count} Zeichnungen löschen?`) && onClear()}>
        ✕
      </button>
    </div>
  );
}
