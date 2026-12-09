"""Read photo metadata from a Google Takeout export.

Works on an extracted folder, on the .zip files Takeout hands you, or on .tgz
archives. Only the small JSON sidecar files are parsed; photos and videos are
only listed (so activity labeling can find them later), never unpacked.

Takeout folder names are localized ("Google Photos/Photos from 2021",
"Google Fotos/Fotos von 2021", ...) and sidecar names vary
("IMG_1.jpg.json", "IMG_1.jpg.supplemental-metadata.json", truncated
variants), so files are recognized by their content, not their names.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tarfile
import zipfile
from collections import defaultdict
from dataclasses import dataclass, field

PLANE_ALTITUDE_M = 6000  # above this a photo was taken from a plane window

# Folder names Google uses for deleted items in various languages.
TRASH_DIRS = {"trash", "bin", "papierkorb", "corbeille", "papelera", "cestino", "prullenbak", "lixeira"}
IMAGE_EXTS = {".jpg", ".jpeg", ".heic", ".heif", ".png", ".webp", ".tif", ".tiff",
              ".dng", ".cr2", ".cr3", ".nef", ".arw", ".raf", ".orf", ".rw2"}
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".3gp", ".avi", ".mkv", ".mts"}


@dataclass
class Photo:
    ts: int                      # UTC epoch seconds (approximate when only local time is known)
    title: str
    lat: float | None
    lon: float | None
    alt: float | None
    people: list[str] = field(default_factory=list)
    src: tuple | None = None     # ("file", path) or ("zip", archive, member): where the image is
    local_date: str | None = None  # set when the camera only stored local time
    # Filled in by the pipeline.
    place: int | None = None
    date: str | None = None      # local calendar date, YYYY-MM-DD


def is_image(src: tuple | None) -> bool:
    return bool(src) and os.path.splitext(src[-1])[1].lower() in IMAGE_EXTS


def clean_geo(lat, lon, alt):
    """Validated (lat, lon, alt) or None."""
    try:
        lat, lon = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if (lat == 0 and lon == 0) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None  # Takeout writes 0,0 when there is no location
    try:
        alt = float(alt) if alt is not None else None
    except (TypeError, ValueError):
        alt = None
    if alt == 0:
        alt = None  # 0.0 almost always means "unknown"
    if alt is not None and alt > PLANE_ALTITUDE_M:
        return None  # the spot below a plane isn't a place you visited
    return lat, lon, alt


def _in_trash(path: str) -> bool:
    parts = path.replace("\\", "/").lower().split("/")
    return any(p in TRASH_DIRS for p in parts[:-1])


def iter_entries(path: str):
    """Yield (kind, container, member, blob) for sidecars ("json", with bytes)
    and media files ("media", blob None) in a folder, zip or tar archive.

    container is ("dir", None), ("zip", path) or ("tar", path); member is the
    full path for folders, the archive member name otherwise.
    """
    lower = path.lower()
    if os.path.isdir(path):
        for root, _dirs, files in os.walk(path):
            for f in files:
                full = os.path.join(root, f)
                if _in_trash(full):
                    continue
                ext = os.path.splitext(f)[1].lower()
                if ext == ".json":
                    try:
                        with open(full, "rb") as fh:
                            yield "json", ("dir", None), full, fh.read()
                    except OSError:
                        continue
                elif ext in IMAGE_EXTS or ext in VIDEO_EXTS:
                    yield "media", ("dir", None), full, None
    elif lower.endswith(".zip") and zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                name = info.filename
                if info.is_dir() or _in_trash(name):
                    continue
                ext = os.path.splitext(name)[1].lower()
                if ext == ".json":
                    yield "json", ("zip", path), name, zf.read(info)
                elif ext in IMAGE_EXTS or ext in VIDEO_EXTS:
                    yield "media", ("zip", path), name, None
    elif lower.endswith((".tgz", ".tar.gz", ".tar")):
        # Streaming mode reads members in order without seeking; bytes stay in memory.
        # Media inside a tgz can't be fetched later without re-reading it all, so
        # photos from .tgz exports are not labeled.
        with tarfile.open(path, "r|*") as tf:
            for member in tf:
                if member.isfile() and member.name.lower().endswith(".json") and not _in_trash(member.name):
                    fh = tf.extractfile(member)
                    if fh is not None:
                        yield "json", ("tar", path), member.name, fh.read()
    else:
        raise ValueError(f"Not a folder, .zip or .tgz: {path}")


def parse_sidecar(blob: bytes) -> Photo | None:
    """Turn one sidecar JSON into a Photo, or None if it isn't a photo sidecar."""
    try:
        meta = json.loads(blob)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(meta, dict):
        return None
    taken = meta.get("photoTakenTime")
    if not isinstance(taken, dict):
        return None  # album metadata.json, print orders, comments, ...
    try:
        ts = int(taken.get("timestamp"))
    except (TypeError, ValueError):
        return None
    if ts <= 0:
        return None

    geo = None
    for key in ("geoData", "geoDataExif"):
        g = meta.get(key)
        if isinstance(g, dict):
            geo = clean_geo(g.get("latitude"), g.get("longitude"), g.get("altitude"))
            if geo:
                break
    lat, lon, alt = geo if geo else (None, None, None)

    people: list[str] = []
    for key in ("people", "person"):  # some exports use the singular
        for p in meta.get(key) or []:
            name = p.get("name") if isinstance(p, dict) else None
            if isinstance(name, str) and name.strip() and name.strip() not in people:
                people.append(name.strip())

    return Photo(ts=ts, title=str(meta.get("title", "")), lat=lat, lon=lon, alt=alt, people=people)


