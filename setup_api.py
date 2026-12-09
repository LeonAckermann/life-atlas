"""The setup screen behind serve.py: pick where your photos are, then build, all from the browser.

    GET  /api/setup              what's there: data, sources, Apple Photos, what reads photos here, the build
    GET  /api/setup/list?path=   one folder: its subfolders, Takeout zips and how many photos are directly in it
    POST /api/setup/build        {"folders": [...], "applePhotos": true | "path", "takeout": [...],
                                  "labels": true, "demo": true}: downloads what's missing, then builds
    POST /api/setup/open-privacy on a Mac: opens System Settings at Full Disk Access (for Apple Photos)

The folder browser shows this computer's folders to the Life Atlas page only (serve.py checks the host, and
other websites can't read the answers). Nothing is copied or uploaded: the build reads the photos where they are.
"""

from __future__ import annotations

import os
import string
import subprocess
import sys
import threading
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))

import assets  # noqa: E402
import imaging  # noqa: E402

DEMO_ZIP = os.path.join(ROOT, "demo", "takeout-demo.zip")
DEMO_LABELS = os.path.join(ROOT, "demo", "demo-labels.json")
ARCHIVES = (".zip", ".tgz", ".tar.gz")
LIST_LIMIT = 4000  # entries read per folder: enough to count, quick on a network drive


class Bad(ValueError):
    """A request the setup screen shouldn't have sent; the message is shown."""


def _home() -> str:
    return os.path.expanduser("~")


def _drives() -> list[str]:
    """Windows drive letters that exist (C:\\, D:\\, a USB stick, a network drive)."""
    if hasattr(os, "listdrives"):  # Python 3.12+
        try:
            return list(os.listdrives())
        except OSError:
            pass
    try:
        import ctypes
        mask = ctypes.windll.kernel32.GetLogicalDrives()
    except (AttributeError, OSError):
        return ["C:\\"]
    return [f"{letter}:\\" for i, letter in enumerate(string.ascii_uppercase) if mask >> i & 1]


def _subdirs(path: str) -> list[str]:
    try:
        return sorted(e.path for e in os.scandir(path) if e.is_dir() and not e.name.startswith("."))
    except OSError:
        return []


