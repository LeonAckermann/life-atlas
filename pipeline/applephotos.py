"""Read an Apple Photos library (the "Photos Library.photoslibrary" package on a Mac).

Everything comes from the library's own database, database/Photos.sqlite: when
each photo was taken and in which time zone, where (including locations you set
in Photos), and the names you gave people in the People album, which a plain
export to a folder loses. Pictures are only pointed to: the original inside the
library or, when iCloud's "Optimize Mac Storage" left just a preview on this Mac,
the largest preview.

Apple doesn't document the database and it changes between macOS versions (the
asset table is ZGENERICASSET on macOS 10.15 and ZASSET later; faces link to photos
and people through other columns from macOS 13 on), so tables and columns are
looked up each time. The database is copied to a temporary folder and read there:
Photos may be running, and the library is never written to or locked.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
import sys
import tempfile
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from takeout import IMAGE_EXTS, VIDEO_EXTS, Photo, clean_geo, is_image

DEFAULT_LIBRARY = "~/Pictures/Photos Library.photoslibrary"
CORE_DATA_EPOCH = datetime(2001, 1, 1, tzinfo=timezone.utc)  # Photos counts seconds from here
NO_LOCATION = -180.0  # Photos stores -180, -180 for "no location"
MAX_TZ_OFFSET = 15 * 3600

FULL_DISK_ACCESS = (
    "macOS didn't allow reading {path}. Photos libraries are protected: give the app you run this in "
    "(Terminal, iTerm, ...) Full Disk Access in System Settings › Privacy & Security › Full Disk Access, "
    "then quit and reopen that app and run the build again.")


class LibraryError(Exception):
    """The library can't be read; the message says why and what to do."""


def _locate(library: str) -> tuple[str, str]:
    """(library folder, path of its Photos.sqlite), or LibraryError."""
    root = os.path.abspath(os.path.expanduser(library))
    if os.path.basename(root) == "Photos.sqlite":  # the database itself was given
        root = os.path.dirname(os.path.dirname(root))
    db = os.path.join(root, "database", "Photos.sqlite")
    try:
        os.stat(root)
    except PermissionError:
        raise LibraryError(FULL_DISK_ACCESS.format(path=root)) from None
    except FileNotFoundError:
        raise LibraryError(f"No Photos library at {root}. Photos shows where yours is under Photos › Settings › "
                           "General (Library Location); pass that path to --apple-photos.") from None
    try:
        with open(db, "rb"):
            pass
    except PermissionError:
        raise LibraryError(FULL_DISK_ACCESS.format(path=root)) from None
    except FileNotFoundError:
        if os.path.exists(os.path.join(root, "database", "photos.db")):
            raise LibraryError(f"{root} was made by Photos on macOS 10.14 or older, which this importer can't read. "
                               "Open it once in Photos on a newer macOS to upgrade it, or export the photos to a "
                               "folder and use --photos.") from None
        raise LibraryError(f"{root} is not a Photos library (it has no database/Photos.sqlite).") from None
    except OSError as e:
        raise LibraryError(f"Couldn't open {db}: {e}") from None
    return root, db


def _signature(db: str) -> tuple:
    out = []
    for path in (db, db + "-wal"):
        try:
            st = os.stat(path)
            out.append((st.st_size, st.st_mtime_ns))
        except FileNotFoundError:
            out.append(None)
    return tuple(out)


def _copy_database(db: str, tmp: str) -> str:
    """Copy Photos.sqlite and its write-ahead log (recent changes Photos hasn't merged yet) into tmp.

    The -shm index is left out on purpose: SQLite rebuilds it from the log, and a copy
    taken while Photos writes could be out of step with it. Copied again if Photos
    changed the files meanwhile."""
    copy = os.path.join(tmp, "Photos.sqlite")
    size = os.path.getsize(db) + (os.path.getsize(db + "-wal") if os.path.exists(db + "-wal") else 0)
    if size > 200_000_000:
        print(f"  copying the Photos database ({size / 1e6:,.0f} MB)...", file=sys.stderr)
    for _attempt in range(3):
        before = _signature(db)
        shutil.copyfile(db, copy)
        if os.path.exists(db + "-wal"):
            shutil.copyfile(db + "-wal", copy + "-wal")
        elif os.path.exists(copy + "-wal"):
            os.remove(copy + "-wal")
        if _signature(db) == before:
            break
    return copy


def _schema(con: sqlite3.Connection) -> dict[str, set[str]]:
    """Columns of every table, all upper case."""
    tables = {}
    for (name,) in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall():
        quoted = name.replace('"', '""')
        tables[name.upper()] = {row[1].upper() for row in con.execute(f'PRAGMA table_info("{quoted}")')}
    return tables


def _first(columns: set[str], *names: str) -> str | None:
    return next((n for n in names if n in columns), None)


