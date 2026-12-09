"""Read an existing folder of photos (camera dumps, phone backups, a NAS, a Windows Pictures folder...).

Dates and GPS come from the EXIF data inside each JPG/HEIC/RAW file: with Pillow on any computer, or with the
small Swift helper in tools/ on a Mac that has Apple's developer tools (see imaging.py). Nothing is modified.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from datetime import datetime, timedelta, timezone

import imaging
from takeout import Photo, clean_geo

_EXIF_DATE = re.compile(r"(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})")
_OFFSET = re.compile(r"([+-])(\d{2}):?(\d{2})")


def ensure_tool() -> str | None:
    """The Swift helper on a Mac with Apple's developer tools, else None (Pillow does the work then)."""
    return imaging.swift_tool()


def can_read_folders() -> str | None:
    """None when photo folders can be read here, else why not."""
    if imaging.swift_tool(quiet=True) or imaging.pillow():
        return None
    return "Pillow isn't installed (run the start script again, or: pip install -r requirements.txt)"


def parse_exif_time(taken: str | None, offset: str | None):
    """(utc_ts, local_date) from EXIF DateTimeOriginal (+ OffsetTimeOriginal)."""
    m = _EXIF_DATE.search(taken or "")
    if not m:
        return None
    try:
        local = datetime(*map(int, m.groups()))
    except ValueError:
        return None
    o = _OFFSET.fullmatch((offset or "").strip())
    if o:
        sign = 1 if o.group(1) == "+" else -1
        tz = timezone(sign * timedelta(hours=int(o.group(2)), minutes=int(o.group(3))))
        ts = int(local.replace(tzinfo=tz).timestamp())
    else:
        ts = int(local.replace(tzinfo=timezone.utc).timestamp())  # approximate; local date is exact
    return ts, local.date().isoformat()


def _records(folder: str, tool: str | None):
    """One record per image file: from the Swift helper, or from Pillow."""
    if not tool:
        yield from imaging.scan(folder)
        return
    proc = subprocess.Popen([tool, "scan", folder], stdout=subprocess.PIPE, text=True, encoding="utf-8",
                            errors="replace")
    assert proc.stdout is not None
    for line in proc.stdout:
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if not imaging.skipped_path(rec.get("path", "")):  # NAS thumbnail folders (@eaDir) and the like
            yield rec
    proc.wait()


def load_folder(folder: str, tool: str | None = None) -> tuple[list[Photo], dict]:
    stats = {"files": 0, "noDate": 0}
    photos: list[Photo] = []
    for rec in _records(folder, tool):
        stats["files"] += 1
        if stats["files"] % 5000 == 0:
            print(f"  scanned {stats['files']:,} files...", file=sys.stderr)
        when = parse_exif_time(rec.get("taken"), rec.get("offset"))
        if when is None:
            stats["noDate"] += 1  # screenshots, edits, scans: no capture date to place them in time
            continue
        geo = clean_geo(rec.get("lat"), rec.get("lon"), rec.get("alt")) if "lat" in rec else None
        lat, lon, alt = geo if geo else (None, None, None)
        photos.append(Photo(ts=when[0], title=rec.get("title", ""), lat=lat, lon=lon, alt=alt,
                            src=("file", rec["path"]), local_date=when[1]))
    photos.sort(key=lambda p: p.ts)
    stats["photos"] = len(photos)
    stats["geotagged"] = sum(1 for p in photos if p.lat is not None)
    return photos, stats


def merge_sources(sources: list[list[Photo]]) -> tuple[list[Photo], int]:
    """Combine Takeout and folder photos, dropping the same picture seen twice
    (same file name, taken within 15 hours: timezone handling differs per source)."""
    by_title: dict[str, list[tuple[int, Photo]]] = {}
    out: list[Photo] = []
    dupes = 0
    for n, photos in enumerate(sources):
        for p in photos:
            twins = by_title.setdefault(p.title.lower(), [])
            # Only across sources: within one, same-named photos are different pictures
            # (Takeout keeps them apart as "IMG_1234.JPG" and "IMG_1234(1).JPG").
            twin = next((q for m, q in twins if m != n and abs(q.ts - p.ts) <= 15 * 3600), None)
            if twin is None:
                twins.append((n, p))
                out.append(p)
                continue
            dupes += 1
            if twin.lat is None and p.lat is not None:
                twin.lat, twin.lon, twin.alt = p.lat, p.lon, p.alt
            if twin.src is None:
                twin.src = p.src
            if twin.local_date is None and p.local_date is not None:
                twin.local_date = p.local_date
            for name in p.people:
                if name not in twin.people:
                    twin.people.append(name)
    out.sort(key=lambda p: p.ts)
    return out, dupes
