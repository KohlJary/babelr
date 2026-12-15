# SPDX-License-Identifier: MIT
import pytest
from babelr_agent import BabelrError

from babelr_mcp.plans import NO_SCOPE, Plans

PLAN = {
    "slug": "a-plan-x1", "title": "Get the garden in", "goal": "Tomatoes by July", "status": "active",
    "narrative": "Beds first.", "link": "/plans/a-plan-x1",
    "phases": [{"id": "f2", "position": 1, "title": "Plant", "goal": "", "status": "proposed", "awaiting": ["sam"]},
               {"id": "f1", "position": 0, "title": "Beds", "goal": "Build two", "status": "approved", "awaiting": []}],
    "items": [{"id": "i2", "phaseId": "f1", "position": 1, "key": "HS-2", "title": "Soil", "kind": "build",
               "status": "open", "owner": None, "body": "x" * 4000, "resolution": ""},
              {"id": "i1", "phaseId": "f1", "position": 0, "key": "HS-1", "title": "Wood", "kind": "build",
               "status": "done", "owner": "sam", "body": "cedar", "resolution": "bought it"},
              {"id": "i3", "phaseId": "f2", "position": 0, "key": "HS-3", "title": "Seeds", "kind": "ask",
               "status": "open", "owner": None, "body": "", "resolution": ""}],
}


class Agent:
    def __init__(self, err=None):
        self.err = err
        self.calls = []

    def _req(self, method, path, body=None):
        self.calls.append((method, path))
        if self.err:
            raise self.err
        if path.startswith("/plugins/plans/plans?"):
            return [{**PLAN, "phaseCounts": {"draft": 0, "proposed": 1, "approved": 1, "done": 0, "declined": 0},
                     "itemCounts": {"total": 3, "done": 1}, "awaitingMe": 0, "updatedAt": "2026-12-15"},
                    {"slug": "old", "title": "Old", "status": "archived"}]
        if path == "/plugins/plans/plans/a-plan-x1":
            return PLAN
        raise BabelrError(404, "plan not found")


def test_list_is_this_server_only_and_skips_archived():
    a = Agent()
    got = Plans(a, lambda: "s 1").list()
    assert a.calls == [("GET", "/plugins/plans/plans?serverId=s%201")]
    assert [p["slug"] for p in got] == ["a-plan-x1"]
    assert got[0]["phases"] == {"proposed": 1, "approved": 1} and got[0]["items_done"] == "1 of 3"


def test_read_orders_phases_and_items_and_trims_long_text():
    got = Plans(Agent(), lambda: "s1").read(" a-plan-x1 ")
    assert [f["title"] for f in got["phases"]] == ["Beds", "Plant"]
    beds = got["phases"][0]
    assert [i["key"] for i in beds["items"]] == ["HS-1", "HS-2"]
    assert beds["items"][0]["resolution"] == "bought it" and "resolution" not in beds["items"][1]
    assert len(beds["items"][1]["details"]) < 1600 and beds["items"][1]["details"].endswith("…")
    assert got["phases"][1]["waiting_on"] == ["sam"]


def test_a_slug_cant_walk_to_another_route():
    a = Agent()
    with pytest.raises(BabelrError):
        Plans(a, lambda: "s1").read("../../servers")
    assert a.calls[-1][1] == "/plugins/plans/plans/..%2F..%2Fservers"


def test_a_token_without_plugins_read_gets_a_plain_answer():
    with pytest.raises(BabelrError) as e:
        Plans(Agent(BabelrError(403, "missing scope plugins:read")), lambda: "s1").list()
    assert NO_SCOPE in str(e.value)


def test_empty_house_says_so():
    class Empty(Agent):
        def _req(self, method, path, body=None):
            return []
    assert Plans(Empty(), lambda: "s1").list()["plans"] == []
