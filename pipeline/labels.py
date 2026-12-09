"""Activities from photo content, labeled on this computer.

A few photos per day (spread across the day), or all of them with
--labels-per-day 0, go through an image classifier:

  On a Mac with Apple's developer tools: Apple Vision's built-in classifier (1,303 labels such as
  "skiing", "beach", "dog", "birthday_cake"), through the Swift helper.
  Anywhere else (Windows, Linux, a Mac without the tools): MobileNetV2 from the OpenCV model zoo, run with
  OpenCV (1,000 ImageNet labels such as "alp", "seashore", "pizza", "golden_retriever"), plus group labels
  added here ("dog", "beach", "mountain") so that search and activities read the same either way.

Those labels are grouped into activities, and the labels themselves make photos searchable by what is in
them ("dog", "cake"). Results are cached in data/cache/ (one file per classifier), so later runs only
label new photos. Nothing leaves the computer.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from collections import defaultdict

from takeout import Photo, is_image

# Vision identifier -> activity. Only identifiers that say something about what
# you were doing; generic ones (sky, outdoor, people, ...) are ignored.
CATEGORIES: dict[str, list[str]] = {
    "Skiing & snow": ["skiing", "ski_equipment", "ski_boot", "snowboarding", "snowboard", "chairlift", "sledding",
                      "sled", "snowshoe", "snowmobile", "winter_sport", "snowman", "snowball", "snow", "igloo"],
    "Hiking & mountains": ["hiking", "trail", "mountain", "cliff", "canyon", "glacier", "rock_climbing", "camping",
                           "tent", "volcano", "cableway"],
    "Beach & sea": ["beach", "shore", "ocean", "sand", "sand_dune", "sunbathing", "swimsuit", "surfing", "surfboard",
                    "snorkeling", "scuba", "underwater", "coral_reef", "sandcastle", "seashell", "lighthouse",
                    "kiteboarding", "windsurfing", "parasailing", "bodyboard", "jetski"],
    "Water & boats": ["kayak", "canoe", "rafting", "sailboat", "rowboat", "yacht", "speedboat", "cruise_ship",
                      "swimming", "pool", "diving", "wakeboarding", "watersport", "houseboat"],
    "Nature": ["forest", "lake", "river", "waterfall", "creek", "jungle", "wetland", "island", "geyser", "aurora",
               "rainbow", "vineyard", "rice_field", "sunset_sunrise"],
    "City & sights": ["cityscape", "skyscraper", "monument", "statue", "castle", "ruins", "museum", "belltower",
                      "clock_tower", "dome", "stained_glass", "obelisk", "pyramid", "gargoyle", "arch", "fountain",
                      "storefront", "street", "streetcar", "tramway", "ferris_wheel"],
    "Food & drinks": ["food", "restaurant", "dessert", "pizza", "pasta", "sushi", "ramen", "tapas", "seafood", "steak",
                      "hamburger", "salad", "soup", "curry", "dumpling", "coffee", "tea_drink", "cocktail", "wine",
                      "red_wine", "white_wine", "sparkling_wine", "beer", "liquor", "mojito", "margarita", "martini",
                      "sangria", "ice_cream", "pastry", "croissant", "bubble_tea", "paella", "fondue"],
    "Parties & celebrations": ["celebration", "birthday_cake", "wedding", "wedding_cake", "wedding_dress", "bride",
                               "groom", "fireworks", "sparkler", "firecracker", "nightclub", "disco_ball", "deejay",
                               "karaoke", "dancing", "carnival", "parade", "costume", "christmas_tree",
                               "christmas_decoration", "santa_claus", "ceremony", "gift"],
    "Concerts & shows": ["concert", "performance", "singer", "orchestra", "theater", "stadium", "arena",
                         "entertainer", "circus", "ballet", "spotlight"],
    "Sports": ["soccer", "football", "basketball", "tennis", "volleyball", "cycling", "athletics", "gymnastics",
               "yoga", "workout", "health_club", "rugby", "golf", "skateboarding", "ice_skating", "rink", "boxing",
               "martial_arts", "equestrian", "badminton", "ping_pong", "bowling", "climbing"],
    "Study & work": ["classroom", "chalkboard", "whiteboard", "conference", "auditorium", "laptop", "computer",
                     "computer_monitor", "desk", "document", "printed_page", "handwriting", "flipchart", "diagram",
                     "chart", "library", "bookshelf", "office_supplies", "cubicle", "podium", "graduation", "lab_coat",
                     "microscope"],
    "Travelling": ["airplane", "airport", "aircraft", "train_station", "train_real", "luggage", "suitcase",
                   "passport", "railroad"],
}
# The same activities for MobileNet's ImageNet labels (classifier="mobilenet"), and the group labels it adds.
IMAGENET_CATEGORIES: dict[str, list[str]] = {
    "Skiing & snow": ["ski", "ski_mask", "snowmobile", "bobsled", "dogsled", "snowplow"],
    "Hiking & mountains": ["alp", "cliff", "valley", "volcano", "mountain_tent", "promontory", "cliff_dwelling"],
    "Beach & sea": ["seashore", "sandbar", "coral_reef", "snorkel", "scuba_diver", "swimming_trunks", "bikini",
                    "maillot", "breakwater"],
    "Water & boats": ["canoe", "speedboat", "yawl", "catamaran", "trimaran", "schooner", "liner", "lifeboat", "paddle",
                      "gondola", "fireboat", "paddlewheel", "boathouse", "dock", "pier", "boat"],
    "Nature": ["lakeside", "geyser", "daisy", "rapeseed"],
    "City & sights": ["palace", "monastery", "church", "mosque", "stupa", "triumphal_arch", "castle", "obelisk",
                      "bell_cote", "steel_arch_bridge", "suspension_bridge", "viaduct", "megalith",
                      "totem_pole", "carousel", "sights"],
    "Food & drinks": ["plate", "pizza", "cheeseburger", "hotdog", "ice_cream", "ice_lolly", "french_loaf", "bagel",
                      "pretzel", "mashed_potato", "carbonara", "burrito", "potpie", "meat_loaf", "hot_pot", "consomme",
                      "guacamole", "trifle", "espresso", "red_wine", "eggnog", "beer_glass", "wine_bottle",
                      "beer_bottle", "cocktail_shaker", "bakery", "confectionery", "menu", "meal", "drink"],
    "Parties & celebrations": ["balloon", "christmas_stocking", "jack_o_lantern", "groom", "maypole", "feather_boa"],
    "Concerts & shows": ["stage", "theater_curtain", "electric_guitar", "acoustic_guitar", "drum", "grand_piano",
                         "microphone", "violin", "cello", "sax", "trombone", "cornet", "french_horn", "banjo", "harp",
                         "accordion", "steel_drum", "marimba", "cinema"],
    "Sports": ["soccer_ball", "basketball", "tennis_ball", "racket", "golf_ball", "ping_pong_ball", "volleyball",
               "rugby_ball", "baseball", "ballplayer", "football_helmet", "mountain_bike", "bicycle_built_for_two",
               "dumbbell", "barbell", "horizontal_bar", "parallel_bars", "balance_beam", "punching_bag", "puck",
               "croquet_ball", "scoreboard", "go_kart", "sport"],
    "Study & work": ["desktop_computer", "laptop", "notebook", "monitor", "screen", "library", "bookshop", "bookcase",
                     "academic_gown", "mortarboard", "lab_coat", "photocopier", "computer_keyboard",
                     "typewriter_keyboard", "binder", "web_site", "work"],
    "Travelling": ["airliner", "airship", "wing", "bullet_train", "electric_locomotive", "steam_locomotive",
                   "passenger_car", "recreational_vehicle", "travel", "train"],
}
for _cat, _ids in IMAGENET_CATEGORIES.items():
    CATEGORIES[_cat] = CATEGORIES[_cat] + [i for i in _ids if i not in CATEGORIES[_cat]]
ID_TO_CATEGORY = {i: cat for cat, ids in CATEGORIES.items() for i in ids}
# Labels that also fire on screenshots or random clutter: only trust them when Vision is sure.
NEEDS_PRECISION = {"document", "printed_page", "handwriting", "computer", "laptop", "computer_monitor", "desk",
                   "chart", "diagram", "snow", "food", "street", "gift", "pool",
                   # MobileNet's labels that fire on everyday clutter
                   "plate", "screen", "monitor", "notebook", "menu", "binder", "web_site", "desktop_computer",
                   "computer_keyboard", "balloon", "microphone", "paddle", "dock", "work"}
MIN_CONFIDENCE = 0.5

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE_DIR = os.path.join(ROOT, "data", "cache")
CACHE_FILE = os.path.join(CACHE_DIR, "vision-labels.jsonl")  # Apple Vision
CACHE_FILES = {"vision": CACHE_FILE, "mobilenet": os.path.join(CACHE_DIR, "mobilenet-labels.jsonl")}
MOBILENET = os.path.join(ROOT, "data", "models", "image_classification_mobilenetv2_2022apr.onnx")
IMAGENET_LABELS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "imagenet_labels.txt")


def photo_key(p: Photo) -> str:
    return "|".join(map(str, p.src)) + f"@{p.ts}"


def sample(photos: list[Photo], per_day: int) -> list[Photo]:
    """Up to `per_day` photos per day, evenly spread over the day's shots (0: all of them)."""
    by_day: dict[str, list[Photo]] = defaultdict(list)
    for p in photos:
        if p.date and is_image(p.src):
            by_day[p.date].append(p)
    out = []
    for ps in by_day.values():
        ps.sort(key=lambda p: p.ts)
        if per_day <= 0 or len(ps) <= per_day:
            out.extend(ps)
        else:
            step = len(ps) / per_day
            out.extend(ps[int(i * step + step / 2)] for i in range(per_day))
    return out


