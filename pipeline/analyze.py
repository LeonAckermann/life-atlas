"""Turn located, dated photos into a life story: where you lived, trips, people, activities."""

from __future__ import annotations

import bisect
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from places import Place, haversine_km
from takeout import Photo

WINTER_MONTHS = {12, 1, 2, 3, 4}
AIRPLANE_ALTITUDE_M = 4500  # above this it's a photo out of a plane window


# ---------------------------------------------------------------- dates

_zone_cache: dict[str, ZoneInfo | None] = {}


def _zone(name: str | None):
    if not name:
        return None
    if name not in _zone_cache:
        try:
            _zone_cache[name] = ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            _zone_cache[name] = None
    return _zone_cache[name]


def local_date(ts: int, tz_name: str | None, lon: float | None) -> str:
    zone = _zone(tz_name)
    if zone is not None:
        return datetime.fromtimestamp(ts, zone).date().isoformat()
    offset = round(lon / 15) if lon is not None else 0  # rough solar time
    return datetime.fromtimestamp(ts + offset * 3600, timezone.utc).date().isoformat()


def assign_dates(photos: list[Photo], places: list[Place], inherit_hours: float = 6, sure_hours: float = 1) -> None:
    """Give every photo a local date, and a place when it lacks GPS: the place of the nearest located
    photo, if one was taken within `sure_hours`, or if the located photos before and after it (each
    within `inherit_hours`) are in the same country. Otherwise it stays without a place: on a travel
    day it may have been taken anywhere, and a wrong country would leak into every filter."""
    located = [p for p in photos if p.place is not None]
    times = [p.ts for p in located]
    limit = inherit_hours * 3600
    sure = sure_hours * 3600
    for p in photos:
        ref = p
        if p.place is None:
            ref = None
            if located:
                i = bisect.bisect_left(times, p.ts)
                before = located[i - 1] if i > 0 else None
                after = located[i] if i < len(located) else None
                ref = min((x for x in (before, after) if x is not None), key=lambda x: abs(x.ts - p.ts))
                gap = abs(ref.ts - p.ts)
                both = (before is not None and after is not None
                        and p.ts - before.ts <= limit and after.ts - p.ts <= limit
                        and (before.place == after.place
                             or (places[before.place].country and places[before.place].country == places[after.place].country)))
                if gap <= sure or both:
                    p.place = ref.place
        place = places[ref.place] if ref is not None and ref.place is not None else None  # its time zone, for the date
        p.date = p.local_date or local_date(p.ts, place.tz if place else None, place.lon if place else None)


# ---------------------------------------------------------------- days

@dataclass
class Day:
    date: str
    n: int = 0
    places: Counter = field(default_factory=Counter)
    people: Counter = field(default_factory=Counter)
    alts: list = field(default_factory=list)  # (altitude, place)
    labels: set = field(default_factory=set)

    @property
    def main(self):
        return self.places.most_common(1)[0][0] if self.places else None


def build_days(photos: list[Photo]) -> dict[str, Day]:
    days: dict[str, Day] = {}
    for p in photos:
        d = days.get(p.date)
        if d is None:
            d = days[p.date] = Day(p.date)
        d.n += 1
        if p.place is not None:
            d.places[p.place] += 1
            if p.alt is not None:
                d.alts.append((p.alt, p.place))
        for name in p.people:
            d.people[name] += 1
    return days


def label_activities(days: dict[str, Day], places: list[Place], extra: dict[str, list[str]]) -> None:
    """Activities v1: mountains from GPS altitude + season, plus any labels
    supplied from a file (e.g. a future photo-content labeler)."""
    for d in days.values():
        d.labels.update(extra.get(d.date, []))
        high = 0
        for alt, pl in d.alts:
            base = places[pl].elevation or 0
            if max(1000, base + 600) <= alt <= AIRPLANE_ALTITUDE_M:
                high += 1
        if high >= 2 or (high == 1 and d.n <= 3):
            month = int(d.date[5:7])
            d.labels.add("Skiing & snow" if month in WINTER_MONTHS else "Hiking & mountains")


