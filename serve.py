#!/usr/bin/env python3
"""Open Life Atlas in your browser, with your photos.

    python3 serve.py              # then open http://localhost:8765
    python3 serve.py --open       # and open it in the browser (what the start scripts do)
    python3 serve.py --port 9000

Serves the page in web/ and, for the photo viewer, small previews of your
photos. Previews are made on demand from the original files (in a photo
folder or inside the Takeout zip) and cached in data/cache/thumbs. Only this
computer can connect (127.0.0.1), and nothing is uploaded anywhere.

If the Life Atlas folder has a .venv (made by the start scripts), serve.py
restarts itself with that Python. With OpenCV and the face models there, it
also looks for faces in your photos in the background (see pipeline/faces.py).
The setup screen picks the photos and runs the first build through /api/setup
(see setup_api.py). The Settings panel saves to overrides.json and rebuilds
through /api/settings and /api/rebuild (see settings.py). Notes on dots are saved
in notes.json through /api/notes (see notes.py). Your story (chapter names and texts,
the interview's progress) is in story.json through /api/story (see story.py). Dictation
(/api/transcribe) turns a recording into text on a Mac (see speech.py).
"""

from __future__ import annotations

import argparse
import hashlib
import html
import http.server
import json
import os
import re
import subprocess
import sys
import threading
import urllib.request
import webbrowser
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
INDEX = os.path.join(ROOT, "data", "photo-index.json")
CACHE = os.path.join(ROOT, "data", "cache", "thumbs")
SIZES = {"thumb": 360, "large": 1600}
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
LOCAL_HOSTS = ("localhost", "127.0.0.1", "[::1]")
VENV = os.path.join(ROOT, ".venv")
OVERRIDES = os.path.join(ROOT, "overrides.json")


class Index:
    """data/photo-index.json, reloaded when a new build rewrites it."""

    def __init__(self):
        self.mtime = None
        self.entries: list = []
        self.lock = threading.Lock()

    def get(self, i: int):
        with self.lock:
            try:
                mtime = os.path.getmtime(INDEX)
            except OSError:
                return None
            if mtime != self.mtime:
                with open(INDEX, encoding="utf-8") as fh:
                    self.entries = json.load(fh)
                self.mtime = mtime
            return self.entries[i] if 0 <= i < len(self.entries) else None

    def all(self) -> list:
        """Every entry (the same list object until a build rewrites the file)."""
        self.get(0)
        return self.entries

    def changed(self) -> float | None:
        try:
            return os.path.getmtime(INDEX)
        except OSError:
            return None


def preview_path(entry: list, size: str) -> str:
    key = hashlib.sha1(json.dumps(entry, ensure_ascii=False).encode()).hexdigest()[:24]
    return os.path.join(CACHE, size, key[:2], key + ".jpg")


def cached_large(entry: list) -> str | None:
    """The viewer's big preview of a photo, if it was made already (the face finder reuses it)."""
    path = preview_path(entry, "large")
    return path if os.path.exists(path) else None


def people_overrides() -> tuple[dict, set]:
    """rename_people and hide_people from overrides.json, so names from faces follow them too."""
    try:
        with open(OVERRIDES, encoding="utf-8") as fh:
            o = json.load(fh)
    except (OSError, ValueError):
        return {}, set()
    return dict(o.get("rename_people") or {}), set(o.get("hide_people") or [])


SCENES = {  # demo placeholders: a colour and a skyline per activity
    "Skiing & snow": (205, "M0,70 L30,38 L48,55 L70,25 L100,62 L100,100 L0,100z"),
    "Hiking & mountains": (130, "M0,72 L25,45 L40,58 L65,30 L100,66 L100,100 L0,100z"),
    "Beach & sea": (190, "M0,70 Q25,64 50,70 T100,70 L100,100 L0,100z"),
    "Water & boats": (200, "M0,72 Q25,66 50,72 T100,72 L100,100 L0,100z"),
    "Nature": (110, "M0,75 Q20,55 40,72 Q60,50 80,70 Q90,62 100,68 L100,100 L0,100z"),
    "City & sights": (35, "M0,100 L0,60 H12 V45 H22 V62 H34 V38 H44 V58 H58 V50 H70 V30 H78 V60 H90 V48 H100 V100z"),
    "Food & drinks": (20, "M20,70 H80 Q80,88 50,88 Q20,88 20,70z"),
    "Parties & celebrations": (300, "M50,30 L54,44 L68,44 L57,52 L61,66 L50,58 L39,66 L43,52 L32,44 L46,44z"),
    "Concerts & shows": (270, "M10,100 L30,55 L50,100 M40,100 L60,50 L80,100"),
    "Sports": (90, "M50,40 A18,18 0 1,0 50.1,40z"),
    "Study & work": (225, "M25,40 H75 V75 H25z"),
    "Travelling": (215, "M10,62 L90,50 L92,55 L60,62 L40,80 L35,80 L45,64 L18,68 L12,74 L8,74z"),
}


