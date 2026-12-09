"""Your notes, saved in notes.json next to overrides.json.

A note is like a photo you write: a title, your text, a date, and the dots it's linked to (made from a selection,
say a place you lived and a person, and you can add or remove dots later). The photo panel shows notes among the
photos, by date. A rebuild renumbers places and stays and can rename trips, so each linked dot also keeps what the
page needs to find it again ("ref": a place's name and position, a stay's or a trip's dates, a person's name).
The page does the finding; this file only stores the notes. Builds never read or change it, and the chat doesn't
see it.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time

KINDS = ("home", "cities", "trips", "people", "activities", "countries", "years")
MAX_TEXT = 20_000
MAX_DOTS = 60


class Bad(ValueError):
    """A request the page shouldn't have sent."""


def _short(v, what: str, limit: int = 300) -> str:
    s = str(v if v is not None else "")
    if len(s) > limit or any(ord(c) < 32 for c in s):
        raise Bad(f"bad {what}")
    return s


def _date(v) -> str:
    s = str(v or "")
    if s and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        raise Bad("bad date")
    return s


def _dot(d) -> dict:
    if not isinstance(d, dict) or d.get("kind") not in KINDS:
        raise Bad("bad dot")
    ref = d.get("ref") if isinstance(d.get("ref"), dict) else {}
    if len(json.dumps(ref)) > 2000:
        raise Bad("bad dot")
    return {"tag": _short(d.get("tag"), "dot"), "kind": d["kind"], "label": _short(d.get("label"), "dot"), "ref": ref}


def _upgrade(n: dict) -> dict:
    """A note from the first version was on one dot: it becomes a note linked to that dot."""
    if "dots" in n or not n.get("tag"):
        return n
    dot = {"tag": n.get("tag"), "kind": n.get("kind"), "label": n.get("label") or "", "ref": n.get("ref") or {}}
    return {"id": n["id"], "title": "", "text": n.get("text") or "", "date": "", "dots": [dot],
            "created": n.get("created") or "", "updated": n.get("updated") or ""}


class Notes:
    def __init__(self, root: str):
        self.path = os.path.join(root, "notes.json")
        self.lock = threading.Lock()

    def _read(self) -> list:
        try:
            with open(self.path, encoding="utf-8") as fh:
                data = json.load(fh)
        except FileNotFoundError:
            return []
        notes = data.get("notes") if isinstance(data, dict) else None
        return [_upgrade(n) for n in notes if isinstance(n, dict) and n.get("id")] if isinstance(notes, list) else []

    def _write(self, notes: list) -> None:
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(self.path), prefix=".notes-", suffix=".json")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"version": 2, "notes": notes}, fh, ensure_ascii=False, indent=1)
            fh.write("\n")
        os.replace(tmp, self.path)  # never half a file, even if the computer stops mid-write

    def get(self) -> dict:
        with self.lock:
            return {"notes": self._read()}

    def apply(self, body: dict) -> dict:
        """{"op": "put", "note": {"id", "title", "text", "date", "dots": [...]}} saves one note; {"op": "delete", "id": ...}."""
        op = body.get("op")
        with self.lock:
            notes = self._read()
            if op == "delete":
                nid = _short(body.get("id"), "id", 40)
                rest = [n for n in notes if n.get("id") != nid]
                if len(rest) != len(notes):
                    self._write(rest)
                return {"notes": rest}
            if op != "put":
                raise Bad("unknown op")
            note = body.get("note")
            if not isinstance(note, dict):
                raise Bad("no note")
            nid = str(note.get("id") or "")
            if not re.fullmatch(r"[a-z0-9]{6,32}", nid):
                raise Bad("bad id")
            text = str(note.get("text") or "").replace("\r\n", "\n")
            if len(text) > MAX_TEXT:
                raise Bad(f"a note can be at most {MAX_TEXT:,} characters")
            dots = note.get("dots") if isinstance(note.get("dots"), list) else []
            if len(dots) > MAX_DOTS:
                raise Bad(f"a note can be linked to at most {MAX_DOTS} dots")
            old = next((n for n in notes if n.get("id") == nid), None)
            now = time.strftime("%Y-%m-%dT%H:%M:%S")
            saved = {"id": nid, "title": _short(note.get("title"), "title", 200), "text": text, "date": _date(note.get("date")),
                     "dots": [_dot(d) for d in dots],
                     "created": (old or {}).get("created") or now, "updated": now}
            notes = [saved if n is old else n for n in notes] if old else notes + [saved]
            self._write(notes)
            return {"note": saved, "notes": notes}
