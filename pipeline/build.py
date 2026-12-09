#!/usr/bin/env python3
"""Build the Life Atlas data file from Google Takeout, Apple Photos and/or folders of photos.

    python3 pipeline/build.py ~/Downloads/takeout-*.zip            # Google Photos export
    python3 pipeline/build.py --apple-photos                        # your Apple Photos library, with People names
    python3 pipeline/build.py --photos ~/Pictures/Camera            # any folder of JPG/HEIC files
    python3 pipeline/build.py takeout-*.zip --photos ~/NAS/Photos --labels

--labels recognizes activities from photo content on this computer (Apple Vision on a Mac with the developer
tools, MobileNet everywhere else), and makes photos searchable by what is in them ("dog", "beach").
--labels-per-day 0 labels every photo instead of a few per day (slower, once).
Put --apple-photos after any Takeout paths (or write --apple-photos=LIBRARY), so it doesn't take one as the library.
Writes web/data.js. Everything runs locally; nothing is uploaded anywhere.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from analyze import assign_dates, build_story  # noqa: E402
from photofolder import can_read_folders, ensure_tool, load_folder, merge_sources  # noqa: E402
from applephotos import DEFAULT_LIBRARY, LibraryError, load_apple_photos  # noqa: E402
from photoindex import photo_activities, photo_contents, write_photo_index  # noqa: E402
from places import Gazetteer, cluster_places, merge_places, name_places, resolve_place  # noqa: E402
from takeout import is_image, load_photos, missing_parts  # noqa: E402


def warn_missing_parts(paths: list[str], st: dict) -> None:
    gone = missing_parts(paths)
    if gone:
        print(f"  ! Missing from the export: {', '.join(gone)}. Download "
              f"{'them' if len(gone) > 1 else 'it'} from takeout.google.com (Manage exports) and build again.",
              file=sys.stderr)
    odd = st["noImageFile"] + st["orphanImages"]
    if (st["withImage"] or st["orphanImages"]) and odd >= max(20, 0.05 * st["photos"]):
        print(f"  ! {st['noImageFile']:,} photos have an info file but no picture, and {st['orphanImages']:,} "
              "pictures have no info file. Parts of the export are probably missing: check that you have "
              "every file listed for this export under Manage exports on takeout.google.com.", file=sys.stderr)


TUNING = {"radius_km": 20.0, "move_cost": 15.0, "min_home_days": 15, "max_trip_gap": 2}


def me_name(overrides: dict) -> str | None:
    """Settings > People > "This is me", after renames (the page leaves you out of its people lists)."""
    me = overrides.get("me")
    if not isinstance(me, str) or not me:
        return None
    aliases, seen = overrides.get("rename_people") or {}, set()
    while me in aliases and me not in seen:
        seen.add(me)
        me = aliases[me]
    return me


def rename_people(photos, aliases: dict) -> None:
    """Merge face groups that are one person ({"Mama": "Mom"}); chains like A -> B -> C are followed."""
    def final(name):
        seen = set()
        while name in aliases and name not in seen:
            seen.add(name)
            name = aliases[name]
        return name
    for p in photos:
        if p.people:
            p.people = list(dict.fromkeys(final(n) for n in p.people))


SCREENSHOT_WORDS = ("screenshot", "screen shot", "bildschirmfoto", "capture d", "schermafbeelding", "captura de pantalla")
DOC_LABELS = {"document", "screenshot", "whiteboard", "handwriting", "receipt"}  # on-device labels that mean "not a scene"


def filter_photos(photos, overrides: dict) -> tuple[list, dict]:
    """Settings > Photos: leave out screenshots, documents, photos dated before a day, and photos you hid one by one
    ("hide_photos": file name and size, the same key the face finder uses). Returns the photos kept and counts."""
    opt = overrides.get("photos") or {}
    before = opt.get("before") if isinstance(opt.get("before"), str) else None
    hidden = set(overrides.get("hide_photos") or [])
    left = {"screenshots": 0, "documents": 0, "before": 0, "hidden": 0}
    if not (opt.get("screenshots") or opt.get("documents") or before or hidden):
        return photos, left
    keys = None
    if hidden:
        from faces import keys_for
        keys = keys_for([p.src for p in photos])
    labels, photo_key = {}, None
    if opt.get("documents"):
        from labels import _load_cache, photo_key
        labels = _load_cache()

    def is_doc(found) -> bool:
        # the top label, or one Vision is sure about (labels exist for a sample of photos per day)
        return bool(found) and (found[0][0] in DOC_LABELS or any(lb[0] in DOC_LABELS and lb[1] >= 0.7 for lb in found))

    kept = []
    for i, p in enumerate(photos):
        name = (p.title or (p.src[-1] if p.src else "")).lower()
        day = p.local_date or datetime.fromtimestamp(p.ts, timezone.utc).date().isoformat()
        if before and day < before:
            left["before"] += 1
        elif keys is not None and keys[i] in hidden:
            left["hidden"] += 1
        elif opt.get("screenshots") and (name.endswith(".png") or any(w in name for w in SCREENSHOT_WORDS)):
            left["screenshots"] += 1
        elif photo_key and p.src and is_doc(labels.get(photo_key(p))):
            left["documents"] += 1
        else:
            kept.append(p)
    return kept, left


def resolve_homes(entries, places, radius_km, what) -> tuple[list[tuple], list[str]]:
    """overrides "homes" / "not_home" entries -> (place index, start, end), plus notes on what didn't match."""
    out, notes = [], []
    for e in entries or []:
        if not isinstance(e, dict):
            continue
        i = resolve_place(places, e, radius_km)
        if i is None:
            notes.append(f"{what}: no place matches {e.get('place')!r}")
            continue
        start, end = e.get("from") or None, e.get("to") or None
        if what == "homes" and not (start and end):
            notes.append(f"homes: {e.get('place')!r} needs both from and to")
            continue
        out.append((i, start, end))
    return out, notes


