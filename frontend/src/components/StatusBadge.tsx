"use client";

import type { WsState } from "@/hooks/useMarketStream";
import { formatUtcOffset } from "@/lib/format";
import type { ConnectionStatus } from "@/lib/types";

export type Health = "ok" | "warn" | "error";

export function describeConnection(
  wsState: WsState,
  status: ConnectionStatus | null,
): { health: Health; label: string; detail: string } {
  if (wsState !== "open") {
    return {
      health: "error",
      label: wsState === "connecting" ? "Verbinde mit Backend …" : "Backend nicht erreichbar",
      detail: "Läuft das Backend auf Port 8000? Es wird automatisch erneut verbunden.",
    };
  }
  if (!status) return { health: "warn", label: "Warte auf Status …", detail: "" };
  switch (status.state) {
    case "connected":
      return {
        health: "ok",
        label: "MT5 verbunden",
        detail: [status.server, `Serverzeit ${formatUtcOffset(status.server_utc_offset_seconds)}`, "nur lesend"]
          .filter(Boolean)
          .join(" · "),
      };
    case "connecting":
      return { health: "warn", label: "MT5 verbindet …", detail: status.message ?? "" };
    default:
      return { health: "error", label: "MT5 getrennt", detail: status.message ?? "" };
  }
}

const DOT: Record<Health, string> = {
  ok: "bg-up",
  warn: "bg-warn animate-pulse",
  error: "bg-down",
};

export function StatusBadge({ wsState, status }: { wsState: WsState; status: ConnectionStatus | null }) {
  const { health, label, detail } = describeConnection(wsState, status);
  return (
    <div
      className="flex items-center gap-2 rounded px-2 py-1 text-xs text-text"
      title={detail}
      data-testid="status-badge"
      data-health={health}
    >
      <span className={`inline-block h-2 w-2 rounded-full ${DOT[health]}`} />
      <span>{label}</span>
      {health === "ok" && status?.server_utc_offset_seconds !== undefined && (
        <span className="hidden text-muted xl:inline">· {formatUtcOffset(status.server_utc_offset_seconds)}</span>
      )}
    </div>
  );
}
