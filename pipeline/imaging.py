"""Reading photos on any computer: capture time, location, and previews.

Two ways to read a photo file:

  Pillow       (+ pillow-heif for HEIC) works on Windows, macOS and Linux. The start scripts install it.
               JPEG, HEIC, PNG, TIFF and WebP; for camera RAW files only the date and location are read.
  Swift helper (tools/photo_tool.swift, Apple's ImageIO and Vision) on a Mac that has Apple's free
               developer tools (`xcode-select --install`). It also makes previews of RAW files and runs
               Apple's on-device photo labels. Compiled once, on first use.

Nothing here modifies a photo: previews are new files in the cache.
"""

from __future__ import annotations

import math
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOL_SRC = os.path.join(ROOT, "tools", "photo_tool.swift")
TOOL_BIN = os.path.join(ROOT, "tools", "bin", "photo-tool")

IMAGE_EXT = {"jpg", "jpeg", "heic", "heif", "png", "tif", "tiff", "webp",
             "dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"}
RAW_EXT = {"dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"}
# Folders that hold thumbnails, the trash or system files rather than your photos (Synology, QNAP, Windows, ...)
SKIP_DIRS = {"@eadir", "#recycle", "#snapshot", "@recycle", "$recycle.bin", "system volume information",
             "lost+found", ".thumbnails", "@__thumb", ".@__thumb"}
# Packages: an Apple Photos or Lightroom library holds thumbnails and edited copies too (use --apple-photos for Photos)
PACKAGES = (".photoslibrary", ".photolibrary", ".migratedphotolibrary", ".aplibrary", ".app", ".lrdata", ".bundle")
MAX_PIXELS = 400_000_000  # panoramas are fine; Pillow's own limit (~180 MP) would refuse some

_pil = None
_pil_lock = threading.Lock()


def pillow():
    """(Image, ImageOps, heic: bool), or None when Pillow isn't installed."""
    global _pil
    with _pil_lock:
        if _pil is None:
            try:
                from PIL import Image, ImageOps
            except ImportError:
                _pil = False
            else:
                Image.MAX_IMAGE_PIXELS = MAX_PIXELS
                try:
                    from pillow_heif import register_heif_opener
                    register_heif_opener()
                    heic = True
                except Exception:  # noqa: BLE001 - HEIC is optional
                    heic = False
                _pil = (Image, ImageOps, heic)
        return _pil or None


# ---------------------------------------------------------------- the Swift helper (macOS only)

def _has_dev_tools() -> bool:
    """On a Mac without Apple's developer tools, /usr/bin/swiftc only opens an "install the tools?" dialog."""
    if sys.platform != "darwin" or shutil.which("swiftc") is None:
        return False
    try:
        return subprocess.run(["xcode-select", "-p"], capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


_tool: list = []  # [path or None], once decided


def swift_tool(quiet: bool = False) -> str | None:
    """Path to the compiled helper on a Mac, compiling it on first use; None elsewhere or without the tools.
    LIFE_ATLAS_NO_SWIFT=1 skips it (everything then goes through Pillow, as on Windows and Linux)."""
    if _tool:
        return _tool[0]
    path = None
    if sys.platform == "darwin" and not os.environ.get("LIFE_ATLAS_NO_SWIFT"):
        if os.path.exists(TOOL_BIN) and os.path.getmtime(TOOL_BIN) >= os.path.getmtime(TOOL_SRC):
            path = TOOL_BIN
        elif _has_dev_tools():
            if not quiet:
                print("  Compiling tools/photo_tool.swift (once, ~30 s)...", file=sys.stderr)
            os.makedirs(os.path.dirname(TOOL_BIN), exist_ok=True)
            result = subprocess.run(["swiftc", "-O", "-swift-version", "5", TOOL_SRC, "-o", TOOL_BIN],
                                    capture_output=True, text=True)
            if result.returncode == 0:
                path = TOOL_BIN
            elif not quiet:
                print(result.stderr[-2000:], file=sys.stderr)
    _tool.append(path)
    return path


def backend_name() -> str:
    """What reads and previews photos here, in words for the page."""
    if swift_tool(quiet=True):
        return "Apple ImageIO"
    pil = pillow()
    if pil:
        return "Pillow" + (" with HEIC" if pil[2] else "")
    return "none"


# ---------------------------------------------------------------- finding photo files

def _skip_dir(parent: str, name: str) -> bool:
    low = name.lower()
    if name.startswith(".") or low in SKIP_DIRS or low.endswith(PACKAGES):
        return True
    if os.name == "nt":  # folders Windows marks hidden or system
        try:
            attrs = os.stat(os.path.join(parent, name)).st_file_attributes
            return bool(attrs & (stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM))
        except (OSError, AttributeError):
            return False
    return False


def skipped_path(path: str) -> bool:
    """A file inside a folder walk_images would skip (for paths the Swift helper found)."""
    parts = os.path.normpath(path).split(os.sep)[:-1]
    return any(p.lower() in SKIP_DIRS or p.lower().endswith(PACKAGES) for p in parts if p)


def walk_images(root: str):
    """Image files under root, subfolders included, in a stable order. Symlinked folders aren't followed."""
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not _skip_dir(dirpath, d))
        for name in sorted(filenames):
            if name.startswith("."):
                continue
            ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
            if ext in IMAGE_EXT:
                yield os.path.join(dirpath, name)