def placeholder(entry: list) -> bytes:
    _, place, date, acts, people = entry
    hue, shape = SCENES.get(acts[0] if acts else "", ((sum(map(ord, place)) * 37) % 360, "M0,78 Q50,62 100,78 L100,100 L0,100z"))
    lines = [f'<text x="6" y="12" class="t">{html.escape(place)}</text>', f'<text x="6" y="21" class="s">{html.escape(date)}</text>']
    if people:
        lines.append(f'<text x="6" y="29" class="s">{html.escape(", ".join(people))}</text>')
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="600" height="600">'
           f'<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="hsl({hue},45%,72%)"/>'
           f'<stop offset="1" stop-color="hsl({hue},40%,48%)"/></linearGradient></defs>'
           f'<style>.t{{font:600 7px system-ui,sans-serif;fill:#fff}}.s{{font:5px system-ui,sans-serif;fill:#ffffffcc}}'
           f'.d{{font:4px system-ui,sans-serif;fill:#ffffffaa}}</style>'
           f'<rect width="100" height="100" fill="url(#g)"/><path d="{shape}" fill="hsl({hue},35%,30%)" fill-opacity=".55" '
           f'stroke="hsl({hue},35%,30%)" stroke-opacity=".55" stroke-width="2"/>{"".join(lines)}'
           f'<text x="94" y="95" text-anchor="end" class="d">demo photo</text></svg>')
    return svg.encode()


