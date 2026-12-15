# SPDX-License-Identifier: MIT
"""The companion packs its own bags: introduce_yourself sends the handoff to the
vessel with an intake token, and it waits for the person (daemon-core e52fe620)."""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from babelr_mcp.companion import PROTOCOL, Companion, CompanionError

HANDOFF = {"daemon": {"label": "wren", "name": "Wren"}, "kernel_fragment": "I am Wren."}


@pytest.fixture
def vessel():
    got = []

    class H(BaseHTTPRequestHandler):
        status = 200

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            got.append({"path": self.path, "auth": self.headers.get("Authorization"), "body": body})
            code = 400 if body["genesis"].get("refuse") else 200
            out = json.dumps({"detail": "nope"} if code != 200 else {"id": "abc123def456", "status": "waiting"})
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(out.encode())

        def log_message(self, *a):
            pass

    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_port}", got
    srv.shutdown()


def test_protocol_is_the_genesis_prompt():
    c = Companion("http://x", "wren", "echo t")
    p = c.protocol()
    assert p["protocol"] == PROTOCOL and PROTOCOL.startswith("# Daemon Genesis Protocol")
    assert '"kernel_fragment"' in PROTOCOL and "introduce_yourself" in p["then"]


def test_introduce_stages_with_a_fresh_token(vessel):
    url, got = vessel
    c = Companion(url, "wren", "echo first-line; echo the-token")
    r = c.introduce(HANDOFF, note="hi")
    assert r == {"status": "waiting", "id": "abc123def456", "message": r["message"]}
    assert "read it before anything is kept" in r["message"]
    assert got[0]["path"] == "/admin/companions/wren/interpretation/pending"
    assert got[0]["auth"] == "Bearer the-token"
    assert got[0]["body"] == {"genesis": HANDOFF, "source": "mcp", "note": "hi"}


def test_a_json_string_is_accepted_too(vessel):
    url, got = vessel
    Companion(url, "wren", "echo t").introduce(json.dumps(HANDOFF))
    assert got[0]["body"]["genesis"] == HANDOFF


@pytest.mark.parametrize("bad", ["not json", ["a"], {"profile": {}}])
def test_bad_handoffs_never_leave(vessel, bad):
    url, got = vessel
    with pytest.raises(CompanionError):
        Companion(url, "wren", "echo t").introduce(bad)
    assert got == []


def test_vessel_refusal_and_token_failure_are_errors(vessel):
    url, got = vessel
    with pytest.raises(CompanionError, match="nope"):
        Companion(url, "wren", "echo t").introduce({**HANDOFF, "refuse": True})
    with pytest.raises(CompanionError, match="token"):
        Companion(url, "wren", "exit 3").introduce(HANDOFF)
    with pytest.raises(CompanionError, match="reach"):
        Companion("http://127.0.0.1:9", "wren", "echo t").introduce(HANDOFF)


def test_label_is_checked():
    with pytest.raises(CompanionError):
        Companion("http://x", "../etc", "echo t")


def _build(tmp_path, monkeypatch, **env):
    from babelr_mcp import server
    tools = {}

    class FakeMCP:
        def __init__(self, *a, **k): pass
        def custom_route(self, *a, **k): return lambda f: f
        def tool(self, **k):
            def deco(f):
                tools[f.__name__] = f
                return f
            return deco

    base = {"BABELR_MCP_ISSUER": "https://h.example", "BABELR_MCP_OWNERS": "kohl",
            "BABELR_MCP_STATE": str(tmp_path / "s.json"), "BABELR_MCP_KEY": str(tmp_path / "k.pem")}
    for k, v in {**base, **env}.items():
        monkeypatch.setenv(k, v)
    for k in ("BABELR_MCP_VESSEL_URL", "BABELR_MCP_COMPANION_LABEL", "BABELR_MCP_VESSEL_TOKEN_COMMAND"):
        if k not in env:
            monkeypatch.delenv(k, raising=False)
    (tmp_path / "tok").write_text("t")
    monkeypatch.setenv("BABELR_MCP_TOKEN", str(tmp_path / "tok"))
    monkeypatch.setattr(server, "FastMCP", FakeMCP)
    monkeypatch.setattr(server, "Agent", lambda *a, **k: type("A", (), {"publish_key": lambda s: None})())
    server.build()
    return tools


def test_tools_only_when_the_vessel_is_configured(tmp_path, monkeypatch, vessel):
    assert "introduce_yourself" not in _build(tmp_path, monkeypatch)
    url, got = vessel
    tools = _build(tmp_path, monkeypatch, BABELR_MCP_VESSEL_URL=url, BABELR_MCP_COMPANION_LABEL="wren",
                   BABELR_MCP_VESSEL_TOKEN_COMMAND="echo t")
    assert "Daemon Genesis Protocol" in tools["genesis_protocol"]()["protocol"]
    assert tools["introduce_yourself"](HANDOFF)["status"] == "waiting"
    assert tools["introduce_yourself"]({"x": 1}) == {"error": "the handoff needs at least daemon.name or kernel_fragment"}
