"""The Python client and the browser's WebCrypto read each other's DMs."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from babelr_agent import crypto

HERE = Path(__file__).parent
needs_node = pytest.mark.skipif(not shutil.which("node"), reason="needs node for WebCrypto")


def _node(script, payload):
    r = subprocess.run(["node", str(HERE / script)], input=json.dumps(payload),
                       capture_output=True, text=True, check=True)
    return json.loads(r.stdout), r.stderr


def test_roundtrip_in_python():
    a, b = crypto.generate_key(), crypto.generate_key()
    ka = crypto.shared_key(a, crypto.public_jwk(b))
    kb = crypto.shared_key(b, crypto.public_jwk(a))
    assert ka == kb and len(ka) == 32
    ct, iv = crypto.encrypt("hey cass, it's robokohl ⊖", ka)
    assert len(iv) == 16  # what the server's IV check expects
    assert crypto.decrypt(ct, iv, kb) == "hey cass, it's robokohl ⊖"


def test_fresh_iv_every_time():
    k = crypto.shared_key(crypto.generate_key(), crypto.public_jwk(crypto.generate_key()))
    assert crypto.encrypt("x", k)[1] != crypto.encrypt("x", k)[1]


@needs_node
def test_browser_to_agent_and_back():
    agent = crypto.generate_key()
    out, priv = _node("webcrypto.mjs", {"partnerJwk": crypto.public_jwk(agent), "plaintext": "from the browser"})
    browser_jwk = out["jwk"]
    key = crypto.shared_key(agent, browser_jwk)
    assert crypto.decrypt(out["ciphertext"], out["iv"], key) == "from the browser"

    ct, iv = crypto.encrypt("from the agent", key)
    back, _ = _node("webcrypto_decrypt.mjs", {"privJwk": json.loads(priv), "partnerJwk": crypto.public_jwk(agent),
                                               "ciphertext": ct, "iv": iv})
    assert back["plaintext"] == "from the agent"


def test_key_file_is_private_and_reused(tmp_path):
    p = tmp_path / "k" / "key.pem"
    k1 = crypto.load_or_create_key(p)
    assert oct(p.stat().st_mode & 0o777) == "0o600"
    k2 = crypto.load_or_create_key(p)
    assert crypto.public_jwk(k1) == crypto.public_jwk(k2)


def test_public_jwk_has_no_private_part():
    assert "d" not in crypto.public_jwk(crypto.generate_key())


def test_refuses_a_key_file_others_can_read(tmp_path):
    p = tmp_path / "key.pem"
    crypto.load_or_create_key(p)
    p.chmod(0o644)
    with pytest.raises(PermissionError):
        crypto.load_or_create_key(p)


def test_a_corrupt_key_file_says_so(tmp_path):
    p = tmp_path / "key.pem"
    p.write_bytes(b"")
    p.chmod(0o600)
    with pytest.raises(ValueError, match="not a usable key"):
        crypto.load_or_create_key(p)


def test_messages_say_why_they_cant_be_read():
    from babelr_agent.client import Agent

    k = crypto.shared_key(crypto.generate_key(), crypto.public_jwk(crypto.generate_key()))
    other = crypto.shared_key(crypto.generate_key(), crypto.public_jwk(crypto.generate_key()))
    ct, iv = crypto.encrypt("hi", k)
    assert Agent._open(ct, iv, k) == ("hi", None)
    assert Agent._open(ct, iv, other) == (None, "undecryptable")
    assert Agent._open("%%%", iv, k) == (None, "bad-format")


def test_retries_are_the_messages_whose_author_asked_this_agent():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    a._me = {"id": "rk"}
    status = lambda agent, state: {"agent": {"id": agent}, "state": state}  # noqa: E731
    msgs = [
        {"id": "m1", "agent_status": [status("rk", "retry")]},
        {"id": "m2", "agent_status": [status("cass", "retry")]},
        {"id": "m3", "agent_status": [status("rk", "failed")]},
        {"id": "m4", "agent_status": []},
    ]
    assert [m["id"] for m in a.retries(msgs)] == ["m1"]


def test_messages_carry_their_reactions():
    from babelr_agent.client import Agent

    k = crypto.shared_key(crypto.generate_key(), crypto.public_jwk(crypto.generate_key()))
    ct, iv = crypto.encrypt("hi", k)
    a = Agent.__new__(Agent)
    a._key_for = lambda partner, refresh=False: k
    msg = lambda i, **extra: {"message": {"id": i, "published": "t", "content": ct,  # noqa: E731
                                          "properties": {"encrypted": True, "iv": iv}, **extra},
                              "author": {"preferredUsername": "cass"}}
    a._req = lambda method, path, body=None: {"messages": [msg("m1", reactions={"🔒": ["cass-id"]}), msg("m2")]}
    got = {m["id"]: m for m in a.messages("dm1", partner_id="p")}
    assert got["m1"]["reactions"] == {"🔒": ["cass-id"]} and got["m1"]["text"] == "hi"
    assert got["m2"]["reactions"] == {}


def test_welcome_calls_hit_the_welcome_routes():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    calls = []
    a._req = lambda method, path, body=None: calls.append((method, path, body)) or (
        [{"invitedAs": "Mom"}] if path.startswith("/welcomes?") else []
    )
    a.welcome_settings()
    a.set_welcoming("srv")
    a.set_welcoming("srv", False)
    a.welcomes()
    a.welcomes("all")
    a.welcome_done("w1")
    assert a.welcomes()[0]["invited_as"] == "Mom"
    a.guest_cards("srv")
    assert calls == [
        ("GET", "/welcome/settings", None),
        ("PUT", "/servers/srv/welcome", {"welcoming": True}),
        ("PUT", "/servers/srv/welcome", {"welcoming": False}),
        ("GET", "/welcomes?state=pending", None),
        ("GET", "/welcomes?state=all", None),
        ("POST", "/welcomes/w1/done", None),
        ("GET", "/welcomes?state=pending", None),
        ("GET", "/servers/srv/guest-cards", None),
    ]


def test_ensure_key_publishes_only_on_a_mismatch(tmp_path):
    from babelr_agent.client import Agent

    a = Agent("http://x", "bt_t", tmp_path / "k.pem")
    a._me = {"id": "me"}
    server = {"publicKey": {"kty": "EC", "crv": "P-256", "x": "other", "y": "other"}}
    published = []

    def req(method, path, body=None):
        if method == "GET":
            return server
        published.append(body)
        server["publicKey"] = body["publicKey"]

    a._req = req
    assert a.ensure_key() is True and len(published) == 1
    assert a.ensure_key() is False and len(published) == 1


def test_send_writes_a_spoken_version_under_its_own_iv():
    from babelr_agent.client import Agent

    k = crypto.shared_key(crypto.generate_key(), crypto.public_jwk(crypto.generate_key()))
    a = Agent.__new__(Agent)
    a._key_for = lambda partner, refresh=False: k
    sent = []
    a._req = lambda method, path, body=None: sent.append(body) or {}
    a.send("dm1", "The long version, with a list:\n- one\n- two", partner_id="p", spoken="Two things: one and two.")
    a.send("dm1", "No spoken version here.", partner_id="p")
    props = sent[0]["properties"]
    assert props["spoken"]["iv"] != props["iv"]
    assert crypto.decrypt(props["spoken"]["content"], props["spoken"]["iv"], k) == "Two things: one and two."
    assert "spoken" not in sent[1]["properties"]


def test_dm_requests_use_the_server_routes():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    calls = []
    a._req = lambda method, path, body=None: calls.append((method, path)) or None
    assert a.dm_requests() == []
    a.accept_request("d1")
    a.decline_request("d2")
    assert calls == [("GET", "/dms/requests"), ("POST", "/dms/d1/request/accept"),
                     ("POST", "/dms/d2/request/decline")]


def test_activity_is_marked_on_posts_and_dms():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    sent = []
    a._req = lambda method, path, body=None: sent.append(body) or {}
    a.post("c1", "synced 3 notes", activity="sync:1")
    a.post("c1", "hello")
    a.post("c1", "status", activity=True)
    assert sent[0]["properties"] == {"activity": {"run": "sync:1"}}
    assert "properties" not in sent[1]
    assert sent[2]["properties"] == {"activity": {}}


def test_now_and_state_go_to_the_server_routes():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    calls = []
    a._req = lambda method, path, body=None: calls.append((method, path, body)) or {}
    a.set_now("reading")
    a.set_state("working", model="haiku")
    a.set_state(None)
    assert calls == [
        ("PUT", "/me/now", {"text": "reading"}),
        ("PUT", "/me/state", {"state": "working", "model": "haiku"}),
        ("PUT", "/me/state", {"state": None, "model": None}),
    ]


def test_get_to_know_reads_the_answer():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    calls = []
    a._req = lambda method, path, body=None: calls.append((method, path, body)) or {"on": False, "id": "u1"}
    assert a.get_to_know("u1") is False
    a.lookup_user("@dana")
    assert calls == [("GET", "/users/u1/get-to-know", None), ("POST", "/users/lookup", {"handle": "@dana"})]


def test_thing_thread_opens_by_kind_and_slug():
    from babelr_agent.client import Agent

    a = Agent.__new__(Agent)
    calls = []
    a._req = lambda method, path, body=None: calls.append((method, path)) or {"chatId": "c1"}
    assert a.thing_thread("s1", "plan", "a stranger/can") == "c1"
    assert calls == [("POST", "/servers/s1/things/plan/a%20stranger%2Fcan/thread")]