# ---------------------------------------------------------------- reading the date and place

def _text(v) -> str | None:
    if isinstance(v, bytes):
        v = v.decode("ascii", "ignore")
    if isinstance(v, str):
        v = v.replace("\x00", "").strip()
        return v or None
    return None


def _num(v) -> float | None:
    try:
        if isinstance(v, tuple) and len(v) == 2 and all(isinstance(x, int) for x in v):
            x = v[0] / v[1] if v[1] else None
        else:
            x = float(v)
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    return x if x is not None and math.isfinite(x) else None


def _degrees(v) -> float | None:
    if isinstance(v, (tuple, list)):
        parts = [_num(x) for x in v]
        if None in parts:
            return None
        if len(parts) == 3:
            return parts[0] + parts[1] / 60 + parts[2] / 3600
        if len(parts) == 1:
            return parts[0]
        return None
    return _num(v)


def _exif(path: str):
    """The file's EXIF (a PIL.Image.Exif), or None."""
    pil = pillow()
    if not pil:
        return None
    image = pil[0]
    try:
        with image.open(path) as im:
            return im.getexif()
    except Exception:  # noqa: BLE001 - unreadable, truncated, or a format Pillow can't open
        pass
    # Most camera RAW files are TIFF inside: the date and GPS can be read without decoding the picture.
    if path.rsplit(".", 1)[-1].lower() in RAW_EXT:
        try:
            with open(path, "rb") as fh:
                head = fh.read(8 << 20)
            if head[:4] in (b"II*\x00", b"MM\x00*"):
                ex = image.Exif()
                ex.load(head)
                return ex
        except Exception:  # noqa: BLE001
            pass
    return None


def read_meta(path: str) -> dict:
    """{"path", "title", "taken"?, "offset"?, "lat"?, "lon"?, "alt"?}: the same record the Swift helper writes."""
    rec: dict = {"path": path, "title": os.path.basename(path)}
    ex = _exif(path)
    if ex is None:
        return rec
    try:
        sub = ex.get_ifd(0x8769)  # Exif
    except Exception:  # noqa: BLE001
        sub = {}
    taken = _text(sub.get(0x9003)) or _text(ex.get(0x0132))  # DateTimeOriginal, else the file's DateTime
    if taken:
        rec["taken"] = taken
        offset = _text(sub.get(0x9011))  # OffsetTimeOriginal
        if offset:
            rec["offset"] = offset
    try:
        gps = ex.get_ifd(0x8825)
    except Exception:  # noqa: BLE001
        gps = {}
    lat, lon = _degrees(gps.get(2)), _degrees(gps.get(4))
    if lat is not None and lon is not None:
        if (_text(gps.get(1)) or "N").upper().startswith("S"):
            lat = -lat
        if (_text(gps.get(3)) or "E").upper().startswith("W"):
            lon = -lon
        rec["lat"], rec["lon"] = lat, lon
        alt = _num(gps.get(6))
        if alt is not None:
            ref = gps.get(5)
            if ref in (1, b"\x01", "1"):
                alt = -alt
            rec["alt"] = alt
    return rec


def scan(folder: str, workers: int = 8):
    """read_meta for every image under folder, in walk order (a few files at a time, in parallel: on a NAS
    most of the time is spent waiting for the network)."""
    with ThreadPoolExecutor(max_workers=workers) as pool:
        batch: list[str] = []
        for path in walk_images(folder):
            batch.append(path)
            if len(batch) >= 256:
                yield from pool.map(read_meta, batch)
                batch = []
        if batch:
            yield from pool.map(read_meta, batch)


# ---------------------------------------------------------------- previews