def classifier(tool: str | None) -> str | None:
    """Which classifier labels photos here: "vision" (the Swift helper), "mobilenet" (OpenCV), or None."""
    if tool:
        return "vision"
    return None if mobilenet_missing() else "mobilenet"


def mobilenet_missing() -> str | None:
    """None when MobileNet can run, else why not."""
    try:
        import cv2  # noqa: F401
        import numpy  # noqa: F401
    except ImportError:
        return "OpenCV isn't installed"
    if not os.path.exists(MOBILENET):
        return "the photo classifier isn't downloaded yet (it downloads with the build)"
    return None


def _load_cache(kind: str | None = None) -> dict[str, list]:
    """Labels found so far by one classifier (default: the one this computer uses)."""
    if kind is None:
        import imaging
        kind = classifier(imaging.swift_tool(quiet=True)) or "vision"
    path = CACHE_FILES[kind]
    cache = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                    cache[rec["key"]] = rec["labels"]
                except (ValueError, KeyError):
                    continue
    return cache


def label_photos(photos: list[Photo], tool: str | None, per_day: int = 4, batch: int = 200) -> dict[str, list]:
    """Labels for a per-day sample of photos (cached): Apple Vision with the Swift helper, else MobileNet."""
    kind = classifier(tool)
    if kind is None:
        print(f"  Labels are off: {mobilenet_missing()}.", file=sys.stderr)
        return {}
    cache = _load_cache(kind)
    chosen = sample(photos, per_day)
    todo = [p for p in chosen if photo_key(p) not in cache]
    print(f"  {len(chosen):,} photos sampled for labels, {len(chosen) - len(todo):,} already cached", file=sys.stderr)
    if todo:
        os.makedirs(CACHE_DIR, exist_ok=True)
        archives: dict[str, zipfile.ZipFile] = {}
        tmp = tempfile.mkdtemp(prefix="life-atlas-")
        run = _vision_batch if kind == "vision" else _mobilenet_batch()
        done = 0
        try:
            with open(CACHE_FILES[kind], "a", encoding="utf-8") as out:
                for start in range(0, len(todo), batch):
                    chunk = todo[start:start + batch]
                    path_to_key = {}
                    for i, p in enumerate(chunk):
                        if p.src[0] == "file":
                            path = p.src[1]
                        else:  # copy the one image out of the Takeout zip, under a safe temp name
                            zf = archives.get(p.src[1]) or archives.setdefault(p.src[1], zipfile.ZipFile(p.src[1]))
                            path = os.path.join(tmp, f"{start + i}{os.path.splitext(p.src[2])[1].lower()}")
                            with zf.open(p.src[2]) as src, open(path, "wb") as dst:
                                shutil.copyfileobj(src, dst)
                        path_to_key[path] = photo_key(p)
                    for path, labels in run(list(path_to_key), tool):
                        key = path_to_key.get(path)
                        if key is None:
                            continue
                        cache[key] = labels
                        out.write(json.dumps({"key": key, "labels": labels}) + "\n")
                    for path in path_to_key:
                        if path.startswith(tmp):
                            os.remove(path)
                    done += len(chunk)
                    print(f"  labeled {done:,} / {len(todo):,} photos on this computer", file=sys.stderr)
        finally:
            for zf in archives.values():
                zf.close()
            shutil.rmtree(tmp, ignore_errors=True)
    return {photo_key(p): cache[photo_key(p)] for p in chosen if photo_key(p) in cache}