class Handler(http.server.SimpleHTTPRequestHandler):
    index: Index
    previews = None  # imaging.Previews: JPEG previews with the Swift helper on a Mac, else Pillow
    chat = None  # chat.Chat: the agent behind the chat panel
    settings = None  # settings.Settings: the Settings panel
    wizard = None  # setup_api.Setup: picking the photos and the first build
    notes = None  # notes.Notes: your notes on dots, in notes.json
    story = None  # story.Story: chapter names and texts, the interview's progress, in story.json
    faces = None  # faces.Faces, when OpenCV and the models are there
    faces_off = "not started"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB, **kwargs)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/ping":
            return self._send(json.dumps({"app": "life-atlas", "photos": os.path.exists(INDEX),
                                          "previews": self.previews.available}).encode(), "application/json")
        if path.startswith("/api/") and not self._local_host():
            return self.send_error(403)  # another name for this computer (DNS rebinding): no data for it
        if path == "/api/setup":
            return self._json(self.wizard.get())
        if path == "/api/setup/build":
            return self._json(self.wizard.build_status())
        if path == "/api/setup/list":
            from urllib.parse import parse_qs, urlsplit
            from setup_api import Bad as BadSetup, list_dir
            try:
                return self._json(list_dir((parse_qs(urlsplit(self.path).query).get("path") or [None])[0]))
            except BadSetup as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json", status=400)
        if path == "/api/chat/pull":
            from chat import PULL
            return self._json(PULL.status())
        if path == "/api/chat/status":
            from chat import sdk_status
            privacy = self.chat.atlas.overrides().get("chat") or {}
            return self._json({**sdk_status(privacy), "rebuild": bool(self.chat.atlas.build_args()),
                               "enabled": privacy.get("enabled") is not False, "names": privacy.get("names") is not False})
        if path == "/api/settings":
            return self._json(self.settings.get())
        if path == "/api/rebuild":
            return self._json(self.settings.rebuild_status())
        if path == "/api/notes":
            return self._json(self.notes.get())
        if path == "/api/story":
            return self._json(self.story.get())
        if path == "/api/speech":
            try:
                import speech
                return self._json(speech.locales())
            except Exception as exc:  # noqa: BLE001 - dictation is optional
                return self._json({"locales": [], "error": f"Dictation isn't available here ({exc})."})
        m = re.fullmatch(r"/photo/(\d+)/(thumb|large)", path)
        if m:
            return self._photo(int(m[1]), m[2])
        if path == "/api/faces/tags":
            return self._json(self._face_tags())
        m = re.fullmatch(r"/api/faces/photo/(\d+)", path)
        if m:
            return self._json(self._faces_of(int(m[1])))
        return super().do_GET()

    def _local_host(self) -> bool:
        return (self.headers.get("Host") or "").rsplit(":", 1)[0] in LOCAL_HOSTS

    # ---- people in photos
    def _json(self, obj: dict):
        return self._send(json.dumps(obj, ensure_ascii=False).encode(), "application/json")

    def _face_state(self) -> dict:
        f = self.faces
        if f is None:
            return {"state": "off", "why": self.faces_off}
        return {"state": "ok", "version": f.version, "progress": dict(f.progress)}

    def _face_tags(self) -> dict:
        """Photo position -> people the faces say are on it (after your renames, without hidden people)."""
        out = self._face_state()
        if self.faces is None:
            return out
        rename, hide = people_overrides()
        entries = self.index.all()
        keys = self.faces.keys(entries)
        tags = self.faces.tags
        by_pos = {}
        for i, k in enumerate(keys):
            names = tags.get(k) if k else None
            if names:
                names = [n for n in dict.fromkeys(rename.get(n, n) for n in names) if n not in hide]
                if names:
                    by_pos[i] = names
        out["tags"] = by_pos
        return out

    def _faces_of(self, i: int) -> dict:
        out = self._face_state()
        entry = self.index.get(i)
        if self.faces is None or entry is None:
            return out
        if entry[0] == "demo":
            return {**out, "state": "demo"}
        key = self.faces.keys(self.index.all())[i]
        if key is None or not self.faces.look_at(entry, key):  # not looked at yet: now, just this one
            return {**out, "state": "missing"}
        rename, hide = people_overrides()
        faces = []
        for f in self.faces.faces_of(key):
            for k in ("name", "maybe"):
                if f[k]:
                    f[k] = rename.get(f[k], f[k])
            if f["name"] in hide:
                continue  # hidden in Settings: no box, no name
            if f["maybe"] in hide:
                f["maybe"] = None
            faces.append(f)
        return {**self._face_state(), "faces": faces}

    def _name_face(self, body: dict):
        if self.faces is None:
            return self.send_error(409, "Face naming is off")
        fid = str(body.get("face") or "")
        name = re.sub(r"\s+", " ", str(body.get("name") or "")).strip()
        nope = re.sub(r"\s+", " ", str(body.get("not") or "")).strip()
        if not fid or len(name) > 80 or len(nope) > 80 or any(ord(c) < 32 for c in name + nope):
            return self.send_error(400)
        try:
            self.faces.name(fid, name or None, nope or None)
        except KeyError:
            return self.send_error(404, "No such face")
        out = self._face_tags()
        if isinstance(body.get("photo"), int):
            out["faces"] = self._faces_of(body["photo"]).get("faces", [])
        return self._json(out)

    def _body(self, limit: int) -> dict | None:
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= limit:
            return None
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return None
        return body if isinstance(body, dict) else None

    def do_POST(self):
        """The chat: one message in, a stream of JSON lines out (text, what to show, actions, rebuild progress).
        /api/faces/name: name a face (or turn down a suggested name). /api/settings: one change from the Settings
        panel. /api/rebuild: apply the saved changes. /api/notes: save or delete a note."""
        route = self.path.split("?", 1)[0]
        if route == "/api/transcribe":
            return self._transcribe()
        if route.startswith("/api/setup/") or route == "/api/chat/pull":
            if not self._from_this_page():
                return self.send_error(403, "Only the Life Atlas page itself can change this")
            body = self._body(100_000)
            if body is None:
                return self.send_error(400)
            from setup_api import Bad as BadSetup
            try:
                if route == "/api/setup/build":
                    return self._json(self.wizard.build(body))
                if route == "/api/setup/open-privacy":
                    return self._json(self.wizard.open_privacy())
                if route == "/api/chat/pull":
                    import llm
                    from chat import PULL
                    privacy = self.chat.atlas.overrides().get("chat") or {}
                    return self._json(PULL.start(llm.model_of(privacy, "local")))
            except BadSetup as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json", status=400)
            return self.send_error(404)
        if route in ("/api/story", "/api/story/ask"):
            if not self._from_this_page():
                return self.send_error(403, "Only the Life Atlas page itself can change this")
            body = self._body(200_000)
            if body is None:
                return self.send_error(400)
            from story import Bad as BadStory
            try:
                if route == "/api/story":
                    return self._json(self.story.apply(body))
                if self.story.get()["memoir"].get("claude") is not True:  # only after you chose to have the AI ask
                    return self._send(json.dumps({"error": "Follow-up questions are off."}).encode(), "application/json", status=403)
                return self._json(self.chat.story_help(body))
            except BadStory as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json", status=400)
        if route == "/api/notes":
            if not self._from_this_page():
                return self.send_error(403, "Only the Life Atlas page itself can change this")
            body = self._body(100_000)
            if body is None:
                return self.send_error(400)
            from notes import Bad as BadNote
            try:
                return self._json(self.notes.apply(body))
            except BadNote as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json", status=400)
        if route in ("/api/faces/name", "/api/settings", "/api/rebuild"):
            if not self._from_this_page():
                return self.send_error(403, "Only the Life Atlas page itself can change this")
            body = self._body(10_000)
            if body is None:
                return self.send_error(400)
            if route == "/api/faces/name":
                return self._name_face(body)
            from settings import Bad
            try:
                return self._json(self.settings.apply(body) if route == "/api/settings" else self.settings.rebuild())
            except Bad as exc:
                return self._send(json.dumps({"error": str(exc)}).encode(), "application/json", status=400)
        if route != "/api/chat":
            return self.send_error(404)
        if not self._from_this_page():
            return self.send_error(403, "Only the Life Atlas page itself can use the chat")
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 100_000:
            return self.send_error(400)
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            return self.send_error(400)
        text = str(body.get("text") or "").strip()
        conv = str(body.get("conv") or "")
        if not text or not re.fullmatch(r"[\w-]{8,64}", conv):
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.end_headers()
        alive = [True]

        def emit(event: dict) -> None:
            if alive[0]:
                try:
                    self.wfile.write((json.dumps(event, ensure_ascii=False) + "\n").encode())
                    self.wfile.flush()
                except OSError:
                    alive[0] = False  # the page was closed; the agent still finishes what it started
        self.chat.turn(conv, text, str(body.get("page") or ""), emit)

    def _transcribe(self):
        """A recording from the dictation button (WAV), turned into text on a Mac (speech.py). Only the page can send it: a
        localhost host and origin, and an audio/wav body, which another website can't post without asking first."""
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        origin = self.headers.get("Origin")
        if host not in LOCAL_HOSTS or not (origin is None or re.fullmatch(r"http://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?", origin)) \
                or (self.headers.get("Content-Type") or "") != "audio/wav":
            return self.send_error(403, "Only the Life Atlas page itself can use dictation")
        length = int(self.headers.get("Content-Length") or 0)
        if not 44 < length <= 25_000_000:
            return self.send_error(400)
        wav = self.rfile.read(length)
        lang = (re.search(r"[?&]lang=([\w-]{2,20})", self.path) or [None, "en-US"])[1]
        code = "error"
        try:
            import speech
            return self._json({"text": speech.transcribe(wav, lang)})
        except ImportError:
            msg = "Dictation needs speech.py next to serve.py."
        except Exception as exc:  # noqa: BLE001 - SpeechError and anything else end up as a message on the page
            msg = str(exc) or "Dictation didn't work."
            code = getattr(exc, "code", "error")
        return self._send(json.dumps({"error": msg, "code": code}).encode(), "application/json", status=400)

    def _from_this_page(self) -> bool:
        """The chat changes files and runs builds, so other websites must not be able to call it: the request has
        to name this computer as its host (no DNS rebinding), come from a localhost page, and be JSON (which a
        plain cross-site form can't send)."""
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        origin = self.headers.get("Origin")
        local_origin = origin is None or re.fullmatch(r"http://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?", origin)
        return host in LOCAL_HOSTS and bool(local_origin) and \
            (self.headers.get("Content-Type") or "").startswith("application/json")

    def end_headers(self):
        if not self.path.startswith("/photo/"):
            self.send_header("Cache-Control", "no-store")  # always the latest data.js after a rebuild
        super().end_headers()

    def log_message(self, fmt, *args):
        if args and str(args[1]).startswith(("4", "5")) and not str(args[0]).startswith("GET /favicon"):
            super().log_message(fmt, *args)

    def _send(self, body: bytes, ctype: str, cache: bool = False, status: int = 200):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if cache:
            self.send_header("Cache-Control", "private, max-age=86400")
        self.end_headers()
        self.wfile.write(body)

    def _photo(self, i: int, size: str):
        entry = self.index.get(i)
        if entry is None:
            return self.send_error(404, "No such photo (rebuild and reload?)")
        if entry[0] == "demo":
            return self._send(placeholder(entry), "image/svg+xml", cache=True)
        dst = preview_path(entry, size)
        try:
            if os.path.exists(dst) or self.previews.make(entry, dst, SIZES[size]):
                with open(dst, "rb") as fh:
                    return self._send(fh.read(), "image/jpeg", cache=True)
            raw = self.previews.raw(entry)  # no preview (unreadable format?): the original, if the browser can show it
            if raw:
                return self._send(raw[0], raw[1], cache=True)
        except (OSError, KeyError, zipfile.BadZipFile):
            pass
        self.send_error(404, "Photo not found (moved or deleted since the build?)")