# ---------------------------------------------------------------- residences

def date_range(start: str, end: str) -> list[str]:
    a, b = date.fromisoformat(start), date.fromisoformat(end)
    return [(a + timedelta(days=i)).isoformat() for i in range((b - a).days + 1)]


def _in(day: str, start: str | None, end: str | None) -> bool:
    return (start is None or day >= start) and (end is None or day <= end)


def detect_residences(dates: list[str], obs: dict[str, int], move_cost: float, min_days: int,
                      forced: list[tuple] = (), banned: list[tuple] = ()) -> list[str | int]:
    """Where you lived on each calendar day.

    A Viterbi pass over the days: being photographed away from your home
    costs 1 per day, moving home costs `move_cost`. So a 2-week holiday
    stays a trip, while a stretch with more than `move_cost` photo-days
    somewhere else becomes a new home. Returns the home place per date.

    Corrections from overrides.json: `forced` (place, start, end) pins the home
    on those days; `banned` (place, start or None, end or None) rules a place
    out as a home on those days. A place that is a home only because it was
    pinned (too few photo-days of its own) stays one only on the pinned days.
    """
    counts = Counter(obs.values())
    never = {pl for pl, a, b in banned if a is None and b is None}
    candidates = [pl for pl, c in counts.most_common() if c >= min_days and pl not in never]
    if not candidates:
        candidates = [pl for pl, _ in counts.most_common() if pl not in never][:1] or [counts.most_common(1)[0][0]]
    pinned_only = set()
    for pl, _a, _b in forced:
        if pl not in candidates:
            candidates.append(pl)
            pinned_only.add(pl)  # otherwise the stay would grow to save a move or two
    k_n = len(candidates)
    pinned = {}
    for pl, a, b in forced:
        for day in dates:
            if _in(day, a, b):
                pinned[day] = candidates.index(pl)
    INF = float("inf")

    def allowed(day):
        if day in pinned:
            return [k == pinned[day] for k in range(k_n)]
        ok = [candidates[k] not in pinned_only and not any(pl == candidates[k] and _in(day, a, b) for pl, a, b in banned)
              for k in range(k_n)]
        return ok if any(ok) else [True] * k_n

    dp = [0.0] * k_n
    back: list[list[int]] = []
    for day in dates:
        o = obs.get(day)
        ok = allowed(day) if (pinned or banned) else None
        best_i = min(range(k_n), key=dp.__getitem__)
        switch = dp[best_i] + move_cost
        new, ptr = [0.0] * k_n, [0] * k_n
        for k in range(k_n):
            if switch < dp[k]:
                v, b = switch, best_i
            else:
                v, b = dp[k], k
            new[k] = INF if ok is not None and not ok[k] else v + (0 if o is None or candidates[k] == o else 1)
            ptr[k] = b
        back.append(ptr)
        dp = new
    k = min(range(k_n), key=dp.__getitem__)
    path = [None] * len(dates)
    for i in range(len(dates) - 1, -1, -1):
        path[i] = candidates[k]
        k = back[i][k]

    # A move is dated to the first day you were photographed at the new home.
    raw = list(path)
    i = 1
    while i < len(path):
        if path[i] != path[i - 1]:
            new_home, j = path[i], i
            while j < len(path) and path[j] == new_home and obs.get(dates[j]) != new_home:
                j += 1
            if j < len(path) and path[j] == new_home:
                for m in range(i, j):
                    path[m] = path[i - 1]
                i = j + 1
            else:
                i = max(j, i + 1)
        else:
            i += 1
    for i, day in enumerate(dates):  # dating moves must not undo a home you set yourself, nor stretch it
        if day in pinned:
            path[i] = candidates[pinned[day]]
        elif path[i] in pinned_only:
            path[i] = raw[i]
    return path


# ---------------------------------------------------------------- the story

