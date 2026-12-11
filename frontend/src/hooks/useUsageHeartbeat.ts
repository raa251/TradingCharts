"use client";

import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/timezone";

const INTERVAL_MS = 30_000;
const IDLE_MS = 5 * 60_000;

/**
 * Meldet alle 30 s die aktiv verbrachte Zeit (Tab sichtbar und Bedienung in den letzten 5 Minuten oder
 * Wiedergabe läuft). "backtest" zählt auf die Backtest-Sitzung und die Tagesstatistik.
 */
export function useUsageHeartbeat(mode: "chart" | "backtest", replayId: string | null, playing: boolean) {
  const ref = useRef({ mode, replayId, playing });
  ref.current = { mode, replayId, playing };

  useEffect(() => {
    let lastActivity = Date.now();
    let last = Date.now();
    const touch = () => {
      lastActivity = Date.now();
    };
    const events = ["pointerdown", "pointermove", "keydown", "touchstart", "wheel"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = Math.min(60, Math.round((now - last) / 1000));
      last = now;
      const { mode: m, replayId: id, playing: p } = ref.current;
      const active = document.visibilityState === "visible" && (p || now - lastActivity < IDLE_MS);
      if (!active || elapsed < 1) return;
      api
        .usageHeartbeat({ seconds: elapsed, mode: m, day: formatDate(now / 1000), replay_id: m === "backtest" && id ? id : undefined })
        .catch(() => {});
    }, INTERVAL_MS);
    return () => {
      clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, touch));
    };
  }, []);
}