def _named_people(con: sqlite3.Connection, tables: dict[str, set[str]]) -> dict[int, list[str]] | None:
    """Names from the People album per asset Z_PK (unnamed face groups left out).
    None when the library has no face tables this code understands."""
    faces, persons = tables.get("ZDETECTEDFACE"), tables.get("ZPERSON")
    if not faces or not persons:
        return None
    asset_fk = _first(faces, "ZASSETFORFACE", "ZASSET")      # ZASSETFORFACE from macOS 13 on
    person_fk = _first(faces, "ZPERSONFORFACE", "ZPERSON")   # ZPERSONFORFACE from macOS 13 on
    name_cols = [c for c in ("ZFULLNAME", "ZDISPLAYNAME") if c in persons]
    if not asset_fk or not person_fk or not name_cols:
        return None
    merged = "ZMERGETARGETPERSON" if "ZMERGETARGETPERSON" in persons else "NULL"
    names: dict[int, str | None] = {}
    into: dict[int, int | None] = {}
    for pk, *values, target in con.execute(f"SELECT Z_PK, {', '.join(name_cols)}, {merged} FROM ZPERSON"):
        names[pk] = next((v.strip() for v in values if isinstance(v, str) and v.strip()), None)
        into[pk] = target

    def name_of(pk: int) -> str | None:
        # A person merged into another one in Photos keeps a row pointing at the one that stayed.
        own, seen = names.get(pk), {pk}
        while into.get(pk) in names and into[pk] not in seen:
            pk = into[pk]
            seen.add(pk)
        return names.get(pk) or own

    out: dict[int, list[str]] = defaultdict(list)
    for asset, person in con.execute(f"SELECT {asset_fk}, {person_fk} FROM ZDETECTEDFACE "
                                     f"WHERE {asset_fk} IS NOT NULL AND {person_fk} IS NOT NULL ORDER BY Z_PK"):
        name = name_of(person)
        if name and name not in out[asset]:
            out[asset].append(name)
    return out


def _read_assets(con: sqlite3.Connection, tables: dict[str, set[str]]) -> list[sqlite3.Row]:
    asset = _first(set(tables), "ZASSET", "ZGENERICASSET")
    if asset is None or not {"Z_PK", "ZDATECREATED"} <= tables[asset]:
        raise LibraryError("This Photos database has no asset table with capture dates (ZASSET or ZGENERICASSET "
                           "with ZDATECREATED): the library is from a macOS version this importer doesn't know.")
    a = tables[asset]
    attrs = tables.get("ZADDITIONALASSETATTRIBUTES", set())
    extended = tables.get("ZEXTENDEDATTRIBUTES", set())
    joins = []
    if "ZASSET" in attrs:
        joins.append("LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.ZASSET = a.Z_PK")
    elif attrs and "ZADDITIONALATTRIBUTES" in a:
        joins.append("LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.Z_PK = a.ZADDITIONALATTRIBUTES")
    else:
        attrs = set()
    if "ZASSET" not in extended:
        extended = set()
    # Altitude isn't stored in most versions; use a column for it wherever one exists.
    alt = next((f"{alias}.{c}" for alias, cols in (("a", a), ("aa", attrs), ("ea", extended))
                for c in ("ZALTITUDE", "ZGPSALTITUDE") if c in cols), None)
    if alt and alt.startswith("ea."):
        joins.append("LEFT JOIN ZEXTENDEDATTRIBUTES ea ON ea.ZASSET = a.Z_PK")

    def col(alias: str, cols: set[str], name: str, label: str) -> str:
        return f"{alias}.{name} AS {label}" if name in cols else f"NULL AS {label}"

    fields = [
        "a.Z_PK AS pk", "a.ZDATECREATED AS created",
        col("a", a, "ZUUID", "uuid"), col("a", a, "ZLATITUDE", "lat"), col("a", a, "ZLONGITUDE", "lon"),
        f"{alt} AS alt" if alt else "NULL AS alt",
        col("a", a, "ZDIRECTORY", "directory"), col("a", a, "ZFILENAME", "filename"),
        col("a", a, "ZKIND", "kind"),                    # 0 photo, 1 video
        col("a", a, "ZTRASHEDSTATE", "trashed"), col("a", a, "ZHIDDEN", "hidden"),
        col("a", a, "ZAVALANCHEUUID", "burst"),          # set on every frame of a burst
        col("a", a, "ZVISIBILITYSTATE", "visibility"),   # 0 shown, 2 burst frames you didn't keep
        col("a", a, "ZCLOUDBATCHPUBLISHDATE", "shared"),  # set on photos in shared albums
        col("aa", attrs, "ZORIGINALFILENAME", "original_name"),
        col("aa", attrs, "ZTIMEZONEOFFSET", "tz_offset"),  # seconds east of UTC
    ]
    sql = f"SELECT {', '.join(fields)} FROM {asset} a {' '.join(joins)} ORDER BY a.Z_PK"
    con.row_factory = sqlite3.Row
    return con.execute(sql).fetchall()


def _original(root: str, directory: str | None, filename: str | None) -> str | None:
    """The original file, if it is on this Mac."""
    if not filename:
        return None
    if directory and directory.startswith("/"):  # a "referenced" file kept outside the library
        candidates = [os.path.join(directory, filename)]
    else:  # originals/ from macOS 10.15 on, Masters/ before
        candidates = [os.path.join(root, top, directory or "", filename) for top in ("originals", "Masters")]
    return next((c for c in candidates if os.path.isfile(c)), None)