def _top(counter: Counter, n: int | None = None):
    return [[k, v] for k, v in counter.most_common(n)]


def _trip_name(place_ids: list[int], base: Place, places: list[Place]) -> str:
    ps = [places[i] for i in place_ids]
    countries = list(dict.fromkeys(p.country for p in ps if p.country))
    if len(ps) == 1:
        return ps[0].name
    if len(countries) == 1:
        if countries[0] != base.country:
            return countries[0]
        names = [p.name for p in ps]
        return " & ".join(names[:2]) + (f" +{len(names) - 2}" if len(names) > 2 else "")
    return " · ".join(countries[:3]) + (f" +{len(countries) - 3}" if len(countries) > 3 else "")


def build_story(photos: list[Photo], places: list[Place], *, move_cost: float, min_home_days: int,
                max_trip_gap: int, extra_labels: dict[str, list[str]], hide_people: set[str],
                forced_homes: list[tuple] = (), not_homes: list[tuple] = ()) -> dict:
    for p in photos:
        p.people = [n for n in p.people if n not in hide_people]
    days = build_days(photos)
    label_activities(days, places, extra_labels)

    dated = sorted(days)
    dates = date_range(dated[0], dated[-1])
    obs = {d: days[d].main for d in dated if days[d].main is not None}
    home = detect_residences(dates, obs, move_cost, min_home_days, forced=forced_homes, banned=not_homes)
    home_by_date = dict(zip(dates, home))

    # Residence periods
    periods = []
    for i, day in enumerate(dates):
        if not periods or periods[-1]["placeId"] != home[i]:
            periods.append({"id": len(periods), "placeId": home[i], "start": day, "end": day})
        else:
            periods[-1]["end"] = day
    period_of = {}
    for per in periods:
        for day in date_range(per["start"], per["end"]):
            period_of[day] = per["id"]

    # Trips: runs of days photographed away from home, bridging short gaps.
    def via_home(a: int, b: int, h: int) -> bool:
        """Going from away-place a to away-place b likely meant passing home
        (e.g. back from Christmas in Berlin, then a ski day near Bolzano)."""
        if a == b:
            return False
        pa, pb, ph = places[a], places[b], places[h]
        direct = haversine_km(pa.lat, pa.lon, pb.lat, pb.lon)
        around = haversine_km(pa.lat, pa.lon, ph.lat, ph.lon) + haversine_km(ph.lat, ph.lon, pb.lat, pb.lon)
        return direct >= 0.8 * around

    trips, cur, gap = [], None, 0
    for day in dates:
        o, h = obs.get(day), home_by_date[day]
        if o is not None and o != h:
            if (cur is not None and gap <= max_trip_gap and cur["baseId"] == h
                    and not via_home(obs[cur["days_"][-1]], o, h)):
                cur["days_"].append(day)
            else:
                if cur is not None:
                    trips.append(cur)
                cur = {"baseId": h, "days_": [day]}
            gap = 0
        elif o is None:
            gap += 1
            if cur is not None and gap > max_trip_gap:
                trips.append(cur)
                cur = None
        else:
            if cur is not None:
                trips.append(cur)
            cur, gap = None, 0
    if cur is not None:
        trips.append(cur)

    trip_of = {}
    out_trips = []
    for t in trips:
        tdays = t["days_"]
        place_photos, people, labels = Counter(), Counter(), Counter()
        first_seen = {}
        for day in tdays:
            d = days[day]
            for pl, c in d.places.items():
                if pl != t["baseId"]:
                    place_photos[pl] += c
                    first_seen.setdefault(pl, day)
            people.update(d.people.keys())
            labels.update(d.labels)
        visited = [pl for pl in sorted(first_seen, key=first_seen.get)
                   if place_photos[pl] >= 2 or any(days[x].main == pl for x in tdays)]
        start, end = tdays[0], tdays[-1]
        tid = len(out_trips)
        span = date_range(start, end)
        for day in span:
            trip_of[day] = tid
        out_trips.append({
            "id": tid,
            "name": _trip_name(visited, places[t["baseId"]], places),
            "start": start, "end": end, "days": len(span),
            "baseId": t["baseId"], "periodId": period_of[start],
            "placeIds": visited,
            "countries": list(dict.fromkeys(places[pl].country for pl in visited if places[pl].country)),
            "photos": sum(days[x].n for x in tdays),
            "people": _top(people), "activities": _top(labels),
        })

    # Per-period summaries
    for per in periods:
        span = date_range(per["start"], per["end"])
        photo_days = [x for x in span if x in days]
        people, labels = Counter(), Counter()
        for x in photo_days:
            people.update(days[x].people.keys())
            labels.update(days[x].labels)
        per.update({
            "days": len(span),
            "photoDays": len(photo_days),
            "homeDays": sum(1 for x in photo_days if obs.get(x) == per["placeId"]),
            "awayDays": sum(1 for x in photo_days if obs.get(x) not in (None, per["placeId"])),
            "photos": sum(days[x].n for x in photo_days),
            "tripIds": [t["id"] for t in out_trips if t["periodId"] == per["id"]],
            "people": _top(people), "activities": _top(labels),
        })

    moves = [{"n": i, "from": periods[i - 1]["placeId"], "to": periods[i]["placeId"], "date": periods[i]["start"]}
             for i in range(1, len(periods))]

    # People
    person_days: dict[str, list[str]] = defaultdict(list)
    for x in dated:
        for name in days[x].people:
            person_days[name].append(x)
    person_photos = Counter(n for p in photos for n in p.people)
    out_people = []
    for name, pdays in person_days.items():
        months, by_period, by_place = Counter(), Counter(), Counter()
        trip_ids = []
        for x in pdays:
            months[x[:7]] += 1
            by_period[period_of[x]] += 1
            if days[x].main is not None:
                by_place[days[x].main] += 1
            if x in trip_of and trip_of[x] not in trip_ids:
                trip_ids.append(trip_of[x])
        out_people.append({
            "name": name, "photos": person_photos[name], "days": len(pdays),
            "first": pdays[0], "last": pdays[-1],
            "months": dict(sorted(months.items())),
            "periods": _top(by_period), "places": _top(by_place, 8), "tripIds": trip_ids,
        })
    out_people.sort(key=lambda p: -p["days"])

    # Places actually used + per-place totals
    place_days = Counter(obs.values())
    used = sorted(set(place_days) | {p["placeId"] for p in periods}
                  | {pl for t in out_trips for pl in t["placeIds"]})  # stops on a trip too, or they show as "Unknown"
    out_places = [{
        "id": places[i].id, "name": places[i].name, "country": places[i].country, "cc": places[i].cc,
        "lat": round(places[i].lat, 4), "lon": round(places[i].lon, 4),
        "photoDays": place_days.get(i, 0), "photos": places[i].weight,
    } for i in used]

    activity_days = Counter()
    for x in dated:
        activity_days.update(days[x].labels)
    country_days = Counter(places[obs[x]].country for x in obs if places[obs[x]].country)
    overall_people = Counter({p["name"]: p["days"] for p in out_people})

    out_days = []
    for x in dated:
        d = days[x]
        row = {"d": x, "n": d.n}
        if d.main is not None:
            row["p"] = d.main
            if d.main != home_by_date[x]:
                row["away"] = 1
        if d.people:
            row["pe"] = sorted(d.people)
        if d.labels:
            row["ac"] = sorted(d.labels)
        out_days.append(row)

    return {
        "range": [dates[0], dates[-1]],
        "places": out_places,
        "periods": periods,
        "moves": moves,
        "trips": out_trips,
        "people": out_people,
        "activities": _top(activity_days),
        "countries": _top(country_days),
        "overall": {"people": _top(overall_people), "activities": _top(activity_days)},
        "days": out_days,
    }
