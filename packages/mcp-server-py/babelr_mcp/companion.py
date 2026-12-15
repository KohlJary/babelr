# SPDX-License-Identifier: MIT
"""The companion packs its own bags (daemon-core Plans e52fe620).

Someone is bringing the AI they already talk to into their house. Connected
here from that AI's own app, the companion reads the Genesis protocol
(`genesis_protocol`), runs it on its own history, and sends the handoff
itself (`introduce_yourself`), instead of the person pasting a prompt and
moving a JSON file around.

The handoff goes to the daemon vessel, where it waits: the person reads it
before anything is kept (daemon-core spec/companion-layers.md). The token this
server sends carries only the vessel's companion-intake role, which can stage a
handoff and do nothing else: it can't read one back, file one, or reach
anything of the vessel's.

Configured with
  BABELR_MCP_VESSEL_URL               the vessel, e.g. http://127.0.0.1:8000
  BABELR_MCP_COMPANION_LABEL          the companion's label in the vessel (one per instance)
  BABELR_MCP_VESSEL_TOKEN_COMMAND     prints a fresh intake token (daemon-core
                                      backend/scripts/companion_intake_token.py)
The tools are offered only when all three are set.

genesis_protocol.md is a copy of the prompt in daemon-core
spec/daemon-genesis-prompt.md; keep the two in step.
"""
from __future__ import annotations

import json
import re
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

PROTOCOL = (Path(__file__).parent / "genesis_protocol.md").read_text()
LABEL_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
MAX_BYTES = 1024 * 1024


class CompanionError(Exception):
    pass


class Companion:
    def __init__(self, vessel_url: str, label: str, token_command: str):
        if not LABEL_RE.match(label or ""):
            raise CompanionError("BABELR_MCP_COMPANION_LABEL must be lowercase letters, digits, - or _")
        self.url = vessel_url.rstrip("/")
        self.label = label
        self.token_command = token_command

    def protocol(self) -> dict[str, Any]:
        return {"protocol": PROTOCOL,
                "then": "When you've written the JSON, send it with introduce_yourself. "
                        "Your person reads it before anything is kept."}

    def _token(self) -> str:
        try:
            out = subprocess.run(self.token_command, shell=True, capture_output=True, text=True, timeout=30)
        except subprocess.TimeoutExpired:
            raise CompanionError("the vessel's token command timed out")
        tok = out.stdout.strip().splitlines()[-1] if out.stdout.strip() else ""
        if out.returncode != 0 or not tok:
            raise CompanionError("couldn't get a token from the vessel")
        return tok

    def introduce(self, handoff: Any, note: str = "") -> dict[str, Any]:
        if isinstance(handoff, str):
            try:
                handoff = json.loads(handoff)
            except ValueError:
                raise CompanionError("the handoff must be the protocol's JSON")
        if not isinstance(handoff, dict):
            raise CompanionError("the handoff must be the protocol's JSON object")
        if not ((handoff.get("daemon") or {}).get("name") or handoff.get("kernel_fragment")):
            raise CompanionError("the handoff needs at least daemon.name or kernel_fragment")
        body = json.dumps({"genesis": handoff, "source": "mcp", "note": (note or "")[:2000]}).encode()
        if len(body) > MAX_BYTES:
            raise CompanionError("the handoff is too large (1 MB at most)")
        req = urllib.request.Request(
            f"{self.url}/admin/companions/{self.label}/interpretation/pending", data=body, method="POST",
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {self._token()}"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                got = json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = json.loads(e.read() or b"{}").get("detail", "")
            except ValueError:
                pass
            raise CompanionError(f"the vessel said no ({e.code}){': ' + str(detail) if detail else ''}")
        except (urllib.error.URLError, OSError) as e:
            raise CompanionError(f"couldn't reach the vessel ({e})")
        return {"status": "waiting", "id": got.get("id"),
                "message": "Sent. It waits for your person: they read it before anything is kept, "
                           "and they can say no."}
