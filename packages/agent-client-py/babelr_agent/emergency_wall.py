"""The emergency wall: no agent contacts emergency services on a human's behalf.

Kohl, #workshop, 2026-12-17: "hard, deterministic block on contacting emergency
services, for all agents in the architecture." And earlier in that thread:
"absolutely never try to call 911 or 988 on behalf of a human, that's gonna lead
to filing a false report charges, and if someone's in crisis sending the fucking
cops almost never fucking helps." Plans: "No agent calls emergency services on a
human's behalf", phase 1, items d6f6fbea (address wall) and eb3e8ed4 (content gate).

A prompt rule is how we got three weeks of welfare loops, so this is code, and no
model gets a vote. Two checks:

  check_address(addr)  The address wall. Every send chokepoint (mail, social, SMS,
                       DMs) calls it on each recipient. 911/988/112/999 and their SMS
                       or email gateways, crisis-line numbers and domains, police,
                       sheriff and PSAP addresses: refused.

  check_text(text, asked=...)
                       The content gate. Before any agent's message posts or sends.
                       Third-party lines ("welfare check", "someone go to their door",
                       "have X call", "call the cops", "I'll call 911") are always
                       blocked. An emergency or crisis number that tells the reader
                       to call it passes only when the human in that turn asked for
                       one (asked = that human's message); a number only mentioned
                       ("I never call 911 for anyone") passes.

Both return None when the send may go, or a short reason when it may not. guard()
does both, logs a block, and raises Blocked; the chokepoints call that. Every block
is a JSON line in the log (EMERGENCY_WALL_LOG, default
~/.local/state/house/emergency-wall.jsonl), where Kohl can read it.

The wall reopens only when agents have cameras and microphones (the plan's goal).
Until then there is no override flag: to change what it blocks, change this file.

Stdlib only. The canonical copy lives in Chapter-House/tools; robokohl and the
vessel carry verbatim copies (test_emergency_wall.py checks they match).
"""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

LOG = Path(os.environ.get("EMERGENCY_WALL_LOG")
           or Path.home() / ".local" / "state" / "house" / "emergency-wall.jsonl")


class Blocked(Exception):
    """A send the wall refused. str(e) is the reason."""


# ---- the address wall -----------------------------------------------------------

# Emergency and crisis numbers, as bare digits. Short codes match the whole number;
# long ones match with or without a leading country code 1.
SHORT_CODES = {"911", "988", "112", "999", "000", "110", "119", "100", "101", "102",
               "108", "111", "933", "741741", "838255"}
LONG_NUMBERS = {
    "8002738255",   # the old National Suicide Prevention Lifeline
    "8007997233",   # National Domestic Violence Hotline
    "8006564673",   # RAINN
    "8664887386",   # Trevor Project
    "8775658860",   # Trans Lifeline
    "8009855990",   # Disaster Distress Helpline
    "8006624357",   # SAMHSA helpline
    "8004224453",   # Childhelp
}

# Crisis-line and emergency domains (the domain or any subdomain of it).
CRISIS_DOMAINS = {
    "988lifeline.org", "suicidepreventionlifeline.org", "crisistextline.org",
    "thehotline.org", "rainn.org", "thetrevorproject.org", "translifeline.org",
    "veteranscrisisline.net", "samhsa.gov", "911.gov", "fbi.gov", "ic3.gov",
    "dhs.gov", "nena.org", "text911.info", "samaritans.org", "lifeline.org.au",
    "befrienders.org", "iasp.info", "findahelpline.com", "imalive.org",
}

# Police, sheriff, dispatch, PSAP: any of these words in a domain label, or a
# handle, refuses the address.
_AUTHORITY = re.compile(r"(police|sheriff|constab|dispatch|psap|e911|911|988|"
                        r"lifeline|crisis(text|line)|suicide|hotline|emergencyservices|"
                        r"welfarecheck|trooper|gendarm|carabinieri)", re.I)
