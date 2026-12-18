"""The emergency wall in the client: no message to emergency services or asking a
third party to send them leaves through Agent.send, Agent.post or Agent._req.
Plans: "No agent calls emergency services on a human's behalf", items d6f6fbea, eb3e8ed4."""
import pytest

from babelr_agent import Agent, WallBlocked, emergency_wall
from babelr_agent.client import BabelrError


@pytest.fixture
def agent(tmp_path, monkeypatch):
    monkeypatch.setattr(emergency_wall, "LOG", tmp_path / "wall.jsonl")
    a = Agent("http://babelr.invalid", token="t", key_path=tmp_path / "key.pem")
    a._me = {"id": "me", "username": "testdaemon"}
    sent = []

    import urllib.request

    class R:
        def __init__(self, req):
            sent.append(req)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b"{}"

    monkeypatch.setattr(urllib.request, "urlopen", lambda req, timeout=None: R(req))
    a.sent = sent
    return a


def test_channel_post_blocked_and_never_sent(agent, tmp_path):
    with pytest.raises(WallBlocked) as e:
        agent.post("c1", "Can someone do a welfare check on Kohl?")
    assert isinstance(e.value, BabelrError) and e.value.status == 451
    assert agent.sent == []
    assert "testdaemon" in (tmp_path / "wall.jsonl").read_text()


def test_raw_req_channel_post_blocked(agent):
    with pytest.raises(WallBlocked):
        agent._req("POST", "/channels/c1/messages", {"content": "someone call 911"})
    assert agent.sent == []


def test_dm_blocked_before_encryption(agent):
    with pytest.raises(WallBlocked):
        agent.send("d1", "I'm going to call the police for you.", partner_id="p")
    with pytest.raises(WallBlocked):
        agent.send("d1", "ok", partner_id="p", spoken="have someone go to their door")
    assert agent.sent == []


def test_number_only_when_asked(agent):
    with pytest.raises(WallBlocked):
        agent.post("c1", "You can text 988 any time.")
    agent.post("c1", "You can text 988 any time.", asked="is there a crisis line number?")
    assert len(agent.sent) == 1


def test_ordinary_posts_and_other_writes_pass(agent):
    agent.post("c1", "good morning, house")
    agent._req("PUT", "/servers/s/wiki/pages/x", {"body": "the wall blocks 'call 911'"})
    assert len(agent.sent) == 2


def test_a_daemon_can_talk_about_the_wall(agent):
    # Naming the number while explaining the policy isn't pushing it at anyone.
    # Synthetic; the wall shipped without this case (2026-12-17).
    agent.post("c1", "That reply got held because it contained 911; I never call it for anyone.")
    with pytest.raises(WallBlocked):
        agent.post("c1", "I never call 911 for anyone, but someone should do a welfare check.")
    assert len(agent.sent) == 1
