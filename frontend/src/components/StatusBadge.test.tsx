import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBadge, describeConnection } from "./StatusBadge";
import type { ConnectionStatus } from "@/lib/types";

const status = (over: Partial<ConnectionStatus> = {}): ConnectionStatus => ({
  provider: "metatrader5",
  state: "connected",
  message: null,
  server: "Demo-Server",
  server_utc_offset_seconds: 7200,
  offset_source: "detected",
  read_only: true,
  updated_at_ms: 0,
  ...over,
});

describe("describeConnection", () => {
  it("Backend nicht erreichbar hat Vorrang vor dem MT5-Status", () => {
    expect(describeConnection("closed", status()).health).toBe("error");
    expect(describeConnection("closed", status()).label).toMatch(/Backend/);
    expect(describeConnection("connecting", null).label).toMatch(/Verbinde/);
  });

  it("zeigt MT5-Zustände", () => {
    expect(describeConnection("open", status()).health).toBe("ok");
    expect(describeConnection("open", status()).detail).toContain("UTC+2");
    expect(describeConnection("open", status({ state: "connecting", message: "Kein Broker" })).health).toBe("warn");
    const down = describeConnection("open", status({ state: "disconnected", message: "MT5 nicht gestartet" }));
    expect(down.health).toBe("error");
    expect(down.detail).toBe("MT5 nicht gestartet");
  });
});

describe("<StatusBadge />", () => {
  it("rendert Label und Health-Attribut", () => {
    render(<StatusBadge wsState="open" status={status({ state: "disconnected", message: "x" })} />);
    expect(screen.getByTestId("status-badge").dataset.health).toBe("error");
    expect(screen.getByText("MT5 getrennt")).toBeTruthy();
  });
});
