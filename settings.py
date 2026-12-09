"""The Settings panel behind serve.py: corrections and options, saved in overrides.json (the same file the
chat writes), and the rebuild that applies them (about as long as a build takes, seconds on most libraries).

Each change is one small operation ({"op": "person.hide", "name": ..., "hidden": true}); the page sends them to
/api/settings and asks for a rebuild with /api/rebuild when it's ready to reload. Display options (start view,
theme, rows on the timeline) stay in the browser; these are the ones that change what the data says.
"""

from __future__ import annotations

import re
import threading
import time

from chat import BUILD_LOCK, DEFAULTS, TUNING, Atlas, NoBuild, ToolError, _day, run_build

STRICTNESS = ("strict", "normal", "loose")
LISTED = ("rename_places", "merge_places", "homes", "not_home", "rename_people", "hide_people", "settings")


class Bad(ValueError):
    """A request the panel shouldn't have sent (unknown op, bad name, out of range)."""


def _name(v, what="name") -> str:
    s = re.sub(r"\s+", " ", str(v if v is not None else "")).strip()
    if not s or len(s) > 80 or any(ord(c) < 32 for c in s):
        raise Bad(f"bad {what}")
    return s


def _flag(v) -> bool:
    if not isinstance(v, bool):
        raise Bad("expected true or false")
    return v


