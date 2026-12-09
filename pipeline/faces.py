"""People in photos: find the faces, let you name them, and tag every other photo of the same person.

Runs on this computer with OpenCV and two small models from the OpenCV model zoo (in data/models):
YuNet finds faces, and SFace turns each face into 128 numbers, so that two faces of the same
person come out close together. Nothing is uploaded.

serve.py looks for faces in all photos in the background (newest first; it picks up where it
stopped). To do it ahead of time instead:

    .venv/bin/python pipeline/faces.py

When you name a face in the photo viewer, every face that is very close to a face you named gets
that name too. Faces that are fairly close are only suggested ("Lukas?"), for you to confirm or
turn down. A photo is identified by its file name and size, so the faces stay valid when you move
the photo folder or unpack the zip.

Files in data/faces/:
  index.jsonl   one line per photo looked at: its key, its size, and its faces (box, score)
  vectors.f32   the 128 numbers of each face, one row per face, in the order of index.jsonl
  names.json    faces you named, and names you turned down for a face
  tags.json     photo key -> people on it (named by you, or found by the model); build.py reads it
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = os.path.join(ROOT, "data", "faces")
MODELS = os.path.join(ROOT, "data", "models")
YUNET = os.path.join(MODELS, "face_detection_yunet_2023mar.onnx")
SFACE = os.path.join(MODELS, "face_recognition_sface_2021dec.onnx")
TAGS = os.path.join(DIR, "tags.json")
DIM = 128
MAX_SIDE = 1280   # photos are looked at this big (the long side, in pixels)
MIN_FACE = 36     # smaller faces are shown, but too blurry to recognize anyone by
SURE = 0.48       # this close (cosine) to a face you named: same person, tag the photo (tested: ~0 strangers pass)
MAYBE = 0.36      # this close: ask ("Lukas?"); OpenCV's own threshold for "same person" is 0.363
MARGIN = 0.04     # and clearly closer to that person than to anyone else you named
# Settings > People > Face model: (SURE, MAYBE) per level. Strict tags fewer photos and almost never a stranger;
# loose finds more of the people you named, and now and then someone who only looks like them.
STRICTNESS = {"strict": (0.53, 0.42), "normal": (SURE, MAYBE), "loose": (0.44, 0.33)}


# ---------------------------------------------------------------- keys (no numpy needed: build.py uses these)

def keys_for(srcs: list) -> list:
    """A key per photo source ("file", path) / ("zip", archive, member): file name and size."""
    zips: dict[str, zipfile.ZipFile | None] = {}
    out = []
    for src in srcs:
        key = None
        try:
            if src and src[0] == "file":
                key = f"{os.path.basename(src[1]).lower()}|{os.path.getsize(src[1])}"
            elif src and src[0] == "zip":
                if src[1] not in zips:
                    try:
                        zips[src[1]] = zipfile.ZipFile(src[1])
                    except (OSError, zipfile.BadZipFile):
                        zips[src[1]] = None
                zf = zips[src[1]]
                if zf is not None:
                    key = f"{os.path.basename(src[2]).lower()}|{zf.getinfo(src[2]).file_size}"
        except (OSError, KeyError):
            key = None
        out.append(key)
    for zf in zips.values():
        if zf is not None:
            zf.close()
    return out


def read_tags() -> dict:
    try:
        with open(TAGS, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def add_tags_to_photos(photos) -> int:
    """build.py: put the people from faces on the photos (before renames and hiding are applied)."""
    tags = read_tags()
    if not tags:
        return 0
    with_src = [p for p in photos if p.src]
    added = 0
    for p, key in zip(with_src, keys_for([p.src for p in with_src])):
        for name in tags.get(key or "", ()):
            if name not in p.people:
                p.people = [*p.people, name]
                added += 1
    return added


def available() -> str | None:
    """None if faces can be found here, else why not."""
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        return "OpenCV isn't installed (start Life Atlas with its start script, which installs it)"
    if not (os.path.exists(YUNET) and os.path.exists(SFACE)):
        return "the face models aren't downloaded yet (they download on the next start)"
    return None


# ---------------------------------------------------------------- the face store

class Faces:
    """All faces found so far, the names you gave, and what the model concludes from them.

    make_preview(entry, dst, size) -> bool writes a JPEG of a photo; cached_preview(entry) -> path or None
    is a preview that already exists (serve.py's large ones)."""

    def __init__(self, make_preview, cached_preview=None, root_dir: str = DIR):
        import cv2
        import numpy as np
        self.np, self.cv2 = np, cv2
        try:
            cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_ERROR)
        except AttributeError:
            pass
        cv2.setNumThreads(2)  # leave the rest of the Mac for you
        self.dir = root_dir
        self.make_preview = make_preview
        self.cached_preview = cached_preview or (lambda entry: None)
        self.lock = threading.RLock()        # the data below
        self.model_lock = threading.Lock()   # the OpenCV models (not thread-safe)
        self.det = cv2.FaceDetectorYN.create(YUNET, "", (320, 320), 0.8, 0.3, 5000)
        self.rec = cv2.FaceRecognizerSF.create(SFACE, "")
        self.photos: dict[str, dict] = {}    # key -> {"r": first row, "f": [[x, y, w, h, score, px], ...]}
        self.owner: list[tuple[str, int]] = []  # row -> (key, face number)
        self._vec = np.zeros((0, DIM), np.float32)  # the numbers of every face, one row each
        self._new: list = []                 # rows found since the last time they were stacked onto _vec
        self.pending_rows: list = []         # rows not written to vectors.f32 yet
        self.pending_lines: list[str] = []
        self.named: dict[str, str] = {}      # face id ("key#n") -> name
        self.nope: dict[str, list[str]] = {}  # face id -> names you turned down
        self.version = 0                     # goes up whenever the tags change
        self.progress = {"done": 0, "total": 0, "running": False}
        self.result = None                   # what the model concludes, see _match
        self.sure, self.maybe = SURE, MAYBE  # see STRICTNESS
        self.strictness = "normal"
        self.tags: dict[str, list[str]] = {}
        self._keys_cache = (None, [])
        self._load()
        self._match()

    @property
    def vec(self):
        if self._new:
            self._vec = self.np.vstack([self._vec, self.np.stack(self._new)])
            self._new = []
        return self._vec

    def rows(self) -> int:
        return len(self._vec) + len(self._new)

    # ---- files
    def _path(self, name: str) -> str:
        return os.path.join(self.dir, name)

    def _load(self) -> None:
        np = self.np
        os.makedirs(self.dir, exist_ok=True)
        rows = 0
        if os.path.exists(self._path("vectors.f32")):
            flat = np.fromfile(self._path("vectors.f32"), dtype=np.float32)
            rows = len(flat) // DIM
            self._vec = flat[: rows * DIM].reshape(rows, DIM)
        owner: list = [None] * rows
        if os.path.exists(self._path("index.jsonl")):
            with open(self._path("index.jsonl"), encoding="utf-8") as fh:
                for line in fh:
                    try:
                        rec = json.loads(line)
                    except ValueError:
                        continue  # a line cut short when the Mac went off
                    if rec["r"] + len(rec["f"]) > rows or rec.get("err"):
                        continue  # its numbers never made it to disk, or it couldn't be read: try again
                    self.photos[rec["k"]] = {"r": rec["r"], "f": rec["f"]}
                    for n in range(len(rec["f"])):
                        owner[rec["r"] + n] = (rec["k"], n)
        self.owner = owner
        try:
            with open(self._path("names.json"), encoding="utf-8") as fh:
                saved = json.load(fh)
            self.named = dict(saved.get("named") or {})
            self.nope = {k: list(v) for k, v in (saved.get("nope") or {}).items()}
        except (OSError, ValueError):
            pass
        try:
            with open(self._path("tags.json"), encoding="utf-8") as fh:
                self.tags = json.load(fh)
        except (OSError, ValueError):
            self.tags = {}

    def _flush(self) -> None:
        """Write what was found since the last time: numbers first, so a line never points at missing rows."""
        if not self.pending_lines:
            return
        with open(self._path("vectors.f32"), "ab") as fh:
            for row in self.pending_rows:
                fh.write(row.astype(self.np.float32).tobytes())
        with open(self._path("index.jsonl"), "a", encoding="utf-8") as fh:
            fh.write("".join(self.pending_lines))
        self.pending_rows, self.pending_lines = [], []

    def _save_names(self) -> None:
        tmp = self._path("names.json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump({"named": self.named, "nope": self.nope}, fh, ensure_ascii=False, indent=1, sort_keys=True)
        os.replace(tmp, self._path("names.json"))

    def _save_tags(self) -> None:
        tmp = self._path("tags.json.tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(self.tags, fh, ensure_ascii=False, sort_keys=True)
        os.replace(tmp, self._path("tags.json"))

    # ---- finding faces
    def _image(self, entry):
        cv2 = self.cv2
        path = self.cached_preview(entry)
        if path and os.path.exists(path):
            img = cv2.imread(path)
        else:
            fd, tmp = tempfile.mkstemp(suffix=".jpg", prefix="life-atlas-face-")
            os.close(fd)
            try:
                img = cv2.imread(tmp) if self.make_preview(entry, tmp, MAX_SIDE) else None
            finally:
                os.remove(tmp)
        if img is None:
            return None
        h, w = img.shape[:2]
        s = MAX_SIDE / max(h, w)
        if s < 1:
            img = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
        return img

    def _detect(self, img):
        """Faces in an image: boxes (as fractions of the image) and their 128 numbers."""
        np = self.np
        h, w = img.shape[:2]
        with self.model_lock:
            self.det.setInputSize((w, h))
            _, found = self.det.detect(img)
            boxes, rows = [], []
            for f in (found if found is not None else []):
                x, y, fw, fh = (float(v) for v in f[:4])
                x0, y0, x1, y1 = max(0.0, x), max(0.0, y), min(float(w), x + fw), min(float(h), y + fh)
                if x1 - x0 < 8 or y1 - y0 < 8:
                    continue
                v = self.rec.feature(self.rec.alignCrop(img, f)).reshape(-1).astype(np.float32)
                v /= max(1e-6, float(np.linalg.norm(v)))
                boxes.append([round(x0 / w, 4), round(y0 / h, 4), round((x1 - x0) / w, 4), round((y1 - y0) / h, 4),
                              round(float(f[14]), 3), round(min(fw, fh))])
                rows.append(v)
        return boxes, rows

    def look_at(self, entry, key: str) -> bool:
        """Find the faces in one photo (if that wasn't done yet). False if the photo couldn't be read."""
        with self.lock:
            if key in self.photos:
                return True
        img = self._image(entry)
        boxes, rows = self._detect(img) if img is not None else ([], [])
        with self.lock:
            if key in self.photos:  # someone else was quicker
                return True
            r = self.rows()
            for n, v in enumerate(rows):
                self.pending_rows.append(v)
                self._new.append(v)
                self.owner.append((key, n))
            self.photos[key] = {"r": r, "f": boxes}
            rec = {"k": key, "r": r, "f": boxes}
            if img is None:
                rec["err"] = 1
            self.pending_lines.append(json.dumps(rec, ensure_ascii=False) + "\n")
        return img is not None

    def run(self, entries_fn, stop: threading.Event | None = None, every: int = 150, log=None) -> None:
        """Look at every photo not looked at yet, newest first. Writes and re-matches every `every` photos."""
        entries = entries_fn()
        keys = self.keys(entries)
        todo, seen = [], set()
        for i in range(len(entries) - 1, -1, -1):
            k = keys[i]
            if k and k not in seen and entries[i][0] in ("file", "zip"):
                seen.add(k)
                if k not in self.photos:
                    todo.append(i)
        self.progress = {"done": len(seen) - len(todo), "total": len(seen), "running": bool(todo)}
        t0 = time.time()
        for n, i in enumerate(todo, 1):
            if stop is not None and stop.is_set():
                break
            self.look_at(entries[i], keys[i])
            self.progress["done"] += 1
            if n % every == 0 or n == len(todo):
                with self.lock:
                    self._flush()
                    if self.named:
                        self._match()
                if log:
                    rate = n / max(1e-6, time.time() - t0)
                    left = (len(todo) - n) / max(rate, 1e-6)
                    log(f"  faces: {self.progress['done']:,} of {self.progress['total']:,} photos "
                        f"({rate:.1f}/s, about {left / 60:.0f} min left)")
        with self.lock:
            self._flush()
        self.progress["running"] = False

    # ---- keys of the current photo index
    def keys(self, entries: list) -> list:
        if self._keys_cache[0] is entries:
            return self._keys_cache[1]
        keys = keys_for([tuple(e) if e and e[0] in ("file", "zip") else None for e in entries])
        self._keys_cache = (entries, keys)
        return keys

    # ---- names and the model
    def _row(self, fid: str):
        key, _, n = fid.rpartition("#")
        p = self.photos.get(key)
        if p is None or not n.isdigit() or int(n) >= len(p["f"]):
            return None
        return p["r"] + int(n)

    def _match(self) -> None:
        """For every face: the nearest person you named, how close, and the runner-up."""
        np = self.np
        names = sorted(set(self.named.values()))
        vec = self.vec
        refs = {nm: [r for fid, x in self.named.items() if x == nm and (r := self._row(fid)) is not None and r < len(vec)]
                for nm in names}
        names = [nm for nm in names if refs[nm]]
        tags: dict[str, set] = {}
        for fid, nm in self.named.items():  # what you named is always on the photo
            key = fid.rpartition("#")[0]
            if key in self.photos:
                tags.setdefault(key, set()).add(nm)
        self.result = None
        if names and len(vec):
            sim = np.stack([(vec @ vec[refs[nm]].T).max(axis=1) for nm in names], axis=1)
            order = np.argsort(-sim, axis=1)
            idx = np.arange(len(sim))
            best_j = order[:, 0]
            best = sim[idx, best_j]
            second = sim[idx, order[:, 1]] if len(names) > 1 else np.full(len(sim), -1.0, np.float32)
            self.result = (names, best_j, best, second)
            for r in np.nonzero(best >= self.sure)[0]:
                own = self.owner[r] if r < len(self.owner) else None
                if own is None:
                    continue
                verdict = self._verdict(int(r), own)
                if verdict and verdict[1] == "model":
                    tags.setdefault(own[0], set()).add(verdict[0])
        new = {k: sorted(v) for k, v in tags.items()}
        if new != self.tags:
            self.tags = new
            self.version += 1
            self._save_tags()

    def _verdict(self, r: int, own: tuple[str, int]):
        """(name, how) for a face: how is "named" (by you), "model" (sure enough to tag) or "maybe" (ask)."""
        fid = f"{own[0]}#{own[1]}"
        if fid in self.named:
            return self.named[fid], "named"
        if self.result is None:
            return None
        names, best_j, best, second = self.result
        if r >= len(best):
            return None  # found after the last match; faces_of matches again first
        nm = names[int(best_j[r])]
        if nm in self.nope.get(fid, ()):
            return None
        b, s = float(best[r]), float(second[r])
        px = self.photos[own[0]]["f"][own[1]][5]
        if b >= self.sure and b - s >= MARGIN and px >= MIN_FACE:
            return nm, "model"
        if b >= self.maybe:
            return nm, "maybe"
        return None

    def set_strictness(self, level: str) -> None:
        """How sure the model has to be before it tags a photo (STRICTNESS); the tags follow right away."""
        if level not in STRICTNESS:
            raise ValueError(level)
        with self.lock:
            if level == self.strictness:
                return
            self.strictness = level
            self.sure, self.maybe = STRICTNESS[level]
            self._match()

    def faces_of(self, key: str) -> list[dict]:
        with self.lock:
            p = self.photos.get(key)
            if p is None:
                return []
            if self.result is not None and p["r"] + len(p["f"]) > len(self.result[2]):
                self._match()  # this photo was looked at just now
            out = []
            for n, f in enumerate(p["f"]):
                v = self._verdict(p["r"] + n, (key, n))
                out.append({"id": f"{key}#{n}", "box": f[:4], "small": f[5] < MIN_FACE,
                            "name": v[0] if v and v[1] != "maybe" else None,
                            "how": v[1] if v and v[1] != "maybe" else None,
                            "maybe": v[0] if v and v[1] == "maybe" else None})
            return out

    def name(self, fid: str, name: str | None, nope: str | None = None) -> None:
        """Name a face (name=None forgets the name), or turn down a suggested name for it."""
        with self.lock:
            self._flush()
            if self._row(fid) is None:
                raise KeyError(fid)
            if nope:
                lst = self.nope.setdefault(fid, [])
                if nope not in lst:
                    lst.append(nope)
                if self.named.get(fid) == nope:
                    del self.named[fid]
            elif name:
                self.named[fid] = name
                if name in self.nope.get(fid, ()):
                    self.nope[fid].remove(name)
            else:
                self.named.pop(fid, None)
            self._save_names()
            self._match()

    def people(self) -> list[str]:
        with self.lock:
            return sorted(set(self.named.values()))


# ---------------------------------------------------------------- run it by hand

def main() -> int:
    why = available()
    if why:
        print(f"Can't look for faces: {why}.", file=sys.stderr)
        return 1
    sys.path.insert(0, ROOT)
    import serve  # its previews (the Swift helper) and its photo index
    from photofolder import ensure_tool
    tool = ensure_tool()
    if not tool:
        print("The Swift helper is needed to read the photos.", file=sys.stderr)
        return 1
    entries = serve.Index().all()
    if not entries:
        print("No photo index yet: run pipeline/build.py first.", file=sys.stderr)
        return 1
    previews = serve.Previews(tool, nice=True)
    faces = Faces(previews.make, serve.cached_large)
    print(f"Looking for faces in {len(entries):,} photos (Ctrl+C stops; it picks up where it stopped)...", file=sys.stderr)
    try:
        faces.run(lambda: entries, log=lambda s: print(s, file=sys.stderr))
    except KeyboardInterrupt:
        with faces.lock:
            faces._flush()
    print(f"{len(faces.photos):,} photos looked at, {faces.rows():,} faces.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
