"""Your story, in your words: saved in story.json next to notes.json.

Chapters are the places you lived; here you give them a name ("The Innsbruck year") and a few sentences. A rebuild
can move a chapter's dates a little, so each one keeps its place and dates, and the page finds it again (the same
place, the most days in common). The interview (memoir mode) keeps which questions you answered or skipped; the
answers themselves are notes (notes.json). Builds never read this file. Claude sees it only when you turn on
questions from Claude in memoir mode.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time

MAX_TEXT = 20_000
MAX_CHAPTERS = 400
MAX_KEYS = 5_000


class Bad(ValueError):
    """A request the page shouldn't have sent."""


def _short(v, what: str, limit: int = 300) -> str:
    s = str(v if v is not None else "")
    if len(s) > limit or any(ord(c) < 32 for c in s):
        raise Bad(f"bad {what}")
    return s


def _date(v, what: str = "date") -> str:
    s = str(v or "")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise Bad(f"bad {what}")
    return s


def _key(v) -> str:
    s = str(v or "")
    if not re.fullmatch(r"[\w:.@|#+-]{1,160}", s):
        raise Bad("bad question")
    return s


def _overlap(a: dict, b: dict) -> bool:
    """The same chapter: the same place (a rebuild can renumber places, so its name counts too), dates in common."""
    same = a.get("placeId") == b.get("placeId") or (a.get("place") and a.get("place") == b.get("place"))
    return bool(same) and a.get("start", "") <= b.get("end", "") and b.get("start", "") <= a.get("end", "")


EMPTY = {"version": 1, "title": "", "chapters": [], "memoir": {"done": [], "skipped": [], "answers": {}, "claude": False, "lang": ""}}


class Story:
    def __init__(self, root: str):
        self.path = os.path.join(root, "story.json")
        self.lock = threading.Lock()

    def _read(self) -> dict:
        try:
            with open(self.path, encoding="utf-8") as fh:
                data = json.load(fh)
        except FileNotFoundError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        out = json.loads(json.dumps(EMPTY))
        out["title"] = str(data.get("title") or "")
        out["chapters"] = [c for c in data.get("chapters") or [] if isinstance(c, dict)]
        m = data.get("memoir") if isinstance(data.get("memoir"), dict) else {}
        out["memoir"].update({k: m[k] for k in ("done", "skipped", "answers", "claude", "lang") if k in m})
        return out

    def _write(self, data: dict) -> None:
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(self.path), prefix=".story-", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        os.replace(tmp, self.path)  # never half a file

    def get(self) -> dict:
        with self.lock:
            return self._read()

    def apply(self, body: dict) -> dict:
        """One change from the page:
        {"op": "chapter", "chapter": {"placeId", "start", "end", "place", "title", "text"}}: name or describe a chapter;
        {"op": "title", "title": ...}: the story's title;
        {"op": "answered", "key", "note"}, {"op": "skipped", "key"}, {"op": "unskip", "key"}: interview progress;
        {"op": "memoir", "claude": bool, "lang": "de-DE"}: interview settings."""
        op = body.get("op")
        with self.lock:
            data = self._read()
            m = data["memoir"]
            if op == "chapter":
                c = body.get("chapter")
                if not isinstance(c, dict) or not isinstance(c.get("placeId"), int):
                    raise Bad("bad chapter")
                text = str(c.get("text") or "").replace("\r\n", "\n")
                if len(text) > MAX_TEXT:
                    raise Bad(f"a chapter's text can be at most {MAX_TEXT:,} characters")
                new = {"placeId": c["placeId"], "start": _date(c.get("start")), "end": _date(c.get("end")),
                       "place": _short(c.get("place"), "place", 200), "title": _short(c.get("title"), "title", 200),
                       "text": text, "updated": time.strftime("%Y-%m-%dT%H:%M:%S")}
                if new["start"] > new["end"]:
                    raise Bad("bad dates")
                rest = [x for x in data["chapters"] if not _overlap(x, new)]
                if len(rest) >= MAX_CHAPTERS:
                    raise Bad("too many chapters")
                data["chapters"] = sorted(rest + [new], key=lambda x: x.get("start", ""))
            elif op == "title":
                data["title"] = _short(body.get("title"), "title", 200)
            elif op in ("answered", "skipped", "unskip"):
                key = _key(body.get("key"))
                done, skipped = list(m.get("done") or []), list(m.get("skipped") or [])
                answers = dict(m.get("answers") or {})
                if op == "answered":
                    note = str(body.get("note") or "")
                    if note and not re.fullmatch(r"[a-z0-9]{6,32}", note):
                        raise Bad("bad note")
                    if key not in done:
                        done.append(key)
                    skipped = [k for k in skipped if k != key]
                    if note:
                        answers[key] = note
                elif op == "skipped":
                    if key not in skipped:
                        skipped.append(key)
                else:
                    skipped = [k for k in skipped if k != key]
                if len(done) + len(skipped) > MAX_KEYS:
                    raise Bad("too many answers")
                m.update(done=done, skipped=skipped, answers=answers)
            elif op == "memoir":
                if "claude" in body:
                    m["claude"] = body["claude"] is True
                if "lang" in body:
                    lang = str(body.get("lang") or "")
                    if lang and not re.fullmatch(r"[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*", lang):
                        raise Bad("bad language")
                    m["lang"] = lang
            else:
                raise Bad("unknown op")
            self._write(data)
            return data
