"use client";

import { useEffect, useRef, useState } from "react";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { wsUrl } from "@/lib/config";
import type { Candle, ConnectionStatus, ServerMessage, Tick, Timeframe } from "@/lib/types";

export type WsState = "connecting" | "open" | "closed";

interface Options {
  symbol: string | null;
  timeframe: Timeframe;
  onTick?: (tick: Tick) => void;
  onCandle?: (candle: Candle) => void;
  /** Wird bei jedem (Wieder-)Verbinden aufgerufen; `reconnect` ist true ab der zweiten Verbindung. */
  onOpen?: (info: { reconnect: boolean }) => void;
  onStreamError?: (error: { code: string; message: string }) => void;
}

const HEARTBEAT_MS = 10_000;
const STALE_MS = 25_000;
const MAX_BACKOFF_MS = 10_000;

function clientId(): string {
  try {
    let id = sessionStorage.getItem("tc-client-id");
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem("tc-client-id", id);
    }
    return id;
  } catch {
    return Math.random().toString(36).slice(2);
  }
}

/**
 * Eine WebSocket-Verbindung pro Browser-Tab (client_id) mit automatischer Wiederverbindung
 * und Heartbeat. Das Abo (Symbol, Timeframe) folgt den Props; Events anderer Abos
 * (z. B. kurz nach einem Wechsel) werden verworfen.
 */
export function useMarketStream(options: Options) {
  const { symbol, timeframe } = options;
  const [wsState, setWsState] = useState<WsState>("connecting");
  const [status, setStatus] = useState<ConnectionStatus | null>(null);

  const handlers = useRef(options);
  handlers.current = options;
  const wsRef = useRef<WebSocket | null>(null);
  const subRef = useRef<{ symbol: string | null; timeframe: Timeframe }>({ symbol, timeframe });
  subRef.current = { symbol, timeframe };

  // Verbindung (einmalig)
  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let hasOpened = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let lastMessageAt = Date.now();
    const id = clientId();

    const sendSubscribe = (ws: WebSocket) => {
      const { symbol: s, timeframe: tf } = subRef.current;
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify(s ? { op: "subscribe", symbol: s, timeframe: tf } : { op: "unsubscribe" }));
    };

    const connect = () => {
      if (disposed) return;
      setWsState("connecting");
      const ws = new WebSocket(wsUrl("/ws/market", { client_id: id }));
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        lastMessageAt = Date.now();
        setWsState("open");
        sendSubscribe(ws);
        handlers.current.onOpen?.({ reconnect: hasOpened });
        hasOpened = true;
        heartbeat = setInterval(() => {
          if (Date.now() - lastMessageAt > STALE_MS) {
            ws.close(); // hängende Verbindung -> Reconnect
            return;
          }
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: "ping" }));
        }, HEARTBEAT_MS);
      };

      ws.onmessage = (event) => {
        lastMessageAt = Date.now();
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data as string) as ServerMessage;
        } catch {
          return;
        }
        const current = subRef.current;
        switch (msg.type) {
          case "status":
            setStatus(msg.data);
            break;
          case "tick":
            if (msg.symbol === current.symbol) handlers.current.onTick?.(msg.data);
            break;
          case "candle":
            if (msg.symbol === current.symbol && msg.timeframe === current.timeframe) {
              handlers.current.onCandle?.(msg.data);
            }
            break;
          case "error":
            handlers.current.onStreamError?.({ code: msg.code, message: msg.message });
            break;
          default:
            break;
        }
      };

      ws.onclose = (event) => {
        clearInterval(heartbeat);
        if (wsRef.current === ws) wsRef.current = null;
        if (disposed) return;
        setWsState("closed");
        // 4401 = nicht angemeldet: die App zeigt die Anmeldung, danach wird neu verbunden (Remount)
        if (event.code === 4401) {
          window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
          return;
        }
        // 4000 = durch neuere Verbindung desselben Tabs ersetzt, 4403 = Origin nicht erlaubt
        if (event.code === 4000 || event.code === 4403) return;
        const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt++);
        reconnectTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => ws.close();
    };

    // Verzögert starten: React-StrictMode mountet Effekte in dev doppelt, die erste Verbindung wird so nie aufgebaut.
    const startTimer = setTimeout(connect, 0);

    return () => {
      disposed = true;
      clearTimeout(startTimer);
      clearTimeout(reconnectTimer);
      clearInterval(heartbeat);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        ws.close(1000);
      }
    };
  }, []);

  // Abo folgt Symbol/Timeframe
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify(symbol ? { op: "subscribe", symbol, timeframe } : { op: "unsubscribe" }),
      );
    }
  }, [symbol, timeframe]);

  return { wsState, status };
}