def _vision_batch(paths: list[str], tool: str):
    """(path, labels) from Apple Vision, through the Swift helper."""
    result = subprocess.run([tool, "classify"], input="\n".join(paths) + "\n", capture_output=True, text=True,
                            encoding="utf-8", errors="replace")
    for line in result.stdout.splitlines():
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        yield rec.get("path"), rec.get("labels", [])


# MobileNet's labels, gathered into groups: the photo's chance of showing "a dog" is the sum over all breeds.
_GROUPS = {
    "dog": list(range(151, 269)), "cat": list(range(281, 286)), "horse": [339, 603],
    "bird": list(range(7, 25)) + list(range(80, 101)) + list(range(127, 147)),
    "car": [436, 468, 511, 609, 627, 656, 661, 717, 751, 817],
    "boat": [472, 484, 510, 554, 576, 625, 628, 724, 780, 814, 871, 914],
    "train": [466, 547, 565, 705, 820, 829], "flower": [985, 986], "fruit": list(range(948, 958)),
    "meal": list(range(924, 936)) + list(range(959, 966)) + [762, 923],
    "drink": [440, 441, 503, 504, 572, 907, 966, 967, 969],
    "skiing": [795, 796, 802, 450, 537, 803], "mountain": [970, 972, 979, 980, 672, 976],
    "beach": [978, 977, 973, 801, 983, 842, 445, 638, 639, 460],
    "lake": [975, 974], "sights": [698, 663, 497, 668, 832, 873, 483, 682, 442, 538, 821, 839, 888, 649, 863],
    "celebration": [417, 496, 607, 982, 645, 552], "concert": [819, 854, 546, 402, 541, 579, 650, 889, 486, 776, 498],
    "sport": [805, 430, 852, 752, 574, 722, 890, 768, 429, 981, 560, 671, 444, 543, 422, 602, 702, 416, 747],
    "work": [527, 620, 681, 664, 782, 624, 454, 453, 400, 667, 617, 713, 508, 878],
    "travel": [404, 405, 908, 466, 547, 820, 705, 757],
}


