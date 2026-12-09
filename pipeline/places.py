"""Group photo coordinates into places and name them offline with GeoNames."""

from __future__ import annotations

import math
import os
from collections import Counter, defaultdict
from dataclasses import dataclass

EARTH_RADIUS_KM = 6371.0088
# GeoNames feature codes that are not real towns: sections of a city
# (Berlin-Kreuzberg, Paris 17e, ...), historical, abandoned, destroyed.
SKIP_FEATURE_CODES = {"PPLX", "PPLH", "PPLQ", "PPLW", "PPLCH"}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(a)))


@dataclass
class City:
    id: int
    name: str
    lat: float
    lon: float
    cc: str
    pop: int
    tz: str
    elevation: float | None


class Gazetteer:
    """Offline reverse geocoder over a GeoNames cities file (1° grid index)."""

    FILES = ("cities1000.txt", "cities5000.txt", "cities15000.txt")  # most detailed first

    def __init__(self, folder: str):
        self.cells: dict[tuple[int, int], list[City]] = defaultdict(list)
        self.countries: dict[str, str] = {}
        self.source = None
        for name in self.FILES:
            path = os.path.join(folder, name)
            if os.path.exists(path):
                self.source = name
                self._load_cities(path)
                break
        info = os.path.join(folder, "countryInfo.txt")
        if os.path.exists(info):
            with open(info, encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("#"):
                        continue
                    f = line.rstrip("\n").split("\t")
                    if len(f) > 4:
                        self.countries[f[0]] = f[4]

    @property
    def available(self) -> bool:
        return self.source is not None

    def _load_cities(self, path: str) -> None:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                f = line.rstrip("\n").split("\t")
                if len(f) < 18 or f[7] in SKIP_FEATURE_CODES:
                    continue
                elev = f[15] or f[16]
                try:
                    elevation = float(elev) if elev and float(elev) > -9000 else None
                except ValueError:
                    elevation = None
                city = City(int(f[0]), f[1], float(f[4]), float(f[5]), f[8], int(f[14] or 0), f[17], elevation)
                self.cells[(math.floor(city.lat), math.floor(city.lon))].append(city)

    def _ring(self, lat: float, lon: float, ring: int):
        cy, cx = math.floor(lat), math.floor(lon)
        for dy in range(-ring, ring + 1):
            for dx in range(-ring, ring + 1):
                if max(abs(dy), abs(dx)) != ring:
                    continue
                wx = ((cx + dx + 180) % 360) - 180
                yield from self.cells.get((cy + dy, wx), ())

    def within(self, lat: float, lon: float, km: float) -> list[tuple[City, float]]:
        rings = max(1, math.ceil(km / 60))
        out = []
        for r in range(rings + 1):
            for c in self._ring(lat, lon, r):
                d = haversine_km(lat, lon, c.lat, c.lon)
                if d <= km:
                    out.append((c, d))
        return out

    def nearest(self, lat: float, lon: float, max_ring: int = 8) -> tuple[City | None, float]:
        best, best_d, found_at = None, math.inf, None
        for r in range(max_ring + 1):
            for c in self._ring(lat, lon, r):
                d = haversine_km(lat, lon, c.lat, c.lon)
                if d < best_d:
                    best, best_d = c, d
            if best is not None and found_at is None:
                found_at = r
            if found_at is not None and r >= found_at + 1:
                break
        return best, best_d

    def name_for(self, lat: float, lon: float) -> tuple[City | None, float]:
        """The town a person would name for this spot: big and close beats tiny and closest.

        Score = population / (1 + (distance / 5 km)^2), over towns within 50 km.
        Picks Barcelona over L'Hospitalet for central Barcelona, Innsbruck over
        its suburbs, and Kehl (not Strasbourg, across the border) for Kehl.
        """
        candidates = self.within(lat, lon, 50)
        if not candidates:
            return self.nearest(lat, lon)
        city, d = max(candidates, key=lambda cd: max(cd[0].pop, 1) / (1 + (cd[1] / 5) ** 2))
        return city, d


@dataclass
class Place:
    id: int
    lat: float
    lon: float
    weight: int
    name: str = ""
    country: str = ""
    cc: str = ""
    tz: str | None = None
    elevation: float | None = None
    city_id: int | None = None
    city_km: float | None = None


def cluster_places(points: Counter, radius_km: float) -> tuple[list[Place], dict]:
    """Greedy leader clustering of weighted points, densest first.

    `points` maps (lat, lon) rounded to ~1 km -> number of photos.
    Returns places and a mapping from point -> place index.
    """
    cell_deg = 0.5

    def cell(lat, lon):
        return (math.floor(lat / cell_deg), math.floor(lon / cell_deg))

    centers: list[list[float]] = []  # [sum_lat*w, sum_lon*w, w]
    grid: dict[tuple[int, int], list[int]] = defaultdict(list)

    def nearest_center(lat, lon, limit):
        cy, cx = cell(lat, lon)
        best, best_d = None, limit
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for ci in grid.get((cy + dy, cx + dx), ()):
                    c = centers[ci]
                    d = haversine_km(lat, lon, c[0] / c[2], c[1] / c[2])
                    if d <= best_d:
                        best, best_d = ci, d
        return best

    for (lat, lon), w in sorted(points.items(), key=lambda kv: -kv[1]):
        ci = nearest_center(lat, lon, radius_km)
        if ci is None:
            centers.append([lat * w, lon * w, w])
            grid[cell(lat, lon)].append(len(centers) - 1)
        else:
            c = centers[ci]
            c[0] += lat * w
            c[1] += lon * w
            c[2] += w

    # Second pass: re-assign every point to its nearest final centroid.
    finals = [(c[0] / c[2], c[1] / c[2]) for c in centers]
    grid = defaultdict(list)
    for i, (lat, lon) in enumerate(finals):
        grid[cell(lat, lon)].append(i)
    sums = [[0.0, 0.0, 0] for _ in finals]
    assign = {}
    for (lat, lon), w in points.items():
        cy, cx = cell(lat, lon)
        best, best_d = None, math.inf
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for i in grid.get((cy + dy, cx + dx), ()):
                    d = haversine_km(lat, lon, *finals[i])
                    if d < best_d:
                        best, best_d = i, d
        assign[(lat, lon)] = best
        s = sums[best]
        s[0] += lat * w
        s[1] += lon * w
        s[2] += w

    places, remap = [], {}
    for i, s in enumerate(sums):
        if s[2] == 0:
            continue
        remap[i] = len(places)
        places.append(Place(id=len(places), lat=s[0] / s[2], lon=s[1] / s[2], weight=int(s[2])))
    return places, {pt: remap[i] for pt, i in assign.items()}


def name_places(places: list[Place], assign: dict, gaz: Gazetteer, radius_km: float) -> tuple[list[Place], dict]:
    """Name each place; merge clusters that resolve to the same town (a big city
    split in two) when they are close together."""
    for p in places:
        if gaz.available:
            city, d = gaz.name_for(p.lat, p.lon)
        else:
            city, d = None, None
        if city is None:
            p.name = f"{p.lat:.2f}, {p.lon:.2f}"
            continue
        p.city_id, p.city_km = city.id, d
        p.cc, p.tz, p.elevation = city.cc, city.tz, city.elevation
        p.country = gaz.countries.get(city.cc, city.cc)
        if d <= 25:
            p.name = city.name
        elif d <= 60:
            p.name = f"near {city.name}"
        else:  # no listed town nearby (islands, mountains): don't pretend
            p.name = f"{p.country} ({p.lat:.2f}, {p.lon:.2f})"

    # Merge same-town neighbours, heaviest first.
    merged_into: dict[int, int] = {}
    order = sorted(places, key=lambda p: -p.weight)
    for i, a in enumerate(order):
        if a.id in merged_into or a.city_id is None:
            continue
        for b in order[i + 1:]:
            if b.id in merged_into or b.city_id != a.city_id:
                continue
            if haversine_km(a.lat, a.lon, b.lat, b.lon) <= 2 * radius_km:
                w = a.weight + b.weight
                a.lat = (a.lat * a.weight + b.lat * b.weight) / w
                a.lon = (a.lon * a.weight + b.lon * b.weight) / w
                a.weight = w
                merged_into[b.id] = a.id

    kept = sorted((p for p in places if p.id not in merged_into), key=lambda p: -p.weight)
    new_id = {p.id: i for i, p in enumerate(kept)}
    for old, target in merged_into.items():
        new_id[old] = new_id[target]
    for p in kept:
        p.id = new_id[p.id]
    return kept, {pt: new_id[i] for pt, i in assign.items()}


# ---------------------------------------------------------------- corrections (overrides.json)

def resolve_place(places: list[Place], ref, radius_km: float) -> int | None:
    """The place a correction means. `ref` is a name, or {"place": name, "lat": .., "lon": ..}.
    Coordinates win (names change when a place is renamed or merged); the name is the fallback."""
    if isinstance(ref, str):
        ref = {"place": ref}
    if not isinstance(ref, dict) or not places:
        return None
    lat, lon = ref.get("lat"), ref.get("lon")
    if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        best = min(places, key=lambda p: haversine_km(lat, lon, p.lat, p.lon))
        if haversine_km(lat, lon, best.lat, best.lon) <= max(2 * radius_km, 30):
            return best.id
    name = str(ref.get("place") or "").strip().lower()
    named = [p for p in places if name and p.name.lower() == name]
    return max(named, key=lambda p: p.weight).id if named else None


def merge_places(places: list[Place], assign: dict, groups: list, radius_km: float) -> tuple[list[Place], dict, list[str]]:
    """Merge places the user says are one: [{"into": ref, "from": [ref, ...]}, ...].
    The merged place keeps the name of "into". Returns places, assign and notes on what didn't match."""
    notes = []
    target: dict[int, int] = {}
    for g in groups or []:
        if not isinstance(g, dict):
            continue
        into = resolve_place(places, g.get("into"), radius_km)
        if into is None:
            notes.append(f"merge: no place matches {g.get('into')!r}")
            continue
        for ref in g.get("from") or []:
            src = resolve_place(places, ref, radius_km)
            if src is None:
                notes.append(f"merge: no place matches {ref!r}")
            elif src != into:
                target[src] = into
    if not target:
        return places, assign, notes

    def root(i):
        seen = set()
        while i in target and i not in seen:
            seen.add(i)
            i = target[i]
        return i

    by_id = {p.id: p for p in places}
    for src in list(target):
        dst = root(src)
        if dst == src:
            continue
        a, b = by_id[dst], by_id[src]
        w = a.weight + b.weight
        a.lat = (a.lat * a.weight + b.lat * b.weight) / w
        a.lon = (a.lon * a.weight + b.lon * b.weight) / w
        a.weight = w
    kept = sorted((p for p in places if root(p.id) == p.id), key=lambda p: -p.weight)
    new_id = {p.id: i for i, p in enumerate(kept)}
    for p in places:
        new_id.setdefault(p.id, new_id[root(p.id)])
    for p in kept:
        p.id = new_id[p.id]
    return kept, {pt: new_id[i] for pt, i in assign.items()}, notes