class Settings:
    def __init__(self, root: str, index, faces=lambda: None):
        self.atlas = Atlas(root)
        self.index = index      # serve.Index: photo positions -> files, for hiding a photo
        self.faces = faces      # () -> faces.Faces or None
        self.lock = threading.Lock()
        self.status = {"state": "idle", "step": "", "error": "", "finished": None}
        self.again = False

    # ------------------------------------------------------------ reading
    def get(self) -> dict:
        o = self.atlas.overrides()
        f = self.faces()
        return {
            "overrides": o,
            "tuning": {k: {"default": DEFAULTS[k], "min": lo, "max": hi, "about": about}
                       for k, (_, lo, hi, about) in TUNING.items()},
            "strictness": f.strictness if f else (o.get("faces") or {}).get("strictness", "normal"),
            "faces": f is not None,
            "canRebuild": bool(self.atlas.build_args()),
            "rebuild": self.rebuild_status(),
        }

    def strictness(self) -> str:
        level = (self.atlas.overrides().get("faces") or {}).get("strictness")
        return level if level in STRICTNESS else "normal"

    # ------------------------------------------------------------ changing
    def apply(self, body: dict) -> dict:
        """One change from the panel. Returns the saved overrides; raises Bad for a bad request."""
        op = body.get("op")
        fn = getattr(self, "op_" + str(op).replace(".", "_"), None)
        if not isinstance(op, str) or fn is None:
            raise Bad(f"unknown op {op!r}")
        o = self.atlas.overrides()
        try:
            fn(o, body)
        except ToolError as exc:  # an unknown place or a bad date, from the chat's helpers
            raise Bad(re.sub(r"\s*Use \w+ to .*$", "", str(exc))) from None  # their hints name the chat's tools
        self.atlas.save(o)
        return {"overrides": o}

    # people
    def op_person_hide(self, o, b):
        name, hidden = _name(b.get("name")), _flag(b.get("hidden"))
        lst = [n for n in o.get("hide_people") or [] if n != name]
        o["hide_people"] = lst + [name] if hidden else lst

    def op_person_rename(self, o, b):
        name = _name(b.get("name"))
        to = re.sub(r"\s+", " ", str(b.get("to") or "")).strip()
        box = o.setdefault("rename_people", {})
        if not to or to == name:
            box.pop(name, None)
        else:
            box[name] = _name(to, "new name")
            if o.get("me") == name:
                o["me"] = box[name]

    def op_person_me(self, o, b):
        if b.get("name") in (None, ""):
            o.pop("me", None)
        else:
            o["me"] = _name(b.get("name"))

    def op_faces_strictness(self, o, b):
        level = b.get("level")
        if level not in STRICTNESS:
            raise Bad("level is strict, normal or loose")
        o["faces"] = {**(o.get("faces") or {}), "strictness": level}
        f = self.faces()
        if f:
            f.set_strictness(level)  # tags follow right away; the rebuild puts them into the counts

    # photos
    def op_photos_set(self, o, b):
        opt = dict(o.get("photos") or {})
        for k in ("screenshots", "documents"):
            if k in b:
                opt[k] = _flag(b[k])
        if "before" in b:
            v = b["before"]
            if v in (None, ""):
                opt.pop("before", None)
            elif isinstance(v, str) and re.fullmatch(r"(19|20)\d\d-\d\d-\d\d", v):
                opt["before"] = _day(v)
            else:
                raise Bad("before is a date (YYYY-MM-DD) or empty")
        o["photos"] = {k: v for k, v in opt.items() if v}

    def op_photo_hide(self, o, b):
        pos, hidden = b.get("pos"), _flag(b.get("hidden"))
        entry = self.index.get(pos) if isinstance(pos, int) and not isinstance(pos, bool) else None
        if entry is None or entry[0] == "demo":
            raise Bad("no such photo")
        from faces import keys_for
        key = keys_for([entry])[0]
        if not key:
            raise Bad("that photo's file can't be read")
        lst = [k for k in o.get("hide_photos") or [] if k != key]
        o["hide_photos"] = lst + [key] if hidden else lst

    def op_photos_unhide_all(self, o, b):
        o.pop("hide_photos", None)

    # places
    def op_place_rename(self, o, b):
        p = self.atlas.place(_name(b.get("place"), "place"))
        o.setdefault("rename_places", {})[p["name"]] = _name(b.get("to"), "new name")

    def op_place_merge(self, o, b):
        keep = self.atlas.place(_name(b.get("into"), "place"))
        src = self.atlas.place(_name(b.get("place"), "place"))
        if src["id"] == keep["id"]:
            raise Bad("that's the same place")
        o.setdefault("merge_places", []).append({"into": self.atlas.ref(keep), "from": [self.atlas.ref(src)]})

    def op_place_not_home(self, o, b):
        p = self.atlas.place(_name(b.get("place"), "place"))
        on = _flag(b.get("on"))
        lst = [e for e in o.get("not_home") or [] if not (isinstance(e, dict) and e.get("place") == p["name"]
                                                            and not e.get("from") and not e.get("to"))]
        o["not_home"] = lst + [{**self.atlas.ref(p), "note": "Settings"}] if on else lst

    def op_home_add(self, o, b):
        p = self.atlas.place(_name(b.get("place"), "place"))
        start, end = _day(b.get("from")), _day(b.get("to"), end=True)
        if not start or not end or start > end:
            raise Bad("a stay needs a start and an end, in that order")
        o.setdefault("homes", []).append({**self.atlas.ref(p), "from": start, "to": end})

    # detection
    def op_tuning_set(self, o, b):
        key, value = b.get("key"), b.get("value")
        if key not in TUNING:
            raise Bad("unknown setting")
        box = o.setdefault("settings", {})
        if value is None:
            box.pop(key, None)
            return
        kind, lo, hi, _ = TUNING[key]
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not lo <= value <= hi:
            raise Bad(f"{key} is a number from {lo} to {hi}")
        box[key] = kind(value)

    # privacy
    def op_chat_set(self, o, b):
        """Settings > AI & privacy: on or off, names or "Person 1", which model answers (see llm.py)."""
        import llm
        c = dict(o.get("chat") or {})
        for k in ("enabled", "names"):
            if k in b:
                c[k] = _flag(b[k])
        if "engine" in b:
            if b["engine"] not in llm.ENGINES:
                raise Bad("engine is " + ", ".join(llm.ENGINES))
            c["engine"] = b["engine"]
        if "model" in b:  # {"model": "...", "for": engine}: empty goes back to the default
            engine = b.get("for") or c.get("engine") or "local"
            if engine not in llm.ENGINES:
                raise Bad("unknown engine")
            name = str(b["model"] or "").strip()
            if name and not llm.valid_model(name):
                raise Bad("that doesn't look like a model name")
            models = {k: v for k, v in (c.get("models") or {}).items() if k in llm.ENGINES}
            if name and name != llm.DEFAULT_MODELS.get(engine):
                models[engine] = name
            else:
                models.pop(engine, None)
            c["models"] = models
        if "url" in b:
            url = str(b["url"] or "").strip().rstrip("/")
            if url and not llm.valid_url(url):
                raise Bad("the address starts with http:// or https://, e.g. http://localhost:1234/v1")
            c["url"] = url
        # on, names and the local model are the defaults: only what differs is written down
        o["chat"] = {k: v for k, v in c.items() if v is False or (k == "engine" and v != "local")
                     or (k in ("models", "url") and v)}

    def op_chat_key(self, o, b):
        """An API key from Settings: saved in your user folder (not in overrides.json, never sent back to the page)."""
        import llm
        engine = b.get("for")
        if engine not in ("claude", "openai", "custom"):
            raise Bad("keys are for claude, openai or custom")
        key = str(b.get("key") or "").strip()
        if len(key) > 400 or any(ord(ch) < 33 for ch in key):
            raise Bad("that doesn't look like an API key")
        llm.set_key(engine, key or None)

    # any saved correction, also the chat's
    def op_correction_remove(self, o, b):
        sect, key = b.get("section"), b.get("key")
        box = o.get(sect) if sect in LISTED else None
        if isinstance(box, dict) and isinstance(key, str) and key in box:
            del box[key]
        elif isinstance(box, list) and isinstance(key, int) and not isinstance(key, bool) and 0 <= key < len(box):
            box.pop(key)
        elif isinstance(box, list) and isinstance(key, str) and key in box:
            box.remove(key)
        else:
            raise Bad("no such correction (changed meanwhile? reload)")

    # ------------------------------------------------------------ rebuilding
    def rebuild_status(self) -> dict:
        with self.lock:
            return dict(self.status)

    def rebuild(self) -> dict:
        """Start a rebuild in the background (or one more after the running one: changes came in meanwhile)."""
        if not self.atlas.build_args():
            raise Bad("Pick your photos first (Settings › Photos › Change photos).")
        with self.lock:
            if self.status["state"] == "running":
                self.again = True
                return dict(self.status)
            self.status = {"state": "running", "step": "Starting", "error": "", "finished": None}
        threading.Thread(target=self._run, name="rebuild", daemon=True).start()
        return self.rebuild_status()

    def _run(self) -> None:
        def emit(event):
            if event.get("type") == "progress":
                with self.lock:
                    self.status["step"] = event["text"]
        while True:
            try:
                with BUILD_LOCK:
                    code, log = run_build(self.atlas, emit)
            except NoBuild:
                code, log = 1, ["data/last-build.json is missing"]
            except Exception as exc:  # noqa: BLE001 - the panel shows it
                code, log = 1, [str(exc)]
            with self.lock:
                if self.again:
                    self.again = False
                    self.status["step"] = "Starting again with your latest changes"
                    continue
                warnings = [ln.strip() for ln in log if ln.strip().startswith("!")]
                self.status = {"state": "done" if code == 0 else "failed", "step": "",
                               "error": "" if code == 0 else "\n".join(log[-12:]),
                               "warnings": warnings[-6:], "finished": time.time()}
                return
