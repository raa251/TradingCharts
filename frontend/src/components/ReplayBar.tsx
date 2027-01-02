"use client";

import { useEffect } from "react";
import { formatDisplayDateTime } from "@/lib/format";
import { SPEEDS, nextSpeed } from "@/lib/replay";
import type { ReplayState, Timeframe } from "@/lib/types";

interface Props {
  state: ReplayState;
  playing: boolean;
  speed: number;
  timeframe: Timeframe;
  error: string | null;
  onPlaying: (p: boolean) => void;
  onSpeed: (s: number) => void;
  onStep: (unit: "m1" | "candle") => void;
  onRewind: (unit: "m1" | "candle") => void;
  onStop: () => void;
  /** Auswahlmodus "Zu Kerze springen" ist aktiv */
  picking: boolean;
  onPicking: (p: boolean) => void;
  toast: string | null;
  /** Review-Modus: gespeicherter Backtest wird nur angesehen */
  review?: boolean;
  onContinue?: () => void;
}

export function ReplayBar({
  state,
  playing,
  speed,
  timeframe,
  error,
  onPlaying,
  onSpeed,
  onStep,
  onRewind,
  onStop,
  picking,
  onPicking,
  toast,
  review,
  onContinue,
}: Props) {
  // Tastatur: Pfeil rechts = +1 Kerze, Leertaste = Play/Pause (nicht beim Tippen in Eingabefeldern)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "SELECT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable)
      )
        return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onRewind("candle");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onStep("candle");
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        onSpeed(nextSpeed(speed, e.key === "ArrowUp" ? 1 : -1));
      } else if ((e.key === "p" || e.key === "P" || e.key === " ") && !state.ended && !review) {
        e.preventDefault();
        onPlaying(!playing);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onStep, onRewind, onPlaying, onSpeed, speed, playing, state.ended, review]);

  const btn = "rounded px-2 py-1 text-xs hover:bg-hover disabled:opacity-40";
  return (
    <div
      role="toolbar"
      aria-label="Backtest-Steuerung"
      className="absolute bottom-6 left-1/2 z-20 flex max-w-[95%] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-panel/95 px-2 py-1 shadow-xl"
    >
      <span className="rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-bold text-accent">
        {review ? "REVIEW" : "BACKTEST"}
      </span>
      {review && (
        <button
          type="button"
          className={`${btn} font-semibold text-emerald-400`}
          onClick={onContinue}
        >
          ▶ Hier fortsetzen
        </button>
      )}
      <button
        type="button"
        className={btn}
        disabled={state.ended || review}
        onClick={() => onPlaying(!playing)}
        aria-label={playing ? "Pause" : "Wiedergabe"}
      >
        {playing ? "⏸" : "▶"}
      </button>
      <button
        type="button"
        className={`${btn} ${picking ? "bg-accent/20 text-accent" : ""}`}
        disabled={review}
        aria-pressed={picking}
        onClick={() => onPicking(!picking)}
        title="Im Chart eine Kerze anklicken und dorthin zurückspringen"
      >
        ⇤ Zu Kerze
      </button>
      <button
        type="button"
        className={btn}
        disabled={playing || review}
        onClick={() => onRewind("candle")}
        title="Eine Kerze zurück (←)"
      >
        −1 Kerze ({timeframe})
      </button>
      <button
        type="button"
        className={btn}
        disabled={playing || review}
        onClick={() => onRewind("m1")}
      >
        −1 Min
      </button>
      <button
        type="button"
        className={btn}
        disabled={state.ended || playing || review}
        onClick={() => onStep("m1")}
      >
        +1 Min
      </button>
      <button
        type="button"
        className={btn}
        disabled={state.ended || playing || review}
        onClick={() => onStep("candle")}
      >
        +1 Kerze ({timeframe})
      </button>
      <select
        aria-label="Geschwindigkeit"
        value={speed}
        onChange={(e) => onSpeed(Number(e.target.value))}
        className="rounded border border-border bg-bg px-1 py-0.5 text-xs"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s} Min/s
          </option>
        ))}
      </select>
      <span className="px-1 text-xs tabular-nums text-muted">
        {formatDisplayDateTime(state.now_time)}
      </span>
      {toast && (
        <span
          className="max-w-xs truncate text-xs text-amber-300"
          title={toast}
        >
          {toast}
        </span>
      )}
      {state.ended && (
        <span className="text-xs text-amber-400">Gegenwart erreicht</span>
      )}
      {error && (
        <span className="max-w-xs truncate text-xs text-red-400" title={error}>
          {error}
        </span>
      )}
      <button type="button" className={`${btn} text-red-300`} onClick={onStop}>
        Beenden
      </button>
    </div>
  );
}