def save_build_args(args, explicit: set, path: str) -> None:
    """Remember how this build was run, so the chat panel can run it again after a correction."""
    ab = lambda p: os.path.abspath(os.path.expanduser(p))  # noqa: E731
    argv = [ab(p) for p in args.takeout]
    for folder in args.photos:
        argv += ["--photos", ab(folder)]
    for library in args.apple_photos:
        argv.append(f"--apple-photos={ab(library)}")
    if args.labels:
        argv.append("--labels")
    if args.labels_per_day != 4:
        argv += ["--labels-per-day", str(args.labels_per_day)]
    if args.day_labels:
        argv += ["--day-labels", ab(args.day_labels)]
    for key in sorted(explicit):
        argv += ["--" + key.replace("_", "-"), str(getattr(args, key))]
    if args.demo:
        argv.append("--demo")
    argv += ["--out", ab(args.out), "--photos-out", ab(args.photos_out), "--index-out", ab(args.index_out),
             "--geonames", ab(args.geonames), "--overrides", ab(args.overrides)]
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"argv": argv, "cwd": os.getcwd(), "when": datetime.now(timezone.utc).isoformat(timespec="seconds")},
                  fh, ensure_ascii=False, indent=1)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("takeout", nargs="*", help="Takeout folder(s), .zip or .tgz files")
    ap.add_argument("--photos", action="append", default=[], metavar="FOLDER",
                    help="a folder of photos to read EXIF dates/GPS from (repeatable)")
    ap.add_argument("--labels", action="store_true", help="label activities from photo content (on-device)")
    ap.add_argument("--apple-photos", action="append", nargs="?", const=DEFAULT_LIBRARY, default=[], metavar="LIBRARY",
                    help=f"an Apple Photos library, with the names from its People album (default {DEFAULT_LIBRARY}; "
                         "repeatable; needs Full Disk Access for the terminal)")
    ap.add_argument("--labels-per-day", type=int, default=4, help="photos per day to label (default 4; 0: every photo)")
    ap.add_argument("--day-labels", help="JSON file {date: [activity, ...]} to add")
    ap.add_argument("--out", default=os.path.join(ROOT, "web", "data.js"))
    ap.add_argument("--photos-out", default=os.path.join(ROOT, "web", "photos.js"), help=argparse.SUPPRESS)
    ap.add_argument("--index-out", default=os.path.join(ROOT, "data", "photo-index.json"), help=argparse.SUPPRESS)
    ap.add_argument("--geonames", default=os.path.join(ROOT, "data", "geonames"))
    ap.add_argument("--overrides", default=os.path.join(ROOT, "overrides.json"),
                    help="optional JSON with your corrections (see overrides.example.json)")
    ap.add_argument("--radius-km", type=float, help="photos within this distance form one place (default 20)")
    ap.add_argument("--move-cost", type=float,
                    help="photo-days somewhere else before it counts as a new home (default 15)")
    ap.add_argument("--min-home-days", type=int, help="minimum photo-days for a place to be a home (default 15)")
    ap.add_argument("--max-trip-gap", type=int, help="days without photos that don't end a trip (default 2)")
    ap.add_argument("--demo", action="store_true", help="mark the output as demo data")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):  # a Windows console that can't show a place name shouldn't stop the build
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    if not args.takeout and not args.photos and not args.apple_photos:
        ap.error("give a Takeout export, --photos FOLDER and/or --apple-photos [LIBRARY]")
    if args.apple_photos and sys.platform != "darwin":
        ap.error("Apple Photos libraries can only be read on a Mac (copy the photos to a folder and use --photos)")

    overrides = {}
    if os.path.exists(args.overrides):
        with open(args.overrides, encoding="utf-8") as fh:
            overrides = json.load(fh)
    # Tuning: a flag on the command line wins, then "settings" in overrides.json (the chat sets these), then the default.
    settings = overrides.get("settings") or {}
    explicit = {k for k in TUNING if getattr(args, k) is not None}
    for key, default in TUNING.items():
        if getattr(args, key) is None:
            value = settings.get(key, default)
            setattr(args, key, type(default)(value) if isinstance(value, (int, float)) else default)

    sources, stats = [], {"sources": []}
    # Apple Photos first: when the same picture is also in Takeout or a folder, its times, dates and the
    # locations you corrected in Photos win
    for library in args.apple_photos:
        print(f"Reading Apple Photos library {library}...", file=sys.stderr)
        try:
            photos, st = load_apple_photos(library)
        except LibraryError as e:
            print(f"  ! {e}", file=sys.stderr)
            return 1
        print(f"  {st['photos']:,} photos, {st['geotagged']:,} with location, {st['withPeople']:,} with named people"
              + (f" ({st['notLocal']:,} only in iCloud, {st['previews']:,} of them with a preview here)" if st["notLocal"] else ""),
              file=sys.stderr)
        sources.append(photos)
        stats["sources"].append({"type": "apple-photos", **st})
    if args.takeout:
        print("Reading Takeout metadata...", file=sys.stderr)
        photos, st = load_photos(args.takeout)
        print(f"  {st['photos']:,} photos ({st['duplicates']:,} album duplicates merged), "
              f"{st['geotagged']:,} with location, {st['withPeople']:,} with named people", file=sys.stderr)
        warn_missing_parts(args.takeout, st)
        sources.append(photos)
        stats["sources"].append({"type": "takeout", **st})
    tool = ensure_tool() if (args.photos or args.labels) else None  # the Swift helper on a Mac, else None: Pillow
    if args.photos and can_read_folders():
        print(f"  ! Can't read photo folders: {can_read_folders()}.", file=sys.stderr)
        return 1
    for folder in args.photos:
        if not os.path.isdir(os.path.expanduser(folder)):
            print(f"  ! {folder} is not a folder (moved, renamed, or a drive that isn't connected?).", file=sys.stderr)
            return 1
        print(f"Reading photo folder {folder}...", file=sys.stderr)
        photos, st = load_folder(os.path.expanduser(folder), tool)
        print(f"  {st['photos']:,} photos, {st['geotagged']:,} with location "
              f"({st['noDate']:,} files without a capture date skipped)", file=sys.stderr)
        sources.append(photos)
        stats["sources"].append({"type": "folder", **st})
    photos, dupes = merge_sources(sources)
    if dupes:
        print(f"  {dupes:,} photos were in more than one source (merged)", file=sys.stderr)
    photos, left_out = filter_photos(photos, overrides)
    if any(left_out.values()):
        print("  Left out (Settings > Photos): " + ", ".join(f"{n:,} {k}" for k, n in left_out.items() if n), file=sys.stderr)
    from faces import add_tags_to_photos  # people named in the photo viewer, and found by the face model
    found = add_tags_to_photos(photos)
    if found:
        print(f"  {found:,} people added from faces (data/faces/tags.json)", file=sys.stderr)
    rename_people(photos, overrides.get("rename_people") or {})
    if not photos:
        print("No photos with a date found.", file=sys.stderr)
        return 1
    stats.update({"photos": len(photos), "geotagged": sum(1 for p in photos if p.lat is not None),
                  "withPeople": sum(1 for p in photos if p.people)})

    print("Finding places...", file=sys.stderr)
    gaz = Gazetteer(args.geonames)
    if not gaz.available:
        print("  No GeoNames file in data/geonames - places will be named by coordinates.", file=sys.stderr)
    points = Counter((round(p.lat, 2), round(p.lon, 2)) for p in photos if p.lat is not None)
    if not points:
        print("None of the photos has a location, so there is no map to draw.", file=sys.stderr)
        return 1
    places, assign = cluster_places(points, args.radius_km)
    places, assign = name_places(places, assign, gaz, args.radius_km)
    for name_from, name_to in (overrides.get("rename_places") or {}).items():
        for pl in places:
            if pl.name == name_from:
                pl.name = name_to
    places, assign, notes = merge_places(places, assign, overrides.get("merge_places"), args.radius_km)
    forced, more = resolve_homes(overrides.get("homes"), places, args.radius_km, "homes")
    banned, most = resolve_homes(overrides.get("not_home"), places, args.radius_km, "not_home")
    for note in notes + more + most:
        print(f"  ! overrides.json {note}", file=sys.stderr)
    for p in photos:
        if p.lat is not None:
            p.place = assign[(round(p.lat, 2), round(p.lon, 2))]
    print(f"  {len(places):,} places", file=sys.stderr)

    assign_dates(photos, places)

    extra: dict[str, set] = {}       # activities per day, from every source
    file_days: dict[str, set] = {}   # the ones given per day in a file (they apply to each photo that day)

    def add_labels(mapping, *targets):
        for day, labels in (mapping or {}).items():
            for t in targets:
                t.setdefault(day, set()).update(labels)

    add_labels(overrides.get("day_labels"), extra, file_days)
    label_meta = {"source": None, "photos": 0}
    labeled: dict = {}
    if args.day_labels:
        with open(args.day_labels, encoding="utf-8") as fh:
            add_labels(json.load(fh), extra, file_days)
        label_meta["source"] = "demo" if args.demo else "file"
    if args.labels:
        from labels import classifier, day_activities, label_photos
        n_images = sum(1 for p in photos if is_image(p.src))
        print(f"Labeling activities on this computer ({n_images:,} photos have an image file)...", file=sys.stderr)
        if n_images == 0:
            print("  No image files found. Labels need the Takeout .zip (not .tgz) or a --photos folder.", file=sys.stderr)
        else:
            labeled = label_photos(photos, tool, per_day=args.labels_per_day)
            if labeled:
                add_labels(day_activities(photos, labeled), extra)
                label_meta = {"source": classifier(tool), "photos": len(labeled)}

    print("Reconstructing the timeline...", file=sys.stderr)
    story = build_story(
        photos, places,
        move_cost=args.move_cost, min_home_days=args.min_home_days, max_trip_gap=args.max_trip_gap,
        extra_labels={d: sorted(v) for d, v in extra.items()}, hide_people=set(overrides.get("hide_people") or []),
        forced_homes=forced, not_homes=banned,
    )
    story["meta"] = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "demo": args.demo,
        "stats": stats,
        "labels": label_meta,
        "gazetteer": gaz.source,
        "params": {"radiusKm": args.radius_km, "moveCost": args.move_cost,
                   "minHomeDays": args.min_home_days, "maxTripGap": args.max_trip_gap},
        "leftOut": left_out,
        "me": me_name(overrides),
    }

    print("Writing the photo index...", file=sys.stderr)
    if labeled:
        from labels import activities_of, content_labels, photo_key
        per_photo = photo_activities(photos, labeled, activities_of, photo_key)
        contents = photo_contents(photos, labeled, content_labels, photo_key)
    else:
        per_photo, contents = {}, {}
    n_index = write_photo_index(photos, places, out_js=args.photos_out, out_index=args.index_out,
                                photo_labels=per_photo, day_labels=file_days, demo=args.demo, photo_content=contents)
    story["meta"]["photoIndex"] = n_index
    if not n_index:
        print("  No image files found, so the photo viewer will be empty "
              "(it needs the Takeout .zip, an extracted folder, or --photos).", file=sys.stderr)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write("// Generated by pipeline/build.py - your data stays on this computer.\n")
        fh.write("window.LIFE_ATLAS = ")
        json.dump(story, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")

    pl = {p["id"]: p["name"] for p in story["places"]}
    print("\nWhere you lived:", file=sys.stderr)
    for per in story["periods"]:
        print(f"  {per['start']} -> {per['end']}  {pl[per['placeId']]:<20} "
              f"{per['photoDays']:>4} photo-days, {len(per['tripIds'])} trips", file=sys.stderr)
    acts = ", ".join(f"{a} ({n})" for a, n in story["activities"][:6]) or "none"
    print(f"\n{len(story['trips'])} trips, {len(story['people'])} people, {len(story['countries'])} countries. "
          f"Top activities: {acts}\n-> {args.out}", file=sys.stderr)
    save_build_args(args, explicit, os.path.join(os.path.dirname(os.path.abspath(args.index_out)), "last-build.json"))
    world = os.path.join(os.path.dirname(os.path.abspath(args.out)), "world.js")
    if not os.path.exists(world) and gaz.available:
        from world import write_world
        write_world(args.geonames, world)
    countries = os.path.join(os.path.dirname(os.path.abspath(args.out)), "countries.js")
    if not os.path.exists(countries):
        from world import write_countries
        write_countries(args.geonames, countries)
    return 0


if __name__ == "__main__":
    sys.exit(main())
