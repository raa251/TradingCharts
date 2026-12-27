"use client";

import { useState } from "react";
import type { useReplay } from "@/hooks/useReplay";
import { defaultSaveName } from "@/lib/replay";

/** Rückfrage, bevor ein Backtest mit ungespeicherten Trades beendet wird. */
export function EndReplayDialog({
  replay,
}: {
  replay: ReturnType<typeof useReplay>;
}) {
  const state = replay.state;
  const [name, setName] = useState(() =>
    state
      ? defaultSaveName(state.symbol, state.start_time, state.now_time)
      : "",
  );
  const [saving, setSaving] = useState(false);
  if (!state) return null;

  const saveAndEnd = async () => {
    setSaving(true);
    const saved = await replay.save(name.trim() || state.symbol);
    setSaving(false);
    if (saved) replay.confirmEnd(); // bei Fehler bleibt der Dialog offen
  };
  const btn = "w-full rounded px-3 py-2 text-sm font-medium disabled:opacity-50";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      // Backtest-Hotkeys (Pfeile, P, Leertaste) nicht durchreichen
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !saving) replay.cancelEnd();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Backtest beenden"
        className="w-full max-w-sm space-y-3 rounded-lg border border-border bg-panel p-4 shadow-xl"
      >
        <h2 className="text-sm font-semibold">Backtest speichern?</h2>
        <p className="text-xs text-muted">
          Dieser Backtest hat ungespeicherte Änderungen. Ohne Speichern gehen
          sie verloren.
          {state.positions.length > 0 &&
            " Offene Positionen werden beim Speichern zum aktuellen Preis geschlossen."}
        </p>
        <input
          autoFocus
          aria-label="Name"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded border border-border bg-bg px-2 py-1 text-sm"
        />
        {replay.error && (
          <p role="alert" className="text-xs text-red-300">
            {replay.error}
          </p>
        )}
        <button
          type="button"
          disabled={saving}
          onClick={() => void saveAndEnd()}
          className={`${btn} bg-accent text-white`}
        >
          {saving ? "Speichere …" : "Speichern und beenden"}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={replay.confirmEnd}
          className={`${btn} bg-hover text-red-300`}
        >
          Ohne Speichern beenden
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={replay.cancelEnd}
          className={`${btn} hover:bg-hover`}
        >
          Abbrechen
        </button>
      </div>
    </div>
  );
}