def make_thumb(src: str, dst: str, size: int) -> bool:
    """A JPEG preview, rotated upright, at most `size` pixels on its long side (Pillow)."""
    pil = pillow()
    if not pil:
        return False
    image, image_ops, _ = pil
    part = f"{dst}.{threading.get_ident()}.part"  # two requests for the same preview don't share a file (Windows)
    try:
        with image.open(src) as im:
            im.draft("RGB", (size, size))  # JPEG: decode at a fraction of the size, much faster
            im = image_ops.exif_transpose(im)
            im.thumbnail((size, size), image.Resampling.LANCZOS)
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA")
                bg = image.new("RGB", im.size, (255, 255, 255))
                bg.paste(im, mask=im.getchannel("A"))
                im = bg
            elif im.mode not in ("RGB", "L"):
                im = im.convert("RGB")
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            im.save(part, "JPEG", quality=82)
        os.replace(part, dst)
        return True
    except Exception:  # noqa: BLE001 - a file Pillow can't decode (RAW) or that is damaged
        if os.path.exists(part):
            try:
                os.remove(part)
            except OSError:
                pass
        return False


class Previews:
    """Makes JPEG previews of photo index entries ("file", path) / ("zip", archive, member).

    With the Swift helper: one long-running process, one preview at a time. With Pillow: in this process, a
    few at a time. `nice`: a background job (looking for faces), which lets everything else go first."""

    def __init__(self, tool: str | None = None, nice: bool = False, workers: int = 4):
        self.tool = tool
        self.nice = nice
        self.proc = None
        self.lock = threading.Lock()  # the Swift process
        self.zip_lock = threading.Lock()
        self.slots = threading.Semaphore(1 if nice else workers)
        self.zips: dict[str, zipfile.ZipFile] = {}

    @property
    def available(self) -> bool:
        return bool(self.tool) or pillow() is not None

    def _zip(self, archive: str) -> zipfile.ZipFile:
        zf = self.zips.get(archive)
        if zf is None:
            zf = self.zips[archive] = zipfile.ZipFile(archive)
        return zf

    def _source(self, entry: list) -> tuple[str | None, str | None]:
        """A file path for the photo; photos inside a zip are copied out to a temp file first."""
        if entry[0] == "file":
            return entry[1], None
        if entry[0] == "zip":
            fd, temp = tempfile.mkstemp(suffix=os.path.splitext(entry[2])[1].lower(), prefix="life-atlas-")
            with self.zip_lock:
                zf = self._zip(entry[1])
                with os.fdopen(fd, "wb") as out, zf.open(entry[2]) as src:
                    shutil.copyfileobj(src, out)
            return temp, temp
        return None, None

    def make(self, entry: list, dst: str, size: int) -> bool:
        if not self.available:
            return False
        with self.slots:
            try:
                src, temp = self._source(entry)
            except (OSError, KeyError, zipfile.BadZipFile):
                return False
            if src is None:
                return False
            try:
                if self.tool and "\t" not in src and "\n" not in src:
                    if self._swift(src, dst, size):
                        return True
                return make_thumb(src, dst, size)
            finally:
                if temp:
                    try:
                        os.remove(temp)
                    except OSError:
                        pass

    def _swift(self, src: str, dst: str, size: int) -> bool:
        with self.lock:
            try:
                if self.proc is None or self.proc.poll() is not None:
                    extra = {"preexec_fn": (lambda: os.nice(10))} if self.nice and os.name == "posix" else {}
                    self.proc = subprocess.Popen([self.tool, "thumbs"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                                 text=True, bufsize=1, encoding="utf-8", **extra)
                self.proc.stdin.write(f"{src}\t{dst}\t{size}\n")
                self.proc.stdin.flush()
                return self.proc.stdout.readline().strip() == "ok"
            except (OSError, BrokenPipeError, ValueError):
                self.proc = None
                return False

    AS_IS = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif",
             ".webp": "image/webp"}

    def raw(self, entry: list) -> tuple[bytes, str] | None:
        """The original bytes, if a browser can show the format as it is (when no preview could be made)."""
        name = entry[1] if entry[0] == "file" else entry[2] if entry[0] == "zip" else ""
        ctype = self.AS_IS.get(os.path.splitext(name)[1].lower())
        if not ctype:
            return None
        if entry[0] == "file":
            with open(name, "rb") as fh:
                return fh.read(), ctype
        with self.zip_lock:
            return self._zip(entry[1]).read(entry[2]), ctype
