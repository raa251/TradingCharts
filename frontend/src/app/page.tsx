"use client";

import { AuthGate } from "@/components/AuthGate";
import { TradingTerminal } from "@/components/TradingTerminal";

export default function Page() {
  return (
    <AuthGate>{({ me, logout }) => <TradingTerminal username={me.username} authEnabled={me.auth_enabled} onLogout={logout} />}</AuthGate>
  );
}