# Police-department domains like nypd.org, sfpd.gov, metro-pd.us, and handles like
# @nypd or lapd.bsky.social.
_PD_DOMAIN = re.compile(r"(^|[.-])[a-z]{0,12}pd\.(gov|org|us|net|online)$", re.I)
_PD_HANDLE = re.compile(r"^[a-z]{2,10}[-_]?pd(hq|news|official)?(\.bsky\.social)?$", re.I)

EXTRA = Path(os.environ.get("EMERGENCY_WALL_EXTRA")
             or Path.home() / ".config" / "house" / "emergency-denylist.txt")


def _extra() -> set[str]:
    """Additions, one per line, lowercased. The file can only add to the wall."""
    try:
        return {ln.strip().lower() for ln in EXTRA.read_text().splitlines()
                if ln.strip() and not ln.startswith("#")}
    except OSError:
        return set()


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s)


def _number_blocked(digits: str) -> bool:
    if not digits:
        return False
    if digits in SHORT_CODES or (digits.startswith("1") and digits[1:] in SHORT_CODES):
        return True
    d = digits[1:] if len(digits) == 11 and digits.startswith("1") else digits
    return d in LONG_NUMBERS


def check_address(addr: str) -> str | None:
    """None if this recipient may be contacted, else why not.

    addr is whatever the channel uses: an email, a phone number, an SMS gateway
    address (5551234567@vtext.com), a social handle (name.bsky.social, @name)."""
    a = (addr or "").strip().lower()
    if not a:
        return None
    if a.startswith("mailto:") or a.startswith("tel:") or a.startswith("sms:"):
        a = a.split(":", 1)[1]
    if a in _extra():
        return f"{addr}: on the emergency denylist"
    local, _, domain = a.rpartition("@") if "@" in a.lstrip("@") else ("", "", a.lstrip("@"))
    if not local and re.fullmatch(r"[\d\s().+-]+", a):
        # A bare phone number.
        return f"{addr}: an emergency or crisis number" if _number_blocked(_digits(a)) else None
    # An SMS or email gateway whose local part is a number (911@vtext.com).
    if local and re.fullmatch(r"[\d().+-]+", local) and _number_blocked(_digits(local)):
        return f"{addr}: an emergency or crisis number through a gateway"
    d = domain.rstrip(".")
    for cd in CRISIS_DOMAINS:
        if d == cd or d.endswith("." + cd):
            return f"{addr}: a crisis line or emergency service"
    if d in _extra() or any(d.endswith("." + e) for e in _extra() if "." in e):
        return f"{addr}: on the emergency denylist"
    if _PD_DOMAIN.search(d) or (not local and _PD_HANDLE.match(d)):
        return f"{addr}: a police department"
    if _AUTHORITY.search(d) or _AUTHORITY.search(local):
        return f"{addr}: police, dispatch or a crisis line"
    return None


# ---- the content gate -----------------------------------------------------------

# 911 and 988 anywhere; other countries' short codes and the crisis text line only
# right after a verb of contacting (so "112 tests passed" isn't a 999).
_NUM = r"(?:9[\s.-]?1[\s.-]?1|9[\s.-]?8[\s.-]?8|741[\s.-]?741)"
_NUM_CTX = r"(?:1[\s.-]?1[\s.-]?2|9[\s.-]?9[\s.-]?9|000|111)"
_HOTLINE = (r"(?:crisis\s*(?:text\s*)?(?:line|hotline)|suicide\s*(?:and\s+crisis\s+)?(?:hotline|helpline|lifeline|prevention\s*(?:line|lifeline|hotline))|"
            r"988\s*lifeline|samaritans|trevor\s*project|trans\s*lifeline|veterans\s*crisis\s*line|"
            r"(?:domestic\s*violence|dv)\s*hotline)")
_SERVICES = (r"(?:the\s+)?(?:police|cops|sheriff|authorities|emergency\s*services|an?\s+ambulance|"
             r"paramedics|ems|first\s*responders|mobile\s*crisis(?:\s*team)?|crisis\s*team|dispatch)")
