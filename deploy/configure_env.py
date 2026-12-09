"""Hilfsskript fuer install.bat (nur Standardbibliothek).

  python deploy/configure_env.py [--tailscale-origin https://pc.tailnet.ts.net] [--env backend/.env]

Setzt TC_CORS_ORIGINS in backend/.env. Ohne --tailscale-origin wird versucht, den Namen aus
`tailscale status --json` zu ermitteln. Andere Zeilen der .env bleiben unveraendert.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

LOCAL = ["http://localhost:3000", "http://127.0.0.1:3000"]


def detect_tailscale_origin() -> str | None:
    try:
        out = subprocess.run(["tailscale", "status", "--json"], capture_output=True, text=True, timeout=10, check=True).stdout
        name = (json.loads(out).get("Self") or {}).get("DNSName") or ""
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    name = name.rstrip(".")
    return f"https://{name}" if name else None


def render_env(text: str, origins: list[str]) -> str:
    line = "TC_CORS_ORIGINS=" + json.dumps(origins)
    lines = text.splitlines()
    for i, existing in enumerate(lines):
        if existing.startswith("TC_CORS_ORIGINS="):
            lines[i] = line
            break
    else:
        lines.append(line)
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--env", default=str(Path(__file__).resolve().parent.parent / "backend" / ".env"))
    parser.add_argument("--tailscale-origin")
    args = parser.parse_args(argv)

    origin = args.tailscale_origin or detect_tailscale_origin()
    path = Path(args.env)
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    origins = LOCAL + ([origin] if origin and origin not in LOCAL else [])
    path.write_text(render_env(text, origins), encoding="utf-8")
    print(f"CORS-Origins: {', '.join(origins)}")
    if not origin:
        print("Hinweis: Tailscale-Adresse nicht erkannt (Tailscale nicht installiert/angemeldet?).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
