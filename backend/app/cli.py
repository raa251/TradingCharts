"""Verwaltung des Benutzers (kein Passwort im Code, keine Registrierung über das Web).

    python -m app.cli create-user <name>
    python -m app.cli set-password <name>   (beendet alle bestehenden Sessions)
"""

from __future__ import annotations

import argparse
import getpass
import sys

from app.auth import create_user, set_password
from app.config import get_settings
from app.db import Database


def _ask_password() -> str:
    first = getpass.getpass("Passwort: ")
    if first != getpass.getpass("Passwort wiederholen: "):
        raise ValueError("Passwörter stimmen nicht überein")
    return first


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("create-user", "set-password"):
        sub.add_parser(name).add_argument("username")
    args = parser.parse_args(argv)

    db = Database(get_settings().database_url)
    db.create_all()
    try:
        password = _ask_password()
        with db.session() as session:
            if args.command == "create-user":
                create_user(session, args.username, password)
                print(f"Benutzer '{args.username}' angelegt.")
            else:
                set_password(session, args.username, password)
                print(f"Passwort für '{args.username}' geändert; alle Sessions beendet.")
    except ValueError as exc:
        print(f"Fehler: {exc}", file=sys.stderr)
        return 1
    finally:
        db.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