# The top folder of each part: "Takeout", "Takeout 2", ... or, when each zip was unpacked into a folder
# of its own name without the "Takeout" level, "takeout-20261206T183000Z-1-001" (older: "...Z-001").
_TAKEOUT_DIR = re.compile(r"Takeout( \d+)?|(?i:takeout-\d{8}T\d{6}Z(-\d+)?-\d{3})( \d+)?")


def _export_folder(member: str) -> str:
    """The folder inside the export, e.g. "Google Photos/Photos from 2019". It is the same in
    every part of a split export: in each zip, and in extracted "Takeout", "Takeout 2", ... or
    "takeout-...-001", "takeout-...-002", ... folders."""
    parts = os.path.dirname(member).replace("\\", "/").split("/")
    for i in range(len(parts) - 1, -1, -1):
        if _TAKEOUT_DIR.fullmatch(parts[i]):
            return "/".join(parts[i + 1:])
    return "/".join(parts)


# A second photo with the same name in a folder is saved as "IMG_1234(1).JPG", but its sidecar keeps
# the title "IMG_1234.JPG" and carries the number in its own name: "IMG_1234.JPG.supplemental-metadata(1).json"
# (older exports: "IMG_1234(1).JPG.json" or "IMG_1234.JPG(1).json").
_COPY = re.compile(r"\((\d+)\)(?:\.[^.()/]+)?\.json$", re.I)


def _copy_number(member: str) -> str | None:
    m = _COPY.search(os.path.basename(member))
    return m[1] if m else None


def _match_media(title: str, names: dict, copy: str | None = None):
    """Find the media file a sidecar describes, in the same folder."""
    t = title.lower()
    stem, ext = os.path.splitext(t)
    if copy and not stem.endswith(f"({copy})"):
        # Never fall back to the plain name here: that is a different photo.
        return names.get(f"{stem}({copy}){ext}")
    for name in (t, f"{stem}-edited{ext}"):  # sometimes only the edited copy is exported
        if name in names:
            return names[name]
    # Takeout truncates long file names (to ~47 characters).
    for name, member in names.items():
        nstem, next_ = os.path.splitext(name)
        if next_ == ext and len(nstem) >= 20 and stem.startswith(nstem):
            return member
    return None


_PART = re.compile(r"^(takeout-.+)-(\d{3})(\.zip|\.tgz)$", re.I)


def missing_parts(paths: list[str]) -> list[str]:
    """Parts missing between the numbered Takeout archives given (001 up to the highest one).
    A missing last part can't be seen from the names: compare with the list on takeout.google.com."""
    groups: dict[tuple[str, str], set[int]] = defaultdict(set)
    for path in paths:
        m = _PART.match(os.path.basename(path))
        if m:
            groups[(m[1], m[3])].add(int(m[2]))
    return [f"{prefix}-{n:03d}{ext}" for (prefix, ext), nums in sorted(groups.items())
            for n in range(1, max(nums)) if n not in nums]


def load_photos(paths: list[str]) -> tuple[list[Photo], dict]:
    """Read all sidecars from the given paths, de-duplicated and sorted by time.

    The same photo appears once per album it is in (plus its year folder), so
    entries are merged on (title, timestamp).
    """
    seen: dict[tuple[str, int], Photo] = {}
    where: dict[tuple[str, int], list[tuple]] = defaultdict(list)  # (export folder, copy number) of each sidecar
    # Media by export folder across all parts: Google splits big exports into several
    # zips, and a photo's sidecar and its image file can end up in different ones.
    media: dict[str, dict[str, tuple]] = defaultdict(dict)
    stats = {"jsonFiles": 0, "sidecars": 0, "duplicates": 0}
    for path in paths:
        for kind, container, member, blob in iter_entries(path):
            folder = _export_folder(member)
            if kind == "media":
                media[folder][os.path.basename(member).lower()] = (container, member)
                continue
            stats["jsonFiles"] += 1
            if stats["jsonFiles"] % 10000 == 0:
                print(f"  read {stats['jsonFiles']:,} JSON files...", file=sys.stderr)
            photo = parse_sidecar(blob)
            if photo is None:
                continue
            stats["sidecars"] += 1
            key = (photo.title, photo.ts)
            spot = (folder, _copy_number(member))
            if spot not in where[key]:
                where[key].append(spot)
            prev = seen.get(key)
            if prev is None:
                seen[key] = photo
                continue
            stats["duplicates"] += 1
            if prev.lat is None and photo.lat is not None:
                prev.lat, prev.lon, prev.alt = photo.lat, photo.lon, photo.alt
            for name in photo.people:
                if name not in prev.people:
                    prev.people.append(name)

    for key, photo in seen.items():
        for folder, copy in where[key]:
            found = _match_media(photo.title, media.get(folder, {}), copy)
            if found is not None:
                container, member = found
                photo.src = ("file", member) if container[0] == "dir" else ("zip", container[1], member)
                break

    # Unpaired files on either side: a few are normal, many mean parts of the export are missing.
    claimed = {p.src[-1] for p in seen.values() if p.src}
    stats["noImageFile"] = sum(1 for p in seen.values() if p.src is None
                               and os.path.splitext(p.title.lower())[1] in IMAGE_EXTS)
    stats["orphanImages"] = sum(1 for names in media.values() for name, (_, member) in names.items()
                                if os.path.splitext(name)[1] in IMAGE_EXTS and "-edited" not in name
                                and member not in claimed)

    photos = sorted(seen.values(), key=lambda p: p.ts)
    stats["photos"] = len(photos)
    stats["geotagged"] = sum(1 for p in photos if p.lat is not None)
    stats["withPeople"] = sum(1 for p in photos if p.people)
    stats["withImage"] = sum(1 for p in photos if is_image(p.src))
    return photos, stats
