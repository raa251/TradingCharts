from __future__ import annotations

from sqlalchemy import select

from app import cli
from app.db import Database
from app.db_models import User


def test_create_user_and_reject_duplicate(tmp_path, monkeypatch, capsys):
    url = f"sqlite:///{tmp_path / 'sub' / 'tc.db'}"  # Verzeichnis wird angelegt
    monkeypatch.setattr(cli, "get_settings", lambda: type("S", (), {"database_url": url})())
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": "ein langes passwort")

    assert cli.main(["create-user", "raaa"]) == 0
    assert "angelegt" in capsys.readouterr().out
    assert cli.main(["create-user", "raaa"]) == 1
    assert "existiert bereits" in capsys.readouterr().err

    db = Database(url)
    with db.session() as s:
        assert s.scalar(select(User.username)) == "raaa"
    db.dispose()


def test_password_mismatch_and_too_short(tmp_path, monkeypatch, capsys):
    url = f"sqlite:///{tmp_path / 'tc.db'}"
    monkeypatch.setattr(cli, "get_settings", lambda: type("S", (), {"database_url": url})())
    answers = iter(["ein langes passwort", "etwas anderes"])
    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": next(answers))
    assert cli.main(["create-user", "raaa"]) == 1
    assert "stimmen nicht überein" in capsys.readouterr().err

    monkeypatch.setattr(cli.getpass, "getpass", lambda prompt="": "kurz")
    assert cli.main(["create-user", "raaa"]) == 1
    assert "mindestens" in capsys.readouterr().err
