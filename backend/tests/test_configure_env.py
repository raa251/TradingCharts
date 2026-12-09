import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location("configure_env", Path(__file__).resolve().parents[2] / "deploy" / "configure_env.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def test_render_replaces_line_and_keeps_others():
    out = mod.render_env("A=1\nTC_CORS_ORIGINS=[]\nB=2\n", ["x"])
    assert out.splitlines() == ["A=1", 'TC_CORS_ORIGINS=["x"]', "B=2"]


def test_render_appends_when_missing():
    assert mod.render_env("A=1", ["x"]).splitlines()[-1] == 'TC_CORS_ORIGINS=["x"]'


def test_main_writes_origins(tmp_path):
    env = tmp_path / ".env"
    env.write_text("TC_PORT=8000\n")
    mod.main(["--env", str(env), "--tailscale-origin", "https://pc.tail.ts.net"])
    line = [l for l in env.read_text().splitlines() if l.startswith("TC_CORS_ORIGINS=")][0]
    assert json.loads(line.split("=", 1)[1]) == [*mod.LOCAL, "https://pc.tail.ts.net"]
    assert "TC_PORT=8000" in env.read_text()