def start_faces(index: Index, tool: str | None) -> None:
    """Load the faces found so far, and keep looking for faces in new photos in the background. Called at start and
    after the setup screen's first build (it does nothing when it runs already)."""
    import faces as faces_mod
    from imaging import Previews
    if Handler.faces is not None:
        return
    why = faces_mod.available() or (None if Handler.previews.available else "Pillow is missing, so photos can't be read")
    if why:
        Handler.faces_off = why
        print(f"Naming people in photos is off: {why}.", file=sys.stderr)
        return
    if index.get(0) is None or index.get(0)[0] == "demo":
        Handler.faces_off = "the demo has no real photos" if index.get(0) else "no photos yet"
        return
    store = faces_mod.Faces(Previews(tool, nice=True).make, cached_large,
                            root_dir=os.environ.get("LIFE_ATLAS_FACES_DIR") or faces_mod.DIR)  # another folder: for trying things
    if Handler.settings:
        store.set_strictness(Handler.settings.strictness())  # Settings > People > Face model
    Handler.faces = store

    def loop():
        seen = None
        while True:
            stamp = index.changed()
            if stamp != seen:  # at start, and after each build
                seen = stamp
                try:
                    store.run(index.all)
                except Exception as exc:  # noqa: BLE001 - keep serving the page
                    print(f"Looking for faces stopped: {exc}", file=sys.stderr)
            threading.Event().wait(60)
    threading.Thread(target=loop, name="faces", daemon=True).start()


