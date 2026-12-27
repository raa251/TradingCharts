import { execFileSync } from "node:child_process";
import type { NextConfig } from "next";

function git(...args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return ""; // kein Git / kein Repository: Version wird als "unbekannt" angezeigt
  }
}

// Git-Stand zum Zeitpunkt des Builds (Anzeige in den Einstellungen).
const [commit = "", commitDate = ""] = git("log", "-1", "--abbrev=7", "--format=%h|%cI").split("|");
const dirty = git(
  "status", "--porcelain", "--untracked-files=no", "--", ":/", ":(top,exclude)frontend/package-lock.json",
);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: {
    NEXT_PUBLIC_BUILD_COMMIT: commit,
    NEXT_PUBLIC_BUILD_DATE: commitDate,
    NEXT_PUBLIC_BUILD_DIRTY: dirty ? "1" : "",
  },
};

export default nextConfig;