class _Previews:
    """The largest preview Photos keeps of a photo in resources/derivatives, by asset UUID.
    Each folder there is listed once (they can hold many thousands of files)."""

    def __init__(self, root: str):
        self.base = os.path.join(root, "resources", "derivatives")
        self.folders: dict[str, dict[str, list[tuple[int, str]]]] = {}

    def _scan(self, folder: str) -> dict[str, list[tuple[int, str]]]:
        found: dict[str, list[tuple[int, str]]] = defaultdict(list)
        try:
            with os.scandir(folder) as it:
                for entry in it:
                    stem, ext = os.path.splitext(entry.name)
                    if ext.lower() in IMAGE_EXTS and entry.is_file():  # skips .THM and video previews
                        found[stem.split("_", 1)[0].upper()].append((entry.stat().st_size, entry.path))
        except OSError:
            pass
        return found

    def largest(self, uuid: str | None) -> str | None:
        if not uuid:
            return None
        uuid = uuid.upper()
        best = None
        for folder in (os.path.join(self.base, uuid[0]), os.path.join(self.base, "masters", uuid[0])):
            if folder not in self.folders:
                self.folders[folder] = self._scan(folder)
            for size_path in self.folders[folder].get(uuid, ()):
                best = max(best, size_path) if best else size_path  # largest; ties by path
        return best[1] if best else None


def load_apple_photos(library: str) -> tuple[list[Photo], dict]:
    """Photos in an Apple Photos library, sorted by time, and counts like load_folder's.

    Left out: the trash, hidden photos, videos, burst frames you didn't keep and photos in
    shared albums (other people's, or copies of your own). Photos whose original is only in
    iCloud are kept, with the largest local preview as the picture, or none."""
    root, db = _locate(library)
    with tempfile.TemporaryDirectory(prefix="life-atlas-photos-") as tmp:
        try:
            copy = _copy_database(db, tmp)
        except PermissionError:
            raise LibraryError(FULL_DISK_ACCESS.format(path=root)) from None
        except OSError as e:
            raise LibraryError(f"Couldn't copy {db}: {e}") from None
        con = sqlite3.connect(copy)
        try:
            tables = _schema(con)
            people = _named_people(con, tables)
            rows = _read_assets(con, tables)
        except sqlite3.DatabaseError as e:
            raise LibraryError(f"Couldn't read {db}: {e}") from None
        finally:
            con.close()
    if people is None:
        print("  ! No face tables found in this library, so names from the People album are missing.",
              file=sys.stderr)
        people = {}

    stats = {"assets": len(rows), "trashed": 0, "hidden": 0, "videos": 0, "burstFrames": 0, "sharedAlbums": 0,
             "noDate": 0, "notLocal": 0, "previews": 0}
    previews = _Previews(root)
    photos: list[Photo] = []
    for r in rows:
        filename = r["filename"]
        if r["trashed"]:
            stats["trashed"] += 1
            continue
        if r["hidden"]:
            stats["hidden"] += 1
            continue
        kind = r["kind"]
        if (kind is not None and kind != 0) or (kind is None and filename
                                               and os.path.splitext(filename)[1].lower() in VIDEO_EXTS):
            stats["videos"] += 1
            continue
        if r["burst"] and r["visibility"]:
            stats["burstFrames"] += 1
            continue
        if r["shared"] is not None:
            stats["sharedAlbums"] += 1
            continue
        try:
            when = CORE_DATA_EPOCH + timedelta(seconds=float(r["created"]))
        except (TypeError, ValueError, OverflowError):
            stats["noDate"] += 1
            continue
        local_date = None
        offset = r["tz_offset"]
        if isinstance(offset, (int, float)) and abs(offset) <= MAX_TZ_OFFSET:
            local_date = (when + timedelta(seconds=offset)).date().isoformat()

        lat, lon = r["lat"], r["lon"]
        geo = None if lat == NO_LOCATION and lon == NO_LOCATION else clean_geo(lat, lon, r["alt"])
        lat, lon, alt = geo if geo else (None, None, None)

        path = _original(root, r["directory"], filename)
        if path is None:
            stats["notLocal"] += 1
            uuid = r["uuid"] or (os.path.splitext(filename)[0] if filename else None)
            path = previews.largest(uuid)
            if path:
                stats["previews"] += 1
        photos.append(Photo(ts=int(round(when.timestamp())), title=r["original_name"] or filename or "",
                            lat=lat, lon=lon, alt=alt, people=list(people.get(r["pk"], [])),
                            src=("file", path) if path else None, local_date=local_date))

    photos.sort(key=lambda p: p.ts)
    stats["photos"] = len(photos)
    stats["geotagged"] = sum(1 for p in photos if p.lat is not None)
    stats["withPeople"] = sum(1 for p in photos if p.people)
    stats["withImage"] = sum(1 for p in photos if is_image(p.src))
    return photos, stats