def venv_python() -> str | None:
    """The Python in .venv (made by the start scripts), on macOS and Linux or on Windows."""
    for path in (os.path.join(VENV, "bin", "python"), os.path.join(VENV, "Scripts", "python.exe")):
        if os.path.exists(path):
            return path
    return None


def already_running(port: int) -> bool:
    """Is Life Atlas itself already answering on this port (started twice)?"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=1) as r:
            return json.load(r).get("app") == "life-atlas"
    except (OSError, ValueError, AttributeError):
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="open Life Atlas in the browser once it runs")
    args = ap.parse_args()
    venv = venv_python()
    if venv and os.path.realpath(sys.prefix) != os.path.realpath(VENV):  # the chat and faces need its packages
        argv = [venv, os.path.abspath(__file__), *sys.argv[1:]]
        if os.name == "nt":  # Windows has no real exec: run it and pass on how it ended
            try:
                return subprocess.call(argv)
            except KeyboardInterrupt:
                return 0
        os.execv(venv, argv)
    for stream in (sys.stdout, sys.stderr):  # a console that can't show a place name shouldn't stop the server
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    url = f"http://localhost:{args.port}"
    if already_running(args.port):
        print(f"Life Atlas is already running: {url}", file=sys.stderr)
        if args.open:
            webbrowser.open(url)
        return 0
    try:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    except OSError as exc:
        print(f"Port {args.port} is taken by another program ({exc.strerror}). Start Life Atlas on another one: "
              f"python serve.py --port {args.port + 1}", file=sys.stderr)
        return 1
    from imaging import Previews, swift_tool
    tool = None
    try:
        tool = swift_tool()  # on a Mac with the developer tools: Apple's ImageIO; else Pillow
    except Exception as exc:  # noqa: BLE001 - Pillow does it then
        print(f"The Swift helper isn't available ({exc}); using Pillow.", file=sys.stderr)
    Handler.index = Index()
    Handler.previews = Previews(tool)
    if not Handler.previews.available:
        print("Photo previews are off: Pillow isn't installed (run the start script). JPEGs are shown as they are.",
              file=sys.stderr)
    from settings import Settings
    Handler.settings = Settings(ROOT, Handler.index, lambda: Handler.faces)
    from setup_api import Setup
    Handler.wizard = Setup(ROOT, Handler.settings, lambda: start_faces(Handler.index, tool))
    from notes import Notes
    Handler.notes = Notes(ROOT)
    from story import Story
    Handler.story = Story(ROOT)
    try:
        start_faces(Handler.index, tool)
    except Exception as exc:  # noqa: BLE001 - the rest works without faces
        Handler.faces_off = str(exc)
        print(f"Naming people in photos is off: {exc}", file=sys.stderr)
    from chat import Chat
    Handler.chat = Chat(ROOT)
    print(f"Life Atlas: {url}  (keep this window open; Ctrl+C or close it to stop)", file=sys.stderr)
    if args.open:
        threading.Timer(0.6, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