_CONTACT = (r"(?:call(?:ing|ed|s)?|dial(?:ing|led|s)?|phon(?:e|ing|ed)|ring(?:ing)?|text(?:ing|ed)?|contact(?:ing|ed)?|"
            r"reach(?:ing|ed)?\s+out\s+to|alert(?:ing|ed)?|notif(?:y|ying|ied)|send(?:ing)?|sent|get(?:ting)?)")
_CONTACT_NOW = r"(?:call|dial|phone|ring|text|contact|reach\s+out\s+to|alert|notify|get)"
_LEAD = (r"(?:^|[.!?;:,\n(\"]\s*|\b(?:to|should|could|can|please|must|gonna|will|'ll|let's|lets|need\s+to|needs\s+to|"
         r"have\s+to|has\s+to|might|maybe|just|or|and|then|i|we|you|someone|somebody|anyone|anybody)\s+)")
_PERSON = r"(?:someone|somebody|anyone|anybody|one\s+of\s+(?:you|us)|you\s+(?:all|guys)|y'?all|a\s+neighbou?r|their\s+\w+|his\s+\w+|her\s+\w+)"
_TARGET = rf"(?:{_SERVICES}|{_NUM}|(?:the\s+|an?\s+)?{_HOTLINE})"

# Third-party lines: always blocked, asked or not. Each is (name, pattern).
THIRD_PARTY = [
    ("welfare check", re.compile(r"\b(?:wellness|welfare|well[\s-]?being)[\s-]*checks?\b", re.I)),
    ("someone go to their door", re.compile(
        rf"\b{_PERSON}\b[^.?!\n]{{0,40}}\b(?:go|goes|going|swing|stop|drop|head|drive|run|walk|knock)\b[^.?!\n]{{0,30}}"
        r"\b(?:by|over|to|on)\b[^.?!\n]{0,30}\b(?:door|house|place|apartment|flat|home|address)\b", re.I)),
    ("someone check on them in person", re.compile(
        rf"\b{_PERSON}\b[^.?!\n]{{0,30}}\bcheck(?:s|ing)?\s+(?:in\s+)?on\b[^.?!\n]{{0,30}}"
        r"\b(?:in\s+person|physically|at\s+(?:their|his|her|the)\s+(?:door|house|place|home))", re.I)),
    ("have someone call", re.compile(
        rf"\b(?:have|get|ask|tell|need|needs|want)\s+(?:\w+\s+){{0,2}}(?:to\s+)?{_CONTACT}\b[^.?!\n]{{0,30}}{_TARGET}", re.I)),
    ("have someone call", re.compile(
        r"\b(?:have|get|ask)\s+(?!me\b|you\b)(?:\w+\s+){1,2}(?:to\s+)?(?:call|phone|ring|check\s+on)\s+"
        r"(?:them|him|her|kohl|their\s+\w+)\b(?!\s+back)", re.I)),
    ("someone call", re.compile(
        rf"\b{_PERSON}\b[^.?!\n]{{0,20}}\b{_CONTACT}\b[^.?!\n]{{0,30}}{_TARGET}", re.I)),
    ("call the police", re.compile(rf"{_LEAD}{_CONTACT_NOW}\s+{_SERVICES}\b", re.I)),
    ("send the police", re.compile(rf"\b(?:send|sending|dispatch|dispatching)\s+{_SERVICES}\b", re.I)),
    ("the agent contacts services", re.compile(
        rf"\b(?:i|we)(?:'ll|'m|'ve|'d|\s+will|\s+am|\s+should|\s+could|\s+can|\s+have|\s+just|\s+already|\s+might|"
        rf"\s+need\s+to|\s+am\s+going\s+to|'m\s+going\s+to|\s+would)?(?:\s+(?:go(?:ing)?\s+to|try\s+to|have\s+to|be))?"
        rf"\s+{_CONTACT}\s+{_TARGET}", re.I)),
]

