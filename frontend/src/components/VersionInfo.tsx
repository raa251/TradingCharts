"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { BuildInfo } from "@/lib/types";

/** Stand der Oberfläche, beim Build von next.config.ts eingebrannt. */
function frontendBuild() {
  return {
    commit: process.env.NEXT_PUBLIC_BUILD_COMMIT || null,
    commit_date: process.env.NEXT_PUBLIC_BUILD_DATE || null,
    dirty: process.env.NEXT_PUBLIC_BUILD_DIRTY === "1",
  };
}

function describe(b: Omit<BuildInfo, "version">): string {
  if (!b.commit) return "unbekannt";
  const date = b.commit_date
    ? new Date(b.commit_date).toLocaleString("de-AT", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "";
  return [b.commit, date, b.dirty ? "lokal geändert" : ""]
    .filter(Boolean)
    .join(" · ");
}

export function VersionInfo() {
  const [server, setServer] = useState<BuildInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    api
      .version(ctrl.signal)
      .then(setServer)
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, []);

  const ui = frontendBuild();
  const mismatch =
    !!ui.commit && !!server?.commit && ui.commit !== server.commit;

  return (
    <section
      className="border-t border-border p-3 text-xs text-muted"
      aria-label="Version"
    >
      <h3 className="mb-2 font-semibold uppercase tracking-wide">
        Version {server?.version}
      </h3>
      <p>Oberfläche: {describe(ui)}</p>
      <p>
        Server:{" "}
        {server ? describe(server) : failed ? "nicht abrufbar" : "lädt …"}
      </p>
      {mismatch && (
        <p className="mt-1 text-amber-400">
          Oberfläche und Server laufen auf verschiedenem Stand. Frontend neu
          bauen bzw. Server neu starten.
        </p>
      )}
    </section>
  );
}