def _ident(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")


class MobileNet:
    """MobileNetV2 (ImageNet, 1,000 labels) with OpenCV's DNN module. Photos are read with Pillow, so HEIC works."""

    def __init__(self):
        import cv2
        import numpy as np
        self.cv2, self.np = cv2, np
        self.net = cv2.dnn.readNet(MOBILENET)
        with open(IMAGENET_LABELS, encoding="utf-8") as fh:
            self.idents = [_ident(x) for x in fh.read().splitlines()]
        self.mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        self.std = np.array([0.229, 0.224, 0.225], dtype=np.float32)

    def _pixels(self, path: str):
        import imaging
        pil = imaging.pillow()
        if not pil:
            return None
        image, image_ops, _ = pil
        with image.open(path) as im:
            im.draft("RGB", (320, 320))
            im = image_ops.exif_transpose(im).convert("RGB")
            w, h = im.size
            s = 256 / min(w, h)  # the short side to 256, then the middle 224 x 224, as in training
            im = im.resize((max(224, round(w * s)), max(224, round(h * s))), image.Resampling.BILINEAR)
            w, h = im.size
            left, top = (w - 224) // 2, (h - 224) // 2
            im = im.crop((left, top, left + 224, top + 224))
            arr = self.np.asarray(im, dtype=self.np.float32) / 255.0
        arr = (arr - self.mean) / self.std
        return arr.transpose(2, 0, 1)[self.np.newaxis].astype(self.np.float32)

    def labels(self, path: str) -> list:
        """[[ident, confidence, precise], ...], the surest first: like Apple Vision's, so the rest reads them alike."""
        blob = self._pixels(path)
        self.net.setInput(blob)
        logits = self.net.forward()[0].astype(self.np.float64)
        prob = self.np.exp(logits - logits.max())
        prob /= prob.sum()
        out = {}
        for k in self.np.argsort(prob)[::-1][:10]:
            if prob[k] < 0.03:
                break
            out[self.idents[k]] = float(prob[k])
        for group, members in _GROUPS.items():
            total = float(prob[members].sum())
            if total >= 0.1:
                out[group] = max(out.get(group, 0.0), total)
        ranked = sorted(out.items(), key=lambda kv: -kv[1])
        return [[ident, round(conf, 3), conf >= 0.6] for ident, conf in ranked]


def _mobilenet_batch():
    model: list = []

    def run(paths: list[str], _tool):
        if not model:
            model.append(MobileNet())
        for path in paths:
            try:
                yield path, model[0].labels(path)
            except Exception:  # noqa: BLE001 - an unreadable photo gets no labels, the rest go on
                yield path, []
    return run


def activities_of(labels: list) -> set[str]:
    found = set()
    for ident, confidence, precise in labels:
        cat = ID_TO_CATEGORY.get(ident)
        if cat is None:
            continue
        if precise or (confidence >= MIN_CONFIDENCE and ident not in NEEDS_PRECISION):
            found.add(cat)
    return found


SEARCH_CONFIDENCE = 0.3  # a label this sure makes a photo show up when you search for it
SEARCH_MAX = 8  # labels kept per photo, the surest first


def content_labels(labels: list) -> list[str]:
    """What is in a photo, for search: Vision's surer labels, the most confident first."""
    keep = [(conf, ident) for ident, conf, precise in labels
            if precise or (conf >= SEARCH_CONFIDENCE and ident not in NEEDS_PRECISION)]
    keep.sort(key=lambda x: -x[0])
    return [ident for _, ident in keep[:SEARCH_MAX]]


def day_activities(photos: list[Photo], labeled: dict[str, list]) -> dict[str, list[str]]:
    days: dict[str, set[str]] = defaultdict(set)
    for p in photos:
        if p.src and p.date:
            labels = labeled.get(photo_key(p))
            if labels:
                days[p.date] |= activities_of(labels)
    return {d: sorted(c) for d, c in days.items() if c}