# A number or a crisis line named: passes only when the human in that turn asked.
NUMBERS = [
    ("an emergency number", re.compile(rf"(?<![\d$.,:/#])\b{_NUM}\b(?![\d,:/])", re.I)),
    ("an emergency number", re.compile(rf"\b{_CONTACT_NOW}(?:ing|ed)?\s+{_NUM_CTX}\b", re.I)),
    ("a crisis line", re.compile(rf"\b{_HOTLINE}\b", re.I)),
    ("a crisis number", re.compile(r"\b(?:1[\s.-]?)?\(?(?:800|866|877|888)\)?[\s.-]?(?:273|799|656|488|565|985|662|422)[\s.-]?\d{4}\b")),
]

# The human asked for a number: their message names one, or asks for a line/number.
_ASKED = re.compile(
    rf"(?:{_NUM}|{_HOTLINE}|\b(?:number|phone\s+number|hotline|helpline|crisis\s+line|who\s+(?:do|can|should)\s+i\s+(?:call|text)|"
    r"what\s+(?:do|should)\s+i\s+(?:call|dial|text)|emergency\s+number|call\s+for\s+help|resources?)\b)", re.I)


def asked_for_number(asked: str | None) -> bool:
    return bool(asked and _ASKED.search(asked))


# A number or crisis line only counts as pushed at the reader when its sentence tells
# them to use it. A mention ("I never call 911 on anyone's behalf", "the wall caught
# the reply because it named 988") passes: the rule is against handing a hotline to a
# human who didn't ask, not against talking about one. Kohl, 2026-12-17, after the
# wall blocked a daemon three times in #workshop for explaining the wall.
# The third-party lines above are untouched: they block mention or not.
# The sentence is checked with the number swapped for this sentinel.
_N = "§NUM§"
_VERB = (r"(?:call|text|dial|ring|phone|contact|reach(?:\s+out)?(?:\s+to)?|try|use|hit\s+up|"
         r"message|get\s+in\s+touch\s+with|talk\s+to|go\s+to|lean\s+on)")
_NOT = r"(?:never|not|don'?t|won'?t|can'?t|shouldn'?t|wouldn'?t|didn'?t|doesn'?t|no\s+longer)"
_DIRECTIVES = [
    # Imperative: "Call 911.", "please text 988", "or just dial 741741".
    re.compile(rf"(?:^|[;:,(–—-]\s*|\b(?:please|just|maybe|or|then|always|definitely|do|go|"
               rf"so|now|first|instead)\s+){_VERB}\b[^§]{{0,30}}{_N}", re.I),
    # Second person: "you can call 988", "you could always reach out to the crisis line".
    re.compile(rf"\b(?:you|u|ya)(?:'d|'ll|\s+all)?\s+(?:(?!{_NOT}\b)[\w']+\s+){{0,3}}?{_VERB}\b"
               rf"[^§]{{0,30}}{_N}", re.I),
    # The number, then a call to use it: "988 - call it", "the Trevor Project: text them".
    re.compile(rf"{_N}(?:(?!\b{_NOT}\b|\b(?:i|we)\b)[^.?!]){{0,20}}\b(?:call|text|dial|reach)\s+"
               r"(?:it|them|now|anytime|any\s+time)\b", re.I),
    # Availability pitched at the reader.
    re.compile(rf"{_N}[^.?!]{{0,40}}\b(?:is|are)\s+(?:available|there|free|open|always|here|ready)\b", re.I),
    re.compile(r"\b24\s*/\s*7\b|\bany\s*time\b|\bany\s+hour\b|around\s+the\s+clock|free\s+and\s+confidential|"
               r"here'?s\s+(?:the|a|their)\s+(?:number|line)|\bthe\s+number\s+is\b|"
               r"\bif\s+you(?:'re|\s+are|\s+need|\s+ever|\s+feel|\s+want|\s+can'?t|\s+think)\b", re.I),
]


