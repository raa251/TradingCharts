"use client";

import { ChartSettings } from "@/components/ChartSettings";
import { VersionInfo } from "@/components/VersionInfo";
import type { ChartTheme } from "@/lib/chartTheme";
import type { Prefs } from "@/lib/prefs";
import { SPEEDS } from "@/lib/replay";

interface Props {
  theme: ChartTheme;
  onTheme: (t: ChartTheme) => void;
  onResetTheme: () => void;
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
}

const sectionCls = "border-b border-border p-3";
const h = "mb-2 text-xs font-semibold uppercase tracking-wide text-muted";

function Check({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="mb-2 flex cursor-pointer items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

export function SettingsPanel({
  theme,
  onTheme,
  onResetTheme,
  prefs,
  onPrefs,
}: Props) {
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) =>
    onPrefs({ ...prefs, [k]: v });
  const sel = "rounded border border-border bg-bg px-2 py-1 text-sm";
  return (
    <div>
      <section className={sectionCls} aria-label="Backtest">
        <h3 className={h}>Backtest</h3>
        <Check
          label="Nach Take-Profit / Stop-Loss pausieren"
          hint="Die Wiedergabe hält an, sobald ein Trade geschlossen wurde; danach manuell auf Play drücken."
          checked={prefs.pauseOnClose}
          onChange={(v) => set("pauseOnClose", v)}
        />
        <Check
          label="An Indikator-Stopppunkten pausieren"
          hint="Gilt für Indikatoren mit „Backtest pausieren“-Parametern (SMC Scaler: standardmäßig bei IFVG inversed)."
          checked={prefs.pauseOnIndicator}
          onChange={(v) => set("pauseOnIndicator", v)}
        />
        <Check
          label="Hintergrund färben, solange ein Trade aktiv ist"
          hint="Markiert im Chart den Zeitraum zwischen Einstieg und Ausstieg."
          checked={prefs.tradeBg}
          onChange={(v) => set("tradeBg", v)}
        />
        <label className="mb-2 flex items-center justify-between gap-2 text-sm">
          Farbe der Trade-Markierung
          <input
            type="color"
            aria-label="Farbe der Trade-Markierung"
            value={prefs.tradeBgColor}
            onChange={(e) => set("tradeBgColor", e.target.value)}
            className="h-7 w-14 cursor-pointer rounded border border-border bg-bg"
          />
        </label>
        <label className="flex items-center justify-between gap-2 text-sm">
          Standard-Geschwindigkeit
          <select
            className={sel}
            value={prefs.defaultSpeed}
            onChange={(e) => set("defaultSpeed", Number(e.target.value))}
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                {s}× (Min/Sek)
              </option>
            ))}
          </select>
        </label>
      </section>
      <section className={sectionCls} aria-label="Allgemein">
        <h3 className={h}>Allgemein</h3>
        <Check
          label="Auto-Skalierung bei Symbol-/Timeframe-Wechsel einschalten"
          hint="Einmal skaliert wird bei jedem Wechsel immer; mit dieser Option bleibt die Automatik danach dauerhaft aktiv."
          checked={prefs.autoScaleOnChange}
          onChange={(v) => set("autoScaleOnChange", v)}
        />
        <label className="flex items-center justify-between gap-2 text-sm">
          Zeitzone der Anzeige
          <select
            className={sel}
            value={prefs.timezone}
            onChange={(e) =>
              set("timezone", e.target.value === "utc" ? "utc" : "local")
            }
          >
            <option value="local">Lokalzeit (Gerät)</option>
            <option value="utc">UTC</option>
          </select>
        </label>
      </section>
      <section aria-label="Darstellung">
        <h3 className={`${h} px-3 pt-3`}>Darstellung</h3>
        <ChartSettings
          theme={theme}
          onChange={onTheme}
          onReset={onResetTheme}
        />
      </section>
      <VersionInfo />
    </div>
  );
}
