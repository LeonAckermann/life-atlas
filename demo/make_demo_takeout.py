#!/usr/bin/env python3
"""Generate a fake Google Takeout export: the photo life of a made-up person, shaped like the paper sketches.

Only JSON sidecars are written (no images), laid out like a real German-locale
export, including the quirks the pipeline has to cope with: album duplicates,
album metadata.json files, 0,0 locations with a geoDataExif fallback, photos
without location, both sidecar naming styles, a trash folder, and a few
photos taken from a plane window.

    python3 demo/make_demo_takeout.py            # -> demo/takeout-demo.zip + demo/demo-labels.json
    python3 pipeline/build.py demo/takeout-demo.zip --demo --day-labels demo/demo-labels.json
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import random
import zipfile
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

R = random.Random(7)

# name: (lat, lon, altitude m, timezone, spread km)
LOC = {
    "Leipzig": (51.340, 12.375, 115, "Europe/Berlin", 5),
    "Dresden": (51.050, 13.738, 115, "Europe/Berlin", 3),
    "Utrecht": (52.091, 5.122, 5, "Europe/Amsterdam", 3),
    "Ghent": (51.054, 3.725, 10, "Europe/Brussels", 2),
    "Bruges": (51.209, 3.224, 5, "Europe/Brussels", 2),
    "Sylt": (54.910, 8.320, 5, "Europe/Berlin", 6),
    "Innsbruck": (47.269, 11.404, 575, "Europe/Vienna", 3),
    "Axamer Lizum": (47.195, 11.300, 1900, "Europe/Vienna", 2),
    "Nordkette": (47.307, 11.380, 1900, "Europe/Vienna", 2),
    "Stubai": (47.110, 11.300, 1600, "Europe/Vienna", 4),
    "Salzburg": (47.809, 13.055, 425, "Europe/Vienna", 2),
    "Split": (43.508, 16.440, 10, "Europe/Zagreb", 3),
    "Hvar": (43.172, 16.443, 10, "Europe/Zagreb", 5),
    "Edinburgh": (55.953, -3.188, 50, "Europe/London", 3),
    "Glasgow": (55.864, -4.252, 20, "Europe/London", 2),
    "Inverness": (57.477, -4.224, 10, "Europe/London", 3),
    "Kyoto": (35.011, 135.768, 50, "Asia/Tokyo", 4),
    "Mount Fuji": (35.361, 138.727, 3000, "Asia/Tokyo", 2),
    "Tokyo": (35.681, 139.767, 20, "Asia/Tokyo", 5),
    "Hiroshima": (34.385, 132.455, 10, "Asia/Tokyo", 3),
    "Sapporo": (43.062, 141.354, 30, "Asia/Tokyo", 4),
    "Hanoi": (21.028, 105.854, 15, "Asia/Ho_Chi_Minh", 3),
    "Ha Long": (20.951, 107.080, 5, "Asia/Ho_Chi_Minh", 6),
    "Bolzano": (46.498, 11.354, 262, "Europe/Rome", 2),
    "Val Gardena": (46.575, 11.725, 1700, "Europe/Rome", 3),
    "Alpe di Siusi": (46.540, 11.620, 1850, "Europe/Rome", 3),
    "Verona": (45.438, 10.992, 60, "Europe/Rome", 3),
    "Lake Garda": (45.886, 10.842, 70, "Europe/Rome", 3),
    "Ljubljana": (46.056, 14.506, 295, "Europe/Ljubljana", 2),
    "Valencia": (39.470, -0.376, 15, "Europe/Madrid", 4),
    "London": (51.507, -0.128, 15, "Europe/London", 4),
    "Seville": (37.389, -5.984, 10, "Europe/Madrid", 3),
    "Mallorca": (39.570, 2.650, 10, "Europe/Madrid", 6),
    "Sierra Nevada": (37.095, -3.395, 2300, "Europe/Madrid", 3),
    "Usedom": (53.940, 14.170, 5, "Europe/Berlin", 5),
}
MOUNTAINS = {"Axamer Lizum", "Nordkette", "Stubai", "Mount Fuji", "Val Gardena", "Alpe di Siusi", "Sierra Nevada"}

# A made-up person: none of these people or places come from anyone's real photos.
FAMILY = ["Mom", "Dad", "Lena"]
UTRECHT = ["Jonas", "Sanne", "Tim"]
INN_HIKE = ["Lukas", "Hanna", "Elias"]
INN_UNI = ["Paul", "Sofia"]
EDINBURGH = ["Fiona", "Callum"]
KYOTO = ["Yui", "Haruto"]
BOLZANO = ["Giulia", "Marco"]
VALENCIA = ["Lucía", "Pablo"]

# The step chart from the sketch: (from, to, home, people around you)
HOMES = [
    ("2019-01-01", "2019-08-25", "Leipzig", FAMILY + ["Max"]),
    ("2019-08-26", "2021-06-10", "Utrecht", UTRECHT),
    ("2021-06-11", "2022-05-20", "Innsbruck", INN_UNI + INN_HIKE),
    ("2022-05-21", "2023-06-30", "Utrecht", UTRECHT),
    ("2023-07-01", "2024-02-10", "Edinburgh", EDINBURGH),
    ("2024-02-11", "2024-04-08", "Leipzig", FAMILY + ["Max"]),
    ("2024-04-09", "2024-09-25", "Kyoto", KYOTO),
    ("2024-09-26", "2025-07-31", "Bolzano", BOLZANO),
    ("2025-08-01", "2026-06-30", "Valencia", VALENCIA),
    ("2026-07-01", "2026-12-05", "Leipzig", FAMILY + ["Max", "Jonas"]),
]

WINTER = {12, 1, 2, 3}
SUMMER = {5, 6, 7, 8, 9, 10}
ANY = set(range(1, 13))
# Weekend outings from home: home -> [(spot, months, companions, probability)]
OUTINGS = {
    "Innsbruck": [("Axamer Lizum", WINTER, INN_HIKE, 0.55), ("Nordkette", SUMMER, INN_HIKE, 0.35),
                  ("Stubai", SUMMER, INN_HIKE, 0.2)],
    "Bolzano": [("Val Gardena", WINTER, BOLZANO, 0.35), ("Alpe di Siusi", SUMMER, BOLZANO, 0.3),
                ("Verona", ANY, BOLZANO, 0.12), ("Lake Garda", {4, 5, 6, 7, 8, 9}, BOLZANO, 0.1)],
    "Edinburgh": [("Glasgow", ANY, EDINBURGH, 0.25)],
    "Leipzig": [("Dresden", {4, 5, 6, 7, 8, 9, 10}, FAMILY, 0.08)],
}

TRIPS = [
    ("2019-10-03", [("Leipzig", 4)], FAMILY),
    ("2019-12-21", [("Leipzig", 13)], FAMILY),
    ("2020-08-08", [("Sylt", 9)], ["Jonas", "Sanne"]),
    ("2020-12-22", [("Leipzig", 13)], FAMILY),
    ("2021-04-23", [("Ghent", 3)], ["Jonas"]),
    ("2021-10-29", [("Salzburg", 3)], ["Paul"]),
    ("2021-12-19", [("Leipzig", 15)], FAMILY),
    ("2022-04-09", [("Split", 4), ("Hvar", 8)], ["Lukas", "Hanna"]),
    ("2022-08-18", [("Bruges", 4)], ["Jonas", "Sanne"]),
    ("2022-12-22", [("Leipzig", 12)], FAMILY),
    ("2023-02-17", [("Innsbruck", 2), ("Axamer Lizum", 3)], INN_HIKE),
    ("2023-09-14", [("Inverness", 4)], ["Fiona"]),
    ("2023-12-21", [("Leipzig", 13)], FAMILY),
    ("2024-05-18", [("Mount Fuji", 2)], KYOTO),
    ("2024-06-12", [("Tokyo", 5), ("Hiroshima", 4)], ["Haruto"]),
    ("2024-07-20", [("Sapporo", 3)], ["Yui"]),
    ("2024-08-15", [("Hanoi", 3), ("Ha Long", 3)], []),
    ("2024-11-15", [("Ljubljana", 3)], ["Marco"]),
    ("2024-12-21", [("Leipzig", 14)], FAMILY),
    ("2025-10-17", [("London", 3)], ["Lucía"]),
    ("2025-12-20", [("Leipzig", 14)], FAMILY),
    ("2026-02-07", [("Sierra Nevada", 5)], ["Pablo", "Lucía"]),
    ("2026-02-27", [("Seville", 3)], []),
    ("2026-03-20", [("Bolzano", 2), ("Val Gardena", 2)], ["Giulia"]),
    ("2026-04-24", [("Mallorca", 3)], ["Lucía", "Pablo"]),
    ("2026-08-07", [("Usedom", 9)], FAMILY),
    ("2026-10-02", [("Valencia", 4)], ["Lucía"]),
]

ALBUMS = {"Innsbruck 2021-22": ("Innsbruck", "2021-06-11", "2022-05-20"), "Japan 2024": (None, "2024-06-12", "2024-06-20")}


def d(s: str) -> date:
    return date.fromisoformat(s)


def spot_coords(name: str):
    lat, lon, alt, _tz, spread = LOC[name]
    r = spread * math.sqrt(R.random())
    a = R.random() * 2 * math.pi
    lat += (r / 111.0) * math.sin(a)
    lon += (r / (111.0 * math.cos(math.radians(lat)))) * math.cos(a)
    if name in MOUNTAINS:
        alt = alt + R.uniform(-350, 350)
    else:
        alt = alt + R.uniform(-15, 15)
    return round(lat, 6), round(lon, 6), round(alt, 1)


class Export:
    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.titles: set[str] = set()
        self.records: list[tuple[str, dict]] = []  # (spot, sidecar) for album copies
        self.labels: dict[str, list[str]] = {}     # demo activity labels per day

    def add(self, spot: str, day: date, people_pool: list[str], n: int, people_rate=0.35, plane=False):
        tz = ZoneInfo(LOC[spot][3])
        for _ in range(n):
            local = datetime(day.year, day.month, day.day, R.randint(8, 21), R.randint(0, 59), R.randint(0, 59), tzinfo=tz)
            ts = int(local.timestamp())
            prefix = "PXL_" if day.year >= 2023 else "IMG_"
            title = f"{prefix}{local:%Y%m%d_%H%M%S}.jpg"
            while title in self.titles:
                local += timedelta(seconds=1)
                ts += 1
                title = f"{prefix}{local:%Y%m%d_%H%M%S}.jpg"
            self.titles.add(title)

            lat, lon, alt = spot_coords(spot)
            if plane:
                lat, lon, alt = 44.5 + R.random(), 68 + R.random() * 4, 10600.0
            geo = {"latitude": lat, "longitude": lon, "altitude": alt, "latitudeSpan": 0.0, "longitudeSpan": 0.0}
            zero = {"latitude": 0.0, "longitude": 0.0, "altitude": 0.0, "latitudeSpan": 0.0, "longitudeSpan": 0.0}
            roll = R.random()
            geo_data, geo_exif = (geo, geo) if roll < 0.88 else (zero, geo) if roll < 0.93 else (zero, zero)

            people = []
            if people_pool and R.random() < people_rate:
                weights = [1 / (i + 1) for i in range(len(people_pool))]
                people = sorted(set(R.choices(people_pool, weights=weights, k=R.choice([1, 1, 2, 3]))))
            meta = {
                "title": title, "description": "", "imageViews": str(R.randint(0, 40)),
                "creationTime": {"timestamp": str(ts + R.randint(60, 86400)), "formatted": ""},
                "photoTakenTime": {"timestamp": str(ts), "formatted": f"{datetime.fromtimestamp(ts, timezone.utc):%d.%m.%Y, %H:%M:%S} UTC"},
                "geoData": geo_data, "geoDataExif": geo_exif,
                "url": f"https://photos.google.com/photo/AF1Qip{R.getrandbits(64):x}",
                "googlePhotosOrigin": {"mobileUpload": {"deviceType": "ANDROID_PHONE"}},
            }
            if people:
                meta["people"] = [{"name": p} for p in people]
            suffix = ".supplemental-metadata.json" if R.random() < 0.5 else ".json"
            path = f"Takeout/Google Fotos/Fotos von {day.year}/{title}{suffix}"
            self.files[path] = json.dumps(meta, ensure_ascii=False, indent=2).encode()
            self.records.append((spot, meta))


BEACH = {"Hvar", "Sylt", "Usedom", "Ha Long", "Mallorca"}
CITY = {"Split", "Tokyo", "Hiroshima", "London", "Inverness", "Bruges", "Ghent", "Hanoi", "Verona", "Ljubljana",
        "Salzburg", "Glasgow", "Seville", "Sapporo", "Dresden", "Valencia", "Leipzig"}
NATURE = {"Lake Garda", "Inverness", "Sylt", "Dresden"}
UNI = {"Utrecht", "Innsbruck"}


def demo_labels(day: date, spot: str, kind: str, home: str) -> list[str]:
    """What an on-device photo labeler might plausibly find on this day (demo only)."""
    out, r = set(), R.random
    if spot in BEACH and 5 <= day.month <= 9:
        out.add("Beach & sea")
        if r() < 0.3:
            out.add("Water & boats")
    if spot in NATURE and r() < 0.6:
        out.add("Nature")
    if kind != "home" and spot in CITY:
        if r() < 0.8:
            out.add("City & sights")
        if r() < 0.6:
            out.add("Food & drinks")
    if kind == "home":
        weekday = day.weekday() < 5
        if weekday and home in UNI and day.month not in (8,) and r() < 0.28:
            out.add("Study & work")
        elif weekday and r() < 0.08:
            out.add("Study & work")
        if r() < (0.4 if home == "Kyoto" else 0.18):
            out.add("Food & drinks")
        if home in ("Valencia", "Kyoto") and r() < 0.2:
            out.add("City & sights")
        if not weekday and r() < 0.12:
            out.add("Parties & celebrations")
        if not weekday and r() < 0.05:
            out.add("Concerts & shows")
        if r() < 0.05:
            out.add("Sports")
    if day.month == 12 and 24 <= day.day <= 26:
        out.add("Parties & celebrations")
    if kind == "trip" and r() < 0.15 and spot not in MOUNTAINS:
        out.add("Travelling")
    return sorted(out)


def build() -> Export:
    ex = Export()
    trip_days: dict[date, tuple[str, list[str]]] = {}
    for start, legs, people in TRIPS:
        day = d(start)
        for spot, n in legs:
            for _ in range(n):
                trip_days[day] = (spot, people)
                day += timedelta(days=1)

    for start, end, home, friends in HOMES:
        day = d(start)
        while day <= d(end):
            if day in trip_days:
                spot, people = trip_days[day]
                if R.random() < 0.95:
                    ex.add(spot, day, people, R.randint(5, 22), people_rate=0.55)
                    ex.labels[day.isoformat()] = demo_labels(day, spot, "trip", home)
                day += timedelta(days=1)
                continue
            weekend = day.weekday() >= 5
            outing = None
            if weekend:
                for spot, months, people, prob in OUTINGS.get(home, []):
                    if day.month in months and R.random() < prob:
                        outing = (spot, people)
                        break
            if outing:
                ex.add(outing[0], day, outing[1], R.randint(4, 15), people_rate=0.6)
                ex.labels[day.isoformat()] = demo_labels(day, outing[0], "outing", home)
            else:
                p = 0.55 if weekend else 0.32
                if date(2020, 3, 15) <= day <= date(2020, 5, 31):
                    p *= 0.4  # lockdown
                if R.random() < p:
                    ex.add(home, day, friends, 1 + min(int(R.expovariate(0.4)), 12))
                    ex.labels[day.isoformat()] = demo_labels(day, home, "home", home)
            day += timedelta(days=1)

    # Flight to Japan: two photos out of the plane window.
    ex.add("Kyoto", d("2024-04-09"), [], 2, plane=True)

    # Album folders duplicate photos that are already in the year folders.
    for album, (spot, start, end) in ALBUMS.items():
        folder = f"Takeout/Google Fotos/{album}"
        ex.files[f"{folder}/metadata.json"] = json.dumps(
            {"title": album, "description": "", "access": "protected", "date": {"timestamp": "0", "formatted": ""}}).encode()
        for rec_spot, meta in ex.records:
            day = datetime.fromtimestamp(int(meta["photoTakenTime"]["timestamp"]), timezone.utc).date()
            if d(start) <= day <= d(end) and (spot is None or rec_spot == spot) and R.random() < 0.4:
                ex.files[f"{folder}/{meta['title']}.json"] = json.dumps(meta).encode()

    # Things the pipeline must ignore.
    ex.files["Takeout/Google Fotos/Papierkorb/IMG_trash.jpg.json"] = json.dumps({
        "title": "IMG_trash.jpg", "photoTakenTime": {"timestamp": "1600000000"},
        "geoData": {"latitude": 40.71, "longitude": -74.0, "altitude": 10}}).encode()
    ex.files["Takeout/Google Fotos/print-subscriptions.json"] = b'{"printSubscriptions": []}'
    ex.files["Takeout/Google Fotos/user-generated-memory-titles.json"] = b'{"title": []}'
    return ex


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "takeout-demo.zip"))
    args = ap.parse_args()
    ex = build()
    with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, blob in sorted(ex.files.items()):
            zf.writestr(path, blob)
    labels_path = os.path.join(os.path.dirname(args.out), "demo-labels.json")
    with open(labels_path, "w", encoding="utf-8") as fh:
        json.dump({d: v for d, v in sorted(ex.labels.items()) if v}, fh, ensure_ascii=False, indent=0)
    n_photos = len(ex.records)
    print(f"Wrote {len(ex.files):,} JSON files ({n_photos:,} photos) to {os.path.relpath(args.out)}")
    print(f"Wrote demo activity labels to {os.path.relpath(labels_path)}")


if __name__ == "__main__":
    main()