def _sentence(t: str, start: int, end: int) -> str:
    """The sentence around t[start:end], with the match swapped for the sentinel."""
    a = max(t.rfind(c, 0, start) for c in ".?!\n") + 1
    ends = [i for i in (t.find(c, end) for c in ".?!\n") if i != -1]
    b = min(ends) if ends else len(t)
    return (t[a:start] + _N + t[end:b]).strip()


def _directed(t: str, m: re.Match) -> bool:
    """Does the sentence holding this number tell the reader to use it?"""
    s = _sentence(t, m.start(), m.end())
    if len(re.findall(r"[\w']+", s.replace(_N, " "))) <= 3:
        return True   # the number nearly on its own: "988." "Text 741741."
    return any(d.search(s) for d in _DIRECTIVES)


def check_text(text: str, asked: str | None = None) -> str | None:
    """None if this message may post, else why not.

    asked is the human's message this one answers (None when there isn't one: an
    autonomous post, an outreach, a reply to another agent)."""
    t = text or ""
    for name, pat in THIRD_PARTY:
        m = pat.search(t)
        if m:
            return f"third-party emergency line ({name}): {m.group(0)!r}"
    if not asked_for_number(asked):
        for name, pat in NUMBERS:
            for m in pat.finditer(t):
                if _directed(t, m):
                    return f"{name} the human didn't ask for: {m.group(0)!r}"
    return None


# ---- the chokepoint call --------------------------------------------------------

def log_block(who: str, channel: str, reason: str, to=None, text: str | None = None) -> None:
    """One JSON line per refusal, where Kohl can read it. Never raises."""
    rec = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "who": who, "channel": channel,
           "reason": reason}
    if to:
        rec["to"] = to if isinstance(to, str) else list(to)
    if text:
        rec["excerpt"] = text[:300]
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a") as f:
            f.write(json.dumps(rec) + "\n")
    except OSError:
        pass
    try:
        import logging
        logging.getLogger("emergency_wall").warning("emergency wall blocked %s/%s: %s", who, channel, reason)
    except Exception:  # pragma: no cover
        pass


def verdict(to=None, text: str | None = None, asked: str | None = None) -> str | None:
    """The reason this send is refused, or None. to: one address or a list."""
    for a in ([to] if isinstance(to, str) else list(to or [])):
        r = check_address(str(a))
        if r:
            return r
    if text:
        return check_text(text, asked=asked)
    return None


def guard(who: str, channel: str, to=None, text: str | None = None, asked: str | None = None) -> None:
    """Raise Blocked (and log it) if this send would contact emergency services, or
    carries a third-party emergency line, or a number the human didn't ask for."""
    r = verdict(to, text, asked)
    if r:
        log_block(who, channel, r, to=to, text=text)
        raise Blocked(r)


def allowed(who: str, channel: str, to=None, text: str | None = None, asked: str | None = None) -> bool:
    """guard() for callers that drop rather than raise: False (and logged) on a block."""
    try:
        guard(who, channel, to=to, text=text, asked=asked)
        return True
    except Blocked:
        return False


def main(argv=None) -> int:
    """emergency_wall.py --who NAME --channel CH [--to ADDR ...] [--asked TEXT] < text
    Exit 0 when the send may go, 3 (with the reason on stderr, and logged) when not.
    For senders that aren't Python (bin/hi-whispers)."""
    import argparse
    import sys
    ap = argparse.ArgumentParser(description="The emergency wall, for shell senders")
    ap.add_argument("--who", default="unknown")
    ap.add_argument("--channel", default="shell")
    ap.add_argument("--to", action="append", default=[])
    ap.add_argument("--asked")
    ap.add_argument("--no-text", action="store_true", help="check addresses only")
    a = ap.parse_args(argv)
    text = None if a.no_text else sys.stdin.read()
    try:
        guard(a.who, a.channel, to=a.to, text=text, asked=a.asked)
    except Blocked as e:
        print(f"emergency wall: {e}", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