def places() -> list[dict]:
    """Where photos usually are, for the left side of the folder browser: the ones that exist on this computer."""
    home = _home()
    out = [("Home", home)]
    for name in ("Pictures", "Photos", "Desktop", "Downloads", "OneDrive", "OneDrive/Pictures", "Dropbox",
                 "iCloudDrive", "Nextcloud", "Google Drive"):
        out.append((name.replace("/", " › "), os.path.join(home, *name.split("/"))))
    if sys.platform == "darwin":
        out.append(("iCloud Drive", os.path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs")))
        out += [(os.path.basename(p), p) for p in _subdirs("/Volumes") if os.path.realpath(p) != "/"]
    elif os.name == "nt":
        out += [(f"Drive {d[:2]}", d) for d in _drives()]
    else:
        user = os.environ.get("USER", "")
        for base in (f"/media/{user}", f"/run/media/{user}", "/mnt", "/media"):
            out += [(os.path.basename(p), p) for p in _subdirs(base) if p != f"/media/{user}"]
    seen, found = set(), []
    for name, path in out:
        real = os.path.normcase(os.path.realpath(path))
        if real not in seen and os.path.isdir(path):
            seen.add(real)
            found.append({"name": name, "path": path})
    return found


def list_dir(path: str | None) -> dict:
    """One folder for the browser. Photo libraries from Apple Photos are listed as such, not as folders."""
    path = os.path.abspath(os.path.expanduser(path or _home()))
    if not os.path.isdir(path):
        raise Bad("That folder doesn't exist (any more).")
    dirs, archives, libraries, images, more = [], [], [], 0, False
    try:
        with os.scandir(path) as it:
            for n, e in enumerate(it):
                if n >= LIST_LIMIT:
                    more = True
                    break
                name = e.name
                if name.startswith(".") or name.lower() in ("desktop.ini", "thumbs.db"):
                    continue
                try:
                    is_dir = e.is_dir()
                except OSError:
                    continue
                low = name.lower()
                if is_dir:
                    if low.endswith(".photoslibrary"):
                        libraries.append({"name": name[:-len(".photoslibrary")], "path": e.path})
                    elif not imaging._skip_dir(path, name):
                        dirs.append({"name": name, "path": e.path})
                elif low.endswith(ARCHIVES):
                    try:
                        size = e.stat().st_size
                    except OSError:
                        size = 0
                    archives.append({"name": name, "path": e.path, "mb": round(size / 1e6)})
                elif low.rsplit(".", 1)[-1] in imaging.IMAGE_EXT:
                    images += 1
    except PermissionError:
        raise Bad("This computer doesn't let Life Atlas look into that folder.") from None
    except OSError as exc:
        raise Bad(f"Couldn't open that folder ({exc.strerror or exc}).") from None
    key = lambda d: d["name"].lower()  # noqa: E731
    parent = os.path.dirname(path)
    return {"path": path, "parent": parent if parent != path else None, "sep": os.sep,
            "dirs": sorted(dirs, key=key), "archives": sorted(archives, key=key),
            "libraries": sorted(libraries, key=key), "images": images, "more": more}


def apple_photos() -> dict:
    """The Photos library on this Mac: is it there, and may Life Atlas read it (Full Disk Access)?"""
    if sys.platform != "darwin":
        return {"available": False}
    from applephotos import DEFAULT_LIBRARY, LibraryError, _locate
    path = os.path.expanduser(DEFAULT_LIBRARY)
    try:
        _locate(path)
        access = "ok"
    except LibraryError as exc:
        access = "denied" if "Full Disk Access" in str(exc) else "missing"
    return {"available": access != "missing", "path": path, "access": access,
            "app": _terminal_app()}


def _terminal_app() -> str:
    """The app macOS asks Full Disk Access for: the one Life Atlas was started from."""
    prog = os.environ.get("TERM_PROGRAM", "")
    return {"Apple_Terminal": "Terminal", "iTerm.app": "iTerm", "vscode": "Visual Studio Code",
            "WarpTerminal": "Warp", "ghostty": "Ghostty"}.get(prog, prog or "Terminal")


def sources(build_args: dict | None) -> dict:
    """What the last build read, from data/last-build.json."""
    argv = list((build_args or {}).get("argv") or [])
    out = {"folders": [], "applePhotos": [], "takeout": [], "labels": "--labels" in argv, "demo": "--demo" in argv}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--photos" and i + 1 < len(argv):
            out["folders"].append(argv[i + 1])
            i += 1
        elif a.startswith("--apple-photos"):
            out["applePhotos"].append(a.partition("=")[2] or "default")
        elif a.startswith("--"):
            if a not in ("--labels", "--demo") and "=" not in a:
                i += 1  # a flag with a value
        else:
            out["takeout"].append(a)
        i += 1
    if out["demo"]:
        out["takeout"] = []
    return out


class Setup:
    def __init__(self, root: str, settings, on_built=lambda: None):
        self.root = root
        self.settings = settings  # settings.Settings: the corrections file and the build arguments
        self.on_built = on_built  # serve.py: start looking for faces once there are real photos
        self.lock = threading.Lock()
        self.status = {"state": "idle", "step": "", "error": "", "finished": None}

    def get(self) -> dict:
        from labels import classifier, mobilenet_missing
        import faces
        tool = imaging.swift_tool(quiet=True)
        info = self.settings.atlas.build_args()
        cls = classifier(tool)
        return {
            "platform": sys.platform, "home": _home(), "sep": os.sep,
            "hasData": os.path.exists(os.path.join(self.root, "web", "data.js")) and info is not None,
            "sources": sources(info), "applePhotos": apple_photos(), "build": self.build_status(),
            "reader": imaging.backend_name(), "canReadFolders": imaging.pillow() is not None or bool(tool),
            "labels": {"classifier": cls, "why": None if cls else mobilenet_missing()},
            "faces": faces.available(), "missing": assets.missing(), "places": places(),
            "demoReady": os.path.exists(DEMO_ZIP),
        }

    def build_status(self) -> dict:
        with self.lock:
            return dict(self.status)

    # ------------------------------------------------------------ building
    def argv(self, body: dict) -> list[str]:
        if body.get("demo") is True:
            return [DEMO_ZIP, "--demo", "--day-labels", DEMO_LABELS]
        argv: list[str] = []
        for p in body.get("takeout") or []:
            p = os.path.abspath(os.path.expanduser(str(p)))
            if not (os.path.isdir(p) or (os.path.isfile(p) and p.lower().endswith(ARCHIVES))):
                raise Bad(f"{p} isn't a Takeout folder or .zip/.tgz file.")
            argv.append(p)
        for f in body.get("folders") or []:
            f = os.path.abspath(os.path.expanduser(str(f)))
            if not os.path.isdir(f):
                raise Bad(f"{f} isn't a folder (moved, or a drive that isn't connected?).")
            argv += ["--photos", f]
        ap = body.get("applePhotos")
        if ap:
            if sys.platform != "darwin":
                raise Bad("Apple Photos libraries can only be read on a Mac.")
            lib = os.path.expanduser(ap) if isinstance(ap, str) else apple_photos()["path"]
            argv.append(f"--apple-photos={lib}")
        if not argv:
            raise Bad("Pick at least one folder, library or Takeout export.")
        if body.get("labels") is True:
            argv.append("--labels")
        return argv

    def build(self, body: dict) -> dict:
        argv = self.argv(body)  # raises Bad before anything starts
        with self.lock:
            if self.status["state"] == "running":
                raise Bad("A build is already running.")
            self.status = {"state": "running", "step": "Starting", "error": "", "finished": None}
        threading.Thread(target=self._run, args=(argv, body.get("demo") is True), name="setup-build",
                         daemon=True).start()
        return self.build_status()

    def _step(self, text: str) -> None:
        with self.lock:
            self.status["step"] = text[:160]

    def _run(self, argv: list[str], demo: bool) -> None:
        from chat import BUILD_LOCK, run_build
        log: list[str] = []
        try:
            if demo and not os.path.exists(DEMO_ZIP):
                self._step("Making the demo photos")
                subprocess.run([sys.executable, os.path.join(self.root, "demo", "make_demo_takeout.py")],
                               cwd=self.root, check=True, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", env={**os.environ, "PYTHONUTF8": "1"})
            want = ["towns", "countries"]
            if "--labels" in argv and not imaging.swift_tool(quiet=True):
                want.append("classifier")
            if any(a.startswith(("--photos", "--apple-photos")) for a in argv):
                want += ["face-finder", "face-matcher"]  # for naming people later; small
            for name in want:
                if not os.path.exists(assets.path_of(name)):
                    self._step(f"Downloading the {assets.ASSETS[name][4]} ({assets.ASSETS[name][3]:.0f} MB, once)")
                    if not assets.fetch(name, out=_Lines(self._step)) and name in ("towns", "countries"):
                        raise RuntimeError("Couldn't download the town names from geonames.org. "
                                           "Check the internet connection and try again.")

            def emit(event):
                if event.get("type") == "progress":
                    self._step(event["text"])
            with BUILD_LOCK:
                code, log = run_build(self.settings.atlas, emit, argv=argv)
        except Exception as exc:  # noqa: BLE001 - shown on the setup screen
            code, log = 1, [*log, f"! {exc}"]
        errors = [ln.strip().lstrip("! ").strip() for ln in log if ln.strip().startswith("!")]
        with self.lock:
            self.status = {"state": "done" if code == 0 else "failed", "step": "",
                           "error": "" if code == 0 else ("\n".join(errors[-3:]) or "\n".join(log[-12:])),
                           "warnings": errors[-6:] if code == 0 else [], "finished": time.time()}
        if code == 0:
            try:
                self.on_built()
            except Exception as exc:  # noqa: BLE001 - the page works without faces
                print(f"Naming people in photos didn't start: {exc}", file=sys.stderr)

    @staticmethod
    def open_privacy() -> dict:
        if sys.platform != "darwin":
            raise Bad("Only needed on a Mac.")
        subprocess.Popen(["open", "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"])
        return {"ok": True}


class _Lines:
    """A file-like object for assets.fetch: its progress lines become the setup screen's step."""

    def __init__(self, step):
        self.step = step

    def write(self, text: str) -> int:
        for part in reversed(text.replace("\r", "\n").split("\n")):
            if part.strip():
                self.step(part.strip())
                break
        return len(text)

    def flush(self) -> None:
        pass
