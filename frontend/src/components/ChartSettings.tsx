"use client";

import { THEME_PRESETS, sameTheme, withCandleColors, type ChartTheme } from "@/lib/chartTheme";

interface Props {
  theme: ChartTheme;
  onChange: (theme: ChartTheme) => void;
  onReset: () => void;
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 text-xs">
      <span className="text-muted">{label}</span>
      <span className="flex items-center gap-2">
        <span className="font-mono text-[11px] text-muted">{value}</span>
        <input
          type="color"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-6 w-9 cursor-pointer rounded border border-border bg-transparent p-0"
        />
      </span>
    </label>
  );
}

/** Kerzenfarben, Hintergrund und Gitter des Charts. Änderungen wirken sofort. */
export function ChartSettings({ theme, onChange, onReset }: Props) {
  const set = (patch: Partial<ChartTheme>) => onChange({ ...theme, ...patch });

  return (
    <div className="space-y-5 p-3" data-testid="chart-settings">
      <section>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Vorlagen</h3>
        <div className="grid grid-cols-2 gap-2">
          {THEME_PRESETS.map((p) => {
            const active = sameTheme(p.theme, theme);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onChange(p.theme)}
                aria-pressed={active}
                className={`flex items-center gap-2 rounded border px-2 py-1.5 text-left text-xs ${
                  active ? "border-accent bg-accent/10" : "border-border hover:bg-hover"
                }`}
              >
                <span
                  className="flex h-6 w-9 shrink-0 items-center justify-center gap-0.5 rounded border border-border"
                  style={{ background: p.theme.background }}
                  aria-hidden
                >
                  <span className="h-3.5 w-1.5" style={{ background: p.theme.upColor }} />
                  <span className="h-2.5 w-1.5" style={{ background: p.theme.downColor }} />
                </span>
                {p.name}
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Kerzen</h3>
        <ColorField
          label="Steigend (Körper, Rand, Docht)"
          value={theme.upColor}
          onChange={(v) => onChange(withCandleColors(theme, v, theme.downColor))}
        />
        <ColorField
          label="Fallend (Körper, Rand, Docht)"
          value={theme.downColor}
          onChange={(v) => onChange(withCandleColors(theme, theme.upColor, v))}
        />
        <details className="text-xs">
          <summary className="cursor-pointer text-muted hover:text-text">Rand und Docht einzeln</summary>
          <div className="mt-2 space-y-2">
            <ColorField label="Rand steigend" value={theme.borderUpColor} onChange={(v) => set({ borderUpColor: v })} />
            <ColorField label="Rand fallend" value={theme.borderDownColor} onChange={(v) => set({ borderDownColor: v })} />
            <ColorField label="Docht steigend" value={theme.wickUpColor} onChange={(v) => set({ wickUpColor: v })} />
            <ColorField label="Docht fallend" value={theme.wickDownColor} onChange={(v) => set({ wickDownColor: v })} />
          </div>
        </details>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Hintergrund</h3>
        <ColorField label="Hintergrund" value={theme.background} onChange={(v) => set({ background: v })} />
        <ColorField label="Gitter" value={theme.gridColor} onChange={(v) => set({ gridColor: v })} />
        <ColorField label="Achsenbeschriftung" value={theme.textColor} onChange={(v) => set({ textColor: v })} />
        <label className="flex items-center justify-between text-xs">
          <span className="text-muted">Gitter anzeigen</span>
          <input
            type="checkbox"
            checked={theme.gridVisible}
            onChange={(e) => set({ gridVisible: e.target.checked })}
            className="h-4 w-4 accent-[var(--color-accent)]"
          />
        </label>
      </section>

      <button type="button" onClick={onReset} className="rounded border border-border px-3 py-1.5 text-xs text-muted hover:bg-hover hover:text-text">
        Auf Standard zurücksetzen
      </button>

      <p className="text-[11px] leading-relaxed text-muted">
        Die Darstellung wird in deinem Benutzerkonto gespeichert und gilt auf allen Geräten. Chart-Bibliothek:{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer" className="underline hover:text-text">
          TradingView Lightweight Charts™
        </a>
        .
      </p>
    </div>
  );
}
