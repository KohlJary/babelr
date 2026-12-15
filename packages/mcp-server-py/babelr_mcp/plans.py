# SPDX-License-Identifier: MIT
"""The house's plans, read-only (daemon-core Plans a1d5baeb: "the companion's memory, the
house chat, their plans").

An AI app connected to the house can see what the house is planning: each plan's goal,
its phases and whether they're approved, and each item with its status and resolution.
It reads through the Plans plugin as its own agent account, so it sees the plans of the
server it's in and nothing else. Nothing here changes a plan, approves anything, or
comments: the app can tell its person what's there, and the person acts in Babelr.

Needs the token's `plugins:read` scope. Without it the tools say so plainly instead of
returning a bare 403."""
from __future__ import annotations

from typing import Any, Callable
from urllib.parse import quote

from babelr_agent import BabelrError

BASE = "/plugins/plans"
BODY_MAX = 1500

NO_SCOPE = ("This connection can't read the house's plans: its token doesn't have the "
            "plugins:read scope. The house's owner can give it one (in a house made with "
            "./house up: run ./house connect claude-desktop again).")


def _cut(s: str | None, n: int = BODY_MAX) -> str:
    s = (s or "").strip()
    return s if len(s) <= n else s[:n].rstrip() + " …"


class Plans:
    def __init__(self, agent, server_id: Callable[[], str]):
        self.agent = agent
        self.server_id = server_id

    def _get(self, path: str) -> Any:
        try:
            return self.agent._req("GET", f"{BASE}{path}")
        except BabelrError as e:
            if e.status == 403:
                raise BabelrError(403, NO_SCOPE) from None
            raise

    def list(self) -> list[dict] | dict:
        rows = self._get(f"/plans?serverId={quote(self.server_id(), safe='')}") or []
        out = []
        for p in rows:
            if p.get("status") == "archived":
                continue
            items = p.get("itemCounts") or {}
            out.append({
                "slug": p.get("slug"), "title": p.get("title"), "goal": _cut(p.get("goal"), 400),
                "status": p.get("status"),
                "phases": {k: v for k, v in (p.get("phaseCounts") or {}).items() if v},
                "items_done": f"{items.get('done', 0)} of {items.get('total', 0)}",
                "waiting_on_this_account": p.get("awaitingMe") or 0,
                "updated": p.get("updatedAt"),
            })
        return out if out else {"plans": [], "note": "No plans in this house yet."}

    def read(self, slug: str) -> dict:
        d = self._get(f"/plans/{quote(slug.strip(), safe='')}") or {}
        items = d.get("items") or []
        phases = []
        for f in sorted(d.get("phases") or [], key=lambda f: f.get("position", 0)):
            mine = [i for i in items if i.get("phaseId") == f.get("id")]
            phases.append({
                "title": f.get("title"), "goal": _cut(f.get("goal"), 600), "status": f.get("status"),
                "waiting_on": f.get("awaiting") or [],
                "items": [{
                    "key": i.get("key"), "title": i.get("title"), "kind": i.get("kind"),
                    "status": i.get("status"), "owner": i.get("owner"),
                    "details": _cut(i.get("body")),
                    **({"resolution": _cut(i.get("resolution"))} if i.get("resolution") else {}),
                } for i in sorted(mine, key=lambda i: i.get("position", 0))],
            })
        return {"slug": d.get("slug"), "title": d.get("title"), "goal": d.get("goal"),
                "narrative": _cut(d.get("narrative"), 3000), "status": d.get("status"),
                "link": d.get("link"), "phases": phases}
