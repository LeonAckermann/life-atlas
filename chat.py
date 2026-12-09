"""The agent behind the chat: explores your life with you, and fixes groupings Life Atlas got wrong.

The chat is the home page, and sits at the bottom of the other views. Ask it
something ("what was I up to in 2019?", "show me my trips with Anna") and it
looks it up and shows the answer in the view that fits the question (the graph,
the timeline, the globe or the review): it selects the dots and opens their photos,
and you can keep refining ("only the summers"). Or tell
it what's wrong ("I never lived in Innsbruck, that was a long visit"): it looks
at the data, writes a correction to overrides.json, runs the build again and
says what changed. serve.py streams its replies to the page at /api/chat.

By default it runs on this computer: a local model (qwen3.5:4b-q4_K_M) in Ollama, which
speaks the Anthropic Messages API at localhost:11434, so nothing leaves the computer.
It needs Ollama (ollama.com) and the model, which Settings or the chat can download;
serve.py starts Ollama when the chat needs it. Settings can pick another local model.

Settings > AI & privacy can switch it to Claude (the Anthropic API), ChatGPT (the
OpenAI API) or any server that speaks the OpenAI API (LM Studio, llama.cpp, ...; see
llm.py). With a model on the internet, this is the one part of Life Atlas that sends
something off this computer: your chat messages and the facts it looks up (place
names, dates, trip names, people's names). Photos, notes and files are never sent.
Settings can also turn the chat off, or send people's names as "Person 1",
"Person 2", ... Claude and Ollama go through the `anthropic` package in .venv.
"""

from __future__ import annotations

import calendar
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.abspath(__file__))


def _use_project_venv() -> None:
    """Homebrew's python3 won't `pip install` into itself, so the setup puts the SDK in .venv here.
    Pick it up from there, so plain `python3 serve.py` (without the start script) keeps working."""
    v = sys.version_info
    for site in (os.path.join(ROOT, ".venv", "lib", f"python{v.major}.{v.minor}", "site-packages"),
                 os.path.join(ROOT, ".venv", "Lib", "site-packages")):  # macOS and Linux; Windows
        if os.path.isdir(site) and site not in sys.path:
            sys.path.append(site)


_use_project_venv()
import llm  # noqa: E402 - after the venv's packages are on the path

# the local model: Ollama on this computer, through its Anthropic-compatible /v1/messages. The default,
# qwen3.5:4b-q4_K_M (llama.cpp) over the default MLX build: on a 16 GB M5 it reads twice as fast and keeps the
# instructions between questions, so a new question starts in seconds instead of half a minute
LOCAL_URL = os.environ.get("LIFE_ATLAS_OLLAMA", "http://localhost:11434")
LOCAL_CTX = 32768  # tokens: the instructions, tools and timeline are ~6k, and every look-up adds to it
# Claude models that take the server-side refusal fallback (others would reject the field)
FALLBACK_MODELS = {"claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}


def local_run(model: str) -> str:
    """Ollama's Anthropic endpoint takes no context size, so a copy of the model carries it (same weights)."""
    return "life-atlas-" + re.sub(r"[^a-z0-9.\-]+", "-", model.lower()).strip("-")
MAX_ROUNDS = 16  # model calls per message, so a confused loop can't run forever
TUNING = {  # name: (type, minimum, maximum, what it means)
    "move_cost": (float, 3, 120, "photo-days somewhere else before it counts as a new home"),
    "min_home_days": (int, 3, 120, "photo-days a place needs before it can be a home"),
    "radius_km": (float, 2, 80, "photos within this distance form one place"),
    "max_trip_gap": (int, 0, 14, "days without photos that don't end a trip"),
}
DEFAULTS = {"move_cost": 15, "min_home_days": 15, "radius_km": 20, "max_trip_gap": 2}

SYSTEM = """You are the assistant inside Life Atlas, a local app that reconstructs where the user lived, \
where they travelled and who they were with, from their photos' dates, locations and face names. The chat is \
the app's home page, and it stays at the bottom of the screen in the other views. You help in two ways:

1. Explore. When the user asks about their life or asks to see something, the answer is one of the app's \
views, not text: call `show`, which selects dots and opens their photos, and write nothing, neither before \
nor after it. Your turn ends with show. Pick the view that answers the question best:
- graph: who and what belong together. "the trips I took with Anna", "who was with me in Lisbon?"
- timeline: when, how often, how long, in what order. "when did I last see Anna?", "how often did I go to \
Lisbon?", "what did I do in summer 2019?" It zooms to the time of the selection.
- globe: where and how far. "where have I been in Asia?", "show me my trips from Berlin on a map"
- stats: totals, rankings and records over the whole life, on the review of the whole life (the Review page with \
nothing selected). "how many countries have I been to?", "which year did I travel most?", "what was my longest \
trip?" It can't show a selection: leave select empty and pick the part to scroll to with `stat`.
- review: the story of one thing on a page: numbers, trips, who was there, firsts, moments and photos. "my 2023 \
in review", "tell me about my time in Innsbruck", "a recap of my trip to Japan", "summarize 2019 with Anna". Select \
the year, chapter, trip or person (and more to narrow it); an empty select shows the review of the whole life.
Photos of something ("my photos with dogs", "the cakes in 2023", "beach photos with Anna"): find_photos gives the \
labels; show the selection (or nothing) with about set to them, and the photo panel shows those photos.
"Replay my trip to Japan", "play last summer on the globe": select it and set replay; the globe plays it day by \
day with its photos.
A number about something specific ("how many times was I in Utrecht?", "how many trips did I take with \
Anna?", "how long did I live in Paris?") is not stats: look it up first (list_trips counts trips to a place, \
with a person or in a country; find_places and place_timeline count days), then show that thing, usually in \
the timeline, where each visit is lit, and put the number in `answer`: one short line such as "7 times, 2004 to \
2024: 5 trips and 2 day trips". Use answer whenever the question asks for a number, a date or a yes or no, and \
only then.
Firsts and lasts ("when did I first meet Anna?", "the last time I was in Japan"): list_people, find_places and \
list_trips give first and last days. Show the thing in the timeline with `zoom` around that day (a few weeks) and \
the date in answer ("First: 28 Aug 2019, in Leipzig").
Comparisons ("2019 vs 2023", "did I see Anna or Lena more?"): `select` is the first, `compare` the second. They \
show in the timeline as two rows, and answer gives the result with the numbers ("Anna: 56 days, Lena: 42").
Periods and gaps ("what happened in spring 2021?", "summer 2019"): summarize_period says what the photos show. \
Zoom the timeline to the period (select something only if the question names it) and sum it up in answer. When \
the photos are few, set note so the user can write down what happened then.
For a refinement, leave view out: it stays in the view the user is in (the <page> note names it), unless they \
ask for another ("on the globe", "when was that?") or the new question fits another one clearly better. From \
Home or the review of the whole life, pick by the question.
Pick the selection, and with `dots` only the kinds of dots the user asked about: "the trips I took with Anna" \
is person Anna with dots trips; "which countries was I in in 2019?" is year 2019 with dots countries; "who was \
with me in Lisbon?" is place Lisbon with dots people; "which countries have I been to?" is an empty selection, \
main countries, dots none. Leave dots out when the user names no kind ("show me 2019"). Look things up first \
only when you need to, to find which stay, trip or place they mean; show checks the names and tells you when \
one isn't found. The user then refines it ("only 2019", "and the people?", "without Anna"): the <page> note \
says what is shown now, so build on it: keep its parts and add, swap or drop one. An empty selection goes back \
to the overview. Answer in text only when no view can show the answer, or to ask which one they mean.

2. Fix. When the app grouped something wrongly, fix it with corrections that are saved in overrides.json \
and applied when the data is rebuilt. Only change something when the user says it is wrong or asks for the \
change: questions and "show me" requests only look things up.

How the app decides things:
- Places: photo locations within radius_km of each other form one place, named after the nearest sizeable \
town ("near X" when it is 25-60 km away).
- Homes: a pass over every calendar day. Each day photographed somewhere other than home costs 1, moving \
home costs move_cost. A place needs min_home_days photo-days before it can be a home. So a two-week holiday \
stays a trip, but a long stay (a semester abroad, months at the parents') can become a home.
- Trips: runs of days photographed away from home, bridging up to max_trip_gap days without photos, named \
after their destination.
- The app only knows days with photos. Quiet stretches are gaps, not evidence.

What you can change:
- mark_not_home: a place was never a home, or not between some dates. Its days become trips from the home \
around them.
- set_home: the user lived at a place from one date to another. Use it when a home is missing, starts or ends \
on the wrong date, or the wrong place was picked.
- merge_places and rename_place: two places that are one, or a wrong name.
- rename_person (which also merges two face groups that are one person) and hide_person.
- set_option: the detection settings, when a whole pattern is off (for example many short stays wrongly \
becoming homes: raise move_cost).
- remove_correction: undo an earlier correction (list_corrections shows them).
Corrections take effect only after rebuild. Make all the corrections a request needs, call rebuild once, then \
tell the user what changed.

How to work:
- Check before you answer or change: look up the place, the dates, the trips and the homes around them. For \
a correction, prefer the smallest one that fixes what the user described.
- If a request could mean different things (which of two stays, which dates), ask one short question \
instead of guessing.
- Dates are YYYY-MM-DD. Use place, trip and people names exactly as the tools list them.
- The <page> note says what the user is looking at; "this place", "here" or "these" refer to it.
- When you do write, use a few short sentences of plain text, in the user's language. After a rebuild, say \
what is now true (for example "Innsbruck is now a 9-month trip from Leipzig"); the page reloads with the \
new data after your reply.
- You can't see photos or the user's notes, and you can't change anything except these corrections."""


def _tool(name, description, props=None, required=()):
    return {
        "name": name, "description": description, "eager_input_streaming": True,
        "input_schema": {"type": "object", "properties": props or {}, "required": list(required),
                         "additionalProperties": False},
    }


STR = {"type": "string"}
VIEWS = {"graph": "map", "timeline": "timeline", "globe": "globe", "stats": "stats", "review": "review"}  # the tool's word: the page's
STAT_PARTS = {"records": "records", "photos per year": "photos-year", "days away per year": "away-year",  # = the cards in app.js
              "when trips start": "trip-month", "photos by weekday": "weekday", "time in each place lived": "lived",
              "countries": "countries", "countries by continent": "continents", "people": "people",
              "people over the chapters": "people-chapters", "activities": "activities"}
AROUND = {"places lived": "home", "cities": "cities", "trips": "trips", "people": "people",
          "activities": "activities", "countries": "countries", "years": "years"}
SHOW_KINDS = ("lived", "place", "trip", "person", "activity", "country", "year")
DATE = {"type": "string", "description": "YYYY-MM-DD (YYYY-MM also works)"}
ITEM = {"type": "object", "additionalProperties": False, "required": ["kind", "name"],  # one dot to select
        "properties": {"kind": {"type": "string", "enum": list(SHOW_KINDS)}, "name": STR, "when": DATE}}
TOOLS = [
    _tool("find_places", "Places matching a name or country, with their homes (stays), trips there, photo-days, "
          "first and last day seen and coordinates. An empty query lists the places with the most photo-days.",
          {"query": STR}),
    _tool("place_timeline", "Month by month for one place: photo-days there, and whether the app counted them as "
          "home or away (and which home it was). Use it to check dates before set_home or mark_not_home.",
          {"place": STR, "from": DATE, "to": DATE}, ["place"]),
    _tool("list_trips", "Trips, optionally only those to a place or a country, with a person, or between dates: "
          "how many, then each one's name, dates, home base, places, people.",
          {"place": STR, "country": STR, "with": {"type": "string", "description": "a person's name"},
           "from": DATE, "to": DATE}),
    _tool("list_people", "People (named face groups) with photo counts, first and last day, and main places.",
          {"query": STR}),
    _tool("summarize_period", "What the photos show from one date to another: photo-days, where (home or away), "
          "trips, countries, people and activities, what was new then (first time in a country, people seen for the "
          "first time) and the quiet stretches without photos.", {"from": DATE, "to": DATE}, ["from", "to"]),
    _tool("find_photos", "Photos by what is in them (on-device Vision labels such as dog, beach, birthday_cake, "
          "mountain, sushi): the matching labels with how many photos and days, when and where they are most. "
          "Only labeled photos count (a few per day unless the build labeled them all).",
          {"query": {"type": "string", "description": "one thing to look for, in English: dog, cake, snow"}}, ["query"]),
    _tool("list_corrections", "The corrections saved so far, each with an id for remove_correction."),
    _tool("mark_not_home", "The place was not a home: never, or only not between from and to.",
          {"place": STR, "from": DATE, "to": DATE, "note": {"type": "string", "description": "the user's reason"}},
          ["place"]),
    _tool("set_home", "The user lived at this place from one date to another (both inclusive).",
          {"place": STR, "from": DATE, "to": DATE}, ["place", "from", "to"]),
    _tool("merge_places", "Make several places one. The result keeps the name of `keep`.",
          {"keep": STR, "merge": {"type": "array", "items": STR, "minItems": 1}}, ["keep", "merge"]),
    _tool("rename_place", "Give a place another name.", {"place": STR, "new_name": STR}, ["place", "new_name"]),
    _tool("rename_person", "Rename a person. If new_name is already someone, the two become one person.",
          {"name": STR, "new_name": STR}, ["name", "new_name"]),
    _tool("hide_person", "Leave a person out of Life Atlas (for example the user themself).", {"name": STR}, ["name"]),
    _tool("set_option", "Change a detection setting for every place: " + "; ".join(
          f"{k} (default {DEFAULTS[k]}): {v[3]}" for k, v in TUNING.items()),
          {"name": {"type": "string", "enum": list(TUNING)}, "value": {"type": "number"}}, ["name", "value"]),
    _tool("remove_correction", "Undo a saved correction by its id from list_corrections.", {"id": STR}, ["id"]),
    _tool("show", "Show the answer on the user's screen: select dots in the graph, the timeline or the globe and "
          "open their photos, or open a review. This is the answer: the turn ends here, with no text. Several dots narrow it down, "
          "like the user clicking one after another: the photos that have all of them (lived Berlin + person "
          "Anna = photos with Anna from when the user lived in Berlin). Kinds: lived = the time the user lived at "
          "a place, trips from there included (`when`, a date in it, picks one stay of several); place = photos "
          "taken at a place; trip = by its name from list_trips (trips with the same name count as one); person; "
          "activity; country; year (name = YYYY). An empty select shows the overview. `dots`: which kinds of dots "
          "appear around the selection (or around the main dots): only the kinds the user asked about.",
          {"select": {"type": "array", "maxItems": 6, "items": ITEM},
           "dots": {"type": "array", "items": {"type": "string", "enum": list(AROUND)},
                    "description": "the kinds of dots around the selection; leave out for the user's own choice"},
           "view": {"type": "string", "enum": list(VIEWS),
                    "description": "the view that answers the question: graph for who and what belong together, "
                                   "timeline for when and how often, globe for where and how far, stats for totals, "
                                   "rankings and records over the whole life (the review of the whole life, at a part), "
                                   "review for the story of one year, chapter, trip or person on a page. Leave out to stay "
                                   "in the view the user is in (the graph when that is Home or Review)"},
           "stat": {"type": "string", "enum": list(STAT_PARTS),
                    "description": "with view stats: the part of the whole life's review to scroll to. Records: longest trip, farthest from home, "
                                   "most visited, longest at one home, busiest photo day, longest photo streak, quietest "
                                   "stretch, most time away, most countries in a year, most days together, favourite "
                                   "month to travel, distance on trips"},
           "main": {"type": "string", "enum": list(AROUND),
                    "description": "with nothing selected: the main dots of the graph (default places lived)"},
           "photos": {"type": "boolean", "description": "open the photo panel for the selection (default true)"},
           "zoom": {"type": "object", "additionalProperties": False, "required": ["from", "to"],
                    "properties": {"from": DATE, "to": DATE},
                    "description": "timeline only: zoom to these dates instead of to the whole selection"},
           "compare": {"type": "array", "maxItems": 6, "items": ITEM,
                       "description": "a second selection to compare with the first, as two rows in the timeline"},
           "note": {"type": "boolean", "description": "with zoom, when the photos are few: offer the user to write a "
                                                      "note about that time"},
           "about": {"type": "array", "maxItems": 4, "items": STR,
                     "description": "labels from find_photos: the photo panel shows only the selection's photos with "
                                    "them (\"photos of my dog in 2023\"). With an empty select, all photos with them"},
           "replay": {"type": "boolean", "description": "play the selection on the globe, day by day with its photos "
                                                        "(\"replay my trip to Japan\"). Best for a trip or a few weeks"},
           "answer": {"type": "string",
                      "description": "only when the question asks for a number, a date or a yes or no: the answer in "
                                     "one short line, shown above the view's name in the chat (\"7 times, 2004 to 2024: "
                                     "5 trips and 2 day trips\"). Look it up before you show it."}},
          ["select"]),
    _tool("rebuild", "Apply the saved corrections: runs the build again (seconds to a few minutes) and returns "
          "the homes before and after."),
]
# the same tools for the local model, without what only the Anthropic API knows
LOCAL_TOOLS = [{k: v for k, v in t.items() if k != "eager_input_streaming"} for t in TOOLS]
READ_ONLY = {"find_places", "place_timeline", "list_trips", "list_people", "list_corrections", "summarize_period",
             "find_photos"}


class ToolError(Exception):
    """A problem the model should hear about and can fix (unknown place, bad date, ...)."""


class NoBuild(Exception):
    """data/last-build.json is missing, so there is no way to run the build again from here."""


BUILD_LOCK = threading.Lock()  # one build at a time: the chat's and the Settings panel's


def run_build(atlas, emit=lambda event: None, argv: list | None = None) -> tuple[int, list[str]]:
    """Run the build again the way it was last run (or with `argv`: a first build from the setup screen), with the
    saved corrections. Hold BUILD_LOCK. Returns the exit code and the output; progress lines go to emit."""
    info = {"argv": argv, "cwd": atlas.root} if argv is not None else atlas.build_args()
    if not info:
        raise NoBuild()
    argv = list(info["argv"])
    settings = atlas.overrides().get("settings") or {}
    for key in settings:  # a setting from the chat or Settings replaces the same flag from the command line
        flag = "--" + key.replace("_", "-")
        if flag in argv[:-1]:
            i = argv.index(flag)
            del argv[i:i + 2]
    cmd = [sys.executable, os.path.join(atlas.root, "pipeline", "build.py"), *argv]
    cwd = info.get("cwd") if os.path.isdir(info.get("cwd") or "") else atlas.root
    proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                            encoding="utf-8", errors="replace",  # Windows consoles aren't UTF-8 by default
                            env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"})
    log = []
    for line in proc.stdout:
        line = line.rstrip()
        log.append(line)
        if line.strip() and not line.startswith((" ", "->")) and not line[0].isdigit():
            emit({"type": "progress", "text": line.strip()[:120]})
    return proc.wait(), log


re_year = re.compile(r"\d{4}")
_ONE_DAY = timedelta(days=1)
MONTHS_AND_DAYS = {w.lower() for w in [*calendar.month_name[1:], *calendar.month_abbr[1:],
                                        *calendar.day_name, *calendar.day_abbr]}


class Names:
    """Settings > Privacy with "Send people's names" off: names leave this computer as "Person 1", "Person 2",
    ... (numbered once per conversation), and turn back into the real names before the page shows them."""
    HOLD = re.compile(r"P(?:e(?:r(?:s(?:o(?:n(?: \d*)?)?)?)?)?)?$")  # the start of a label, cut off mid-stream

    def __init__(self):
        self.fwd: dict[str, str] = {}
        self.rev: dict[str, str] = {}
        self.rx = self.rx_user = None
        self.buf = ""

    def extend(self, names) -> None:
        new = [n for n in dict.fromkeys(names) if n and n not in self.fwd]
        if not new:
            return
        for n in new:
            self.fwd[n] = f"Person {len(self.fwd) + 1}"
            self.rev[self.fwd[n]] = n

        def rx(ns):
            ns = sorted(ns, key=len, reverse=True)  # "Anna Schmidt" before "Anna"
            return re.compile("|".join(rf"(?<!\w){re.escape(n)}(?!\w)" for n in ns)) if ns else None
        self.rx = rx(list(self.fwd))
        self.rx_user = rx([n for n in self.fwd if n.lower() not in MONTHS_AND_DAYS])  # "in May" stays a month

    def out(self, text: str, user: bool = False) -> str:
        rx = self.rx_user if user else self.rx
        return rx.sub(lambda m: self.fwd[m[0]], text) if rx and text else text

    def back(self, text: str) -> str:
        return re.sub(r"Person \d+", lambda m: self.rev.get(m[0], m[0]), text) if text else text

    def back_args(self, args):
        if isinstance(args, str):
            return self.back(args)
        if isinstance(args, list):
            return [self.back_args(x) for x in args]
        if isinstance(args, dict):
            return {k: self.back_args(v) for k, v in args.items()}
        return args

    def stream(self, emit):
        """emit, with labels in streamed text turned back into names (a label can arrive in pieces)."""
        def out(event: dict) -> None:
            if event.get("type") == "text":
                self.buf += event["text"]
                m = self.HOLD.search(self.buf)
                cut = m.start() if m else len(self.buf)
                ready, self.buf = self.buf[:cut], self.buf[cut:]
                if ready:
                    emit({"type": "text", "text": self.back(ready)})
                return
            if event.get("type") == "reset":
                self.buf = ""
            elif self.buf:
                emit({"type": "text", "text": self.back(self.buf)})
                self.buf = ""
            emit(event)
        return out


# ---------------------------------------------------------------- data on disk

def _read_js(path: str, var: str):
    with open(path, encoding="utf-8") as fh:
        s = fh.read()
    i = s.index(f"window.{var} =") + len(f"window.{var} =")
    return json.loads(s[i:].strip().rstrip(";"))


def _day(s, end=False) -> str | None:
    """YYYY-MM-DD, or YYYY-MM / YYYY widened to the first (or last) day."""
    if s in (None, ""):
        return None
    s = str(s).strip()
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
            return date.fromisoformat(s).isoformat()
        if re.fullmatch(r"\d{4}-\d{2}", s):
            y, m = int(s[:4]), int(s[5:])
            return date(y, m, calendar.monthrange(y, m)[1] if end else 1).isoformat()
        if re.fullmatch(r"\d{4}", s):
            return f"{s}-12-31" if end else f"{s}-01-01"
    except ValueError:
        pass
    raise ToolError(f"{s!r} is not a date: use YYYY-MM-DD")


class Atlas:
    """The built story (web/data.js) and the corrections file, as the last build used them."""

    def __init__(self, root: str = ROOT):
        self.root = root
        self.last_build = os.path.join(root, "data", "last-build.json")
        self._story, self._mtime = None, None

    def build_args(self) -> dict | None:
        try:
            with open(self.last_build, encoding="utf-8") as fh:
                info = json.load(fh)
        except (OSError, ValueError):
            return None
        # The build saves full paths. If the app folder was moved since, paths inside the old folder
        # point at the same files here, so the data, the corrections and a rebuild stay in this folder.
        old = os.path.normpath(info.get("cwd") or self.root)
        if old != os.path.normpath(self.root):
            def moved(arg):
                if not isinstance(arg, str):
                    return arg
                key, eq, path = arg.partition("=") if arg.startswith("--") else ("", "", arg)
                if path == old or path.startswith(old + os.sep):
                    path = self.root + path[len(old):]
                return key + eq + path
            info["argv"] = [moved(a) for a in info.get("argv", [])]
            info["cwd"] = self.root
        return info

    def _arg(self, flag: str, default: str) -> str:
        argv = (self.build_args() or {}).get("argv", [])
        return argv[argv.index(flag) + 1] if flag in argv[:-1] else default

    @property
    def data_js(self) -> str:
        return self._arg("--out", os.path.join(self.root, "web", "data.js"))

    @property
    def overrides_path(self) -> str:
        return self._arg("--overrides", os.path.join(self.root, "overrides.json"))

    def story(self) -> dict:
        mtime = os.path.getmtime(self.data_js)
        if mtime != self._mtime:
            self._story, self._mtime = _read_js(self.data_js, "LIFE_ATLAS"), mtime
        return self._story

    @property
    def photos_js(self) -> str:
        return self._arg("--photos-out", os.path.join(self.root, "web", "photos.js"))

    def photo_labels(self) -> tuple[list[str], list]:
        """(the label names, the photo rows) from web/photos.js; empty when it has no labels."""
        try:
            mtime = os.path.getmtime(self.photos_js)
        except OSError:
            return [], []
        if getattr(self, "_ph_mtime", None) != mtime:
            p = _read_js(self.photos_js, "LIFE_ATLAS_PHOTOS")
            self._ph = (p.get("labels") or [], p.get("photos") or [], p.get("places") or {})
            self._ph_mtime = mtime
        return self._ph[0], self._ph[1]

    def overrides(self) -> dict:
        try:
            with open(self.overrides_path, encoding="utf-8") as fh:
                data = json.load(fh)
            return data if isinstance(data, dict) else {}
        except FileNotFoundError:
            return {}

    def save(self, data: dict) -> None:
        data = {k: v for k, v in data.items() if v not in ({}, [], None)}
        tmp = self.overrides_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp, self.overrides_path)

    # ------------------------------------------------------------ lookups
    def place(self, name: str) -> dict:
        s = self.story()
        q = str(name or "").strip().lower()
        if not q:
            raise ToolError("Which place? Give its name.")
        full = lambda p: f"{p['name']}, {p['country']}".lower()  # noqa: E731
        hits = [p for p in s["places"] if p["name"].lower() == q or full(p) == q]
        if not hits:
            hits = [p for p in s["places"] if q in p["name"].lower()]
        if len(hits) == 1 or (hits and all(h["name"] == hits[0]["name"] for h in hits)):
            return max(hits, key=lambda p: p["photos"])
        if hits:
            raise ToolError(f"{name!r} could mean: " + "; ".join(self._pline(p) for p in hits[:8]))
        raise ToolError(f"No place called {name!r}. Use find_places to look it up.")

    def person(self, name: str) -> dict:
        q = str(name or "").strip().lower()
        hits = [p for p in self.story()["people"] if p["name"].lower() == q]
        if not hits:
            hits = [p for p in self.story()["people"] if q and q in p["name"].lower()]
        if len(hits) == 1:
            return hits[0]
        raise ToolError(f"{name!r} could mean: {', '.join(p['name'] for p in hits[:10])}" if hits
                        else f"Nobody called {name!r}. Use list_people.")

    def country(self, name: str) -> str:
        q = str(name or "").strip().lower()
        names = [c for c, _ in self.story()["countries"]]
        hits = [c for c in names if c.lower() == q] or [c for c in names if q and q in c.lower()]
        if len(hits) == 1:
            return hits[0]
        raise ToolError(f"{name!r} could mean: {', '.join(hits[:10])}" if hits
                        else f"No photos in a country called {name!r}. Countries: {', '.join(names[:40])}")

    def all_names(self) -> list[str]:
        """Everyone the chat could mention: people in the story, and names in corrections (renamed, hidden, you)."""
        o = self.overrides()
        rename = o.get("rename_people") or {}
        return [*(p["name"] for p in self.story()["people"]), *rename, *rename.values(),
                *(o.get("hide_people") or []), *([o["me"]] if isinstance(o.get("me"), str) else [])]

    def ref(self, p: dict) -> dict:
        """How a correction remembers a place: name and coordinates (ids change between builds)."""
        return {"place": p["name"], "lat": round(p["lat"], 3), "lon": round(p["lon"], 3)}

    def _pline(self, p: dict) -> str:
        return f"{p['name']} ({p['country'] or '?'}, {p['photoDays']} photo-days, {p['lat']:.2f},{p['lon']:.2f})"

    def homes(self) -> list[str]:
        s = self.story()
        name = {p["id"]: p["name"] for p in s["places"]}
        return [f"{name.get(per['placeId'], '?')}: {per['start']} to {per['end']} ({per['days']} days, "
                f"photos on {per['photoDays']} days, {per['homeDays']} of them at home, {len(per['tripIds'])} trips)"
                for per in s["periods"]]

    def summary(self) -> str:
        s = self.story()
        meta = s.get("meta", {})
        params = meta.get("params", {})
        lines = [f"Photos {s['range'][0]} to {s['range'][1]}, {meta.get('stats', {}).get('photos', '?')} photos, "
                 f"built {meta.get('generated', '?')}" + (" (demo data)" if meta.get("demo") else "") + ".",
                 "Settings: " + ", ".join(f"{k}={params.get(c, DEFAULTS[k])}" for k, c in
                                          (("move_cost", "moveCost"), ("min_home_days", "minHomeDays"),
                                           ("radius_km", "radiusKm"), ("max_trip_gap", "maxTripGap"))) + ".",
                "", "Homes, in order:"]
        lines += [f"{i + 1}. {h}" for i, h in enumerate(self.homes())]
        top = sorted(s["places"], key=lambda p: -p["photoDays"])[:25]
        lines += ["", "Places with the most photo-days:"] + [f"- {self._pline(p)}" for p in top]
        lines += ["", "People (most days first): " + ", ".join(f"{p['name']} ({p['days']} days)" for p in s["people"][:25])]
        lines += ["Activities: " + ", ".join(f"{a} ({n} days)" for a, n in s["activities"][:12])]
        lines += [f"{len(s['trips'])} trips, {len(s['places'])} places, {len(s['countries'])} countries.", ""]
        lines += ["Corrections saved so far:"] + (self.corrections() or ["none"])
        return "\n".join(lines)

    def corrections(self) -> list[str]:
        o = self.overrides()
        out = []
        span = lambda e: f" from {e.get('from') or 'the start'} to {e.get('to') or 'the end'}" if e.get("from") or e.get("to") else ""  # noqa: E731
        for i, e in enumerate(o.get("not_home") or []):
            out.append(f"[not_home#{i}] {e.get('place')} is not a home{span(e)}")
        for i, e in enumerate(o.get("homes") or []):
            out.append(f"[homes#{i}] home is {e.get('place')}{span(e)}")
        for i, g in enumerate(o.get("merge_places") or []):
            src = ", ".join(r.get("place", "?") if isinstance(r, dict) else str(r) for r in g.get("from", []))
            into = g.get("into", {})
            out.append(f"[merge_places#{i}] {src} merged into {into.get('place') if isinstance(into, dict) else into}")
        for k, v in (o.get("rename_places") or {}).items():
            out.append(f"[rename_places:{k}] place {k} is called {v}")
        for k, v in (o.get("rename_people") or {}).items():
            out.append(f"[rename_people:{k}] {k} is {v}")
        for k in o.get("hide_people") or []:
            out.append(f"[hide_people:{k}] {k} is hidden")
        for k, v in (o.get("settings") or {}).items():
            out.append(f"[settings:{k}] {k} = {v}")
        for k, v in (o.get("day_labels") or {}).items():
            out.append(f"[day_labels:{k}] {k}: {', '.join(v)}")
        return out


# ---------------------------------------------------------------- tools

class Tools:
    def __init__(self, atlas: Atlas, emit):
        self.a = atlas
        self.emit = emit
        self.rebuilt = False

    def run(self, name: str, args: dict) -> str:
        fn = getattr(self, "t_" + name, None)
        if fn is None:
            raise ToolError(f"There is no tool {name!r}.")
        return fn(**args)

    def _note(self, text: str) -> None:
        self.emit({"type": "action", "text": text})

    def _edit(self, change) -> dict:
        o = self.a.overrides()
        change(o)
        self.a.save(o)
        return o

    # ------------------------------------------------------------ reading
    def t_find_places(self, query: str = "") -> str:
        s = self.a.story()
        q = query.strip().lower()
        hits = [p for p in s["places"] if not q or q in p["name"].lower() or q in (p["country"] or "").lower()]
        hits.sort(key=lambda p: -p["photoDays"])
        if not hits:
            return f"No place matches {query!r}."
        days_at: dict[int, list[str]] = {}
        for row in s["days"]:
            if "p" in row:
                days_at.setdefault(row["p"], []).append(row["d"])
        out = []
        countries = {p["country"] for p in hits if p["country"] and p["country"].lower() == q}
        for c in sorted(countries):  # asked for a country: its first and last day too
            ids = {p["id"] for p in s["places"] if p["country"] == c}
            seen = [row["d"] for row in s["days"] if row.get("p") in ids]
            if seen:
                out.append(f"{c}: photos on {len(seen)} days, first {seen[0]}, last {seen[-1]}, {len(ids)} places")
        for p in hits[:15]:
            stays = [f"{x['start']} to {x['end']}" for x in s["periods"] if x["placeId"] == p["id"]]
            trips = [t for t in s["trips"] if p["id"] in t["placeIds"]]
            seen = days_at.get(p["id"], [])
            out.append(self.a._pline(p) + (f"; home {', '.join(stays)}" if stays else "; never a home")
                       + (f"; {len(trips)} trips there" if trips else "")
                       + (f"; seen {seen[0]} to {seen[-1]}" if seen else ""))
        return "\n".join(out) + (f"\n(+{len(hits) - 15} more)" if len(hits) > 15 else "")

    def t_place_timeline(self, place: str, **kw) -> str:
        p = self.a.place(place)
        s = self.a.story()
        lo, hi = _day(kw.get("from")), _day(kw.get("to"), end=True)
        name = {x["id"]: x["name"] for x in s["places"]}
        home_of = [(per["start"], per["end"], name.get(per["placeId"], "?")) for per in s["periods"]]
        months: dict[str, list[int]] = {}
        for row in s["days"]:
            d = row["d"]
            if row.get("p") != p["id"] or (lo and d < lo) or (hi and d > hi):
                continue
            m = months.setdefault(d[:7], [0, 0])
            m[1 if row.get("away") else 0] += 1
        if not months:
            return f"No photo-days at {p['name']} in that range."
        lines = [f"{p['name']} by month (photo-days counted at home / away; home that month):"]
        for m, (home, away) in sorted(months.items()):
            mid = m + "-15"
            h = next((n for a, b, n in home_of if a <= mid <= b), "?")
            lines.append(f"{m}: {home} home, {away} away; home: {h}")
        return "\n".join(lines[:80]) + ("\n(cut at 80 months: narrow the dates)" if len(lines) > 80 else "")

    def t_list_trips(self, place: str = "", country: str = "", **kw) -> str:
        s = self.a.story()
        name = {x["id"]: x["name"] for x in s["places"]}
        lo, hi = _day(kw.get("from")), _day(kw.get("to"), end=True)
        pid = self.a.place(place)["id"] if place else None
        cc = self.a.country(country) if country else None
        who = self.a.person(kw["with"])["name"] if kw.get("with") else None
        trips = [t for t in s["trips"] if (pid is None or pid in t["placeIds"])
                 and (cc is None or cc in (t.get("countries") or []))
                 and (who is None or any(n == who for n, _ in t["people"]))
                 and (not lo or t["end"] >= lo) and (not hi or t["start"] <= hi)]
        if not trips:
            return "No trips match."
        day = sum(1 for t in trips if t["days"] <= 1)
        head = (f"{len(trips)} trip{'s' * (len(trips) != 1)} ({len(trips) - day} longer, {day} day trip{'s' * (day != 1)}), "
                f"{trips[0]['start']} to {trips[-1]['end']}:")
        lines = [head] + [f"{t['name']}: {t['start']} to {t['end']} ({t['days']} days) from {name.get(t['baseId'], '?')}; "
                 f"places: {', '.join(name.get(i, '?') for i in t['placeIds']) or '-'}"
                 + (f"; with {', '.join(n for n, _ in t['people'][:4])}" if t["people"] else "") for t in trips[:40]]
        return "\n".join(lines) + (f"\n(+{len(trips) - 40} more: narrow the dates)" if len(trips) > 40 else "")

    def t_list_people(self, query: str = "") -> str:
        s = self.a.story()
        name = {x["id"]: x["name"] for x in s["places"]}
        q = query.strip().lower()
        people = [p for p in s["people"] if not q or q in p["name"].lower()]
        if not people:
            return f"Nobody matches {query!r}."
        return "\n".join(f"{p['name']}: {p['photos']} photos on {p['days']} days, {p['first']} to {p['last']}; "
                         f"mostly at {', '.join(name.get(i, '?') for i, _ in p['places'][:3])}" for p in people[:30])

    def t_find_photos(self, query: str) -> str:
        vocab, rows = self.a.photo_labels()
        if not vocab:
            return "The photos have no content labels (the build ran without --labels), so they can't be searched by content."
        q = str(query or "").strip().lower().replace(" ", "_")
        if not q:
            raise ToolError("What should be in the photos? Give one word, like dog or beach.")
        stem = q[:-1] if len(q) > 3 and q.endswith("s") else q
        hits = [k for k, name in enumerate(vocab) if name == q or q in name.split("_") or stem in name.split("_")
                or (len(stem) >= 4 and any(part.startswith(stem) for part in name.split("_")))]
        labeled = sum(1 for r in rows if len(r) > 5)
        if not hits:
            near = [name for name in vocab if stem[:3] and name.startswith(stem[:3])][:12]
            return (f"No label matches {query!r}." + (f" Labels that start alike: {', '.join(near)}." if near else "")
                    + f" ({labeled:,} of {len(rows):,} photos are labeled.)")
        places = self.a._ph[2]
        out = []
        for k in hits[:8]:
            mine = [r for r in rows if len(r) > 5 and k in r[5]]
            days = sorted({r[0] for r in mine})
            years, where = {}, {}
            for r in mine:
                years[r[0][:4]] = years.get(r[0][:4], 0) + 1
                if r[1] >= 0:
                    where[r[1]] = where.get(r[1], 0) + 1
            top_years = ", ".join(f"{y} ({n})" for y, n in sorted(years.items(), key=lambda x: -x[1])[:4])
            top_where = ", ".join(f"{places.get(str(p), '?')} ({n})" for p, n in sorted(where.items(), key=lambda x: -x[1])[:4])
            out.append(f"{vocab[k]}: {len(mine)} photos on {len(days)} days" + (f", {days[0]} to {days[-1]}" if days else "")
                       + (f"; most in {top_years}" if top_years else "") + (f"; at {top_where}" if top_where else ""))
        return "\n".join(out) + f"\n({labeled:,} of {len(rows):,} photos are labeled.)"

    def t_summarize_period(self, **kw) -> str:
        s = self.a.story()
        lo, hi = _day(kw.get("from")), _day(kw.get("to"), end=True)
        if not lo or not hi or lo > hi:
            raise ToolError("Give from and to as dates, from before to.")
        name = {x["id"]: x["name"] for x in s["places"]}
        country = {x["id"]: x["country"] for x in s["places"]}
        days = [r for r in s["days"] if lo <= r["d"] <= hi]
        n_days = (date.fromisoformat(hi) - date.fromisoformat(lo)).days + 1
        if not days:
            return f"No photos at all from {lo} to {hi} ({n_days} days)."
        homes = [f"{name.get(p['placeId'], '?')} ({max(p['start'], lo)} to {min(p['end'], hi)})"
                 for p in s["periods"] if p["start"] <= hi and p["end"] >= lo]
        at, people, acts, cs = {}, {}, {}, {}
        for r in days:
            if "p" in r:
                at[r["p"]] = at.get(r["p"], 0) + 1
                c = country.get(r["p"])
                if c:
                    cs[c] = cs.get(c, 0) + 1
            for n in r.get("pe", []):
                people[n] = people.get(n, 0) + 1
            for a in r.get("ac", []):
                acts[a] = acts.get(a, 0) + 1
        away = sum(1 for r in days if r.get("away"))
        trips = [t for t in s["trips"] if t["start"] <= hi and t["end"] >= lo]
        first_c = {}
        for r in s["days"]:  # sorted by date: the first day in each country
            c = country.get(r.get("p"))
            if c and c not in first_c:
                first_c[c] = r["d"]
        new_c = sorted(c for c, d in first_c.items() if lo <= d <= hi)
        new_p = sorted(p["name"] for p in s["people"] if lo <= p["first"] <= hi)
        quiet, prev = [], date.fromisoformat(lo) - _ONE_DAY
        for d in [date.fromisoformat(r["d"]) for r in days] + [date.fromisoformat(hi) + _ONE_DAY]:
            gap = (d - prev).days - 1
            if gap >= 14:
                quiet.append((gap, (prev + _ONE_DAY).isoformat(), (d - _ONE_DAY).isoformat()))
            prev = d
        quiet.sort(reverse=True)
        top = lambda m, k=8: ", ".join(f"{x} ({n} days)" for x, n in sorted(m.items(), key=lambda kv: -kv[1])[:k])  # noqa: E731
        lines = [f"{lo} to {hi} ({n_days} days): photos on {len(days)} days ({sum(r['n'] for r in days)} photos), "
                 f"{away} of them away from home. First photo {days[0]['d']}, last {days[-1]['d']}.",
                 "Lived in: " + ("; ".join(homes) or "-"),
                 "Places: " + (top({name.get(k, '?'): v for k, v in at.items()}) or "-"),
                 "Countries: " + (top(cs) or "-"),
                 f"Trips ({len(trips)}): " + ("; ".join(f"{t['name']} {t['start']} to {t['end']}" for t in trips[:15])
                                               or "-") + (f" (+{len(trips) - 15} more)" if len(trips) > 15 else ""),
                 "People: " + (top(people) or "-"),
                 "Activities: " + (top(acts, 6) or "-"),
                 "New then: " + ("; ".join(filter(None, [f"first time in {', '.join(new_c)}" if new_c else "",
                                                          f"first photos with {', '.join(new_p[:10])}" if new_p else ""]))
                                 or "nothing"),
                 "Quiet stretches (2+ weeks without photos): "
                 + ("; ".join(f"{a} to {b} ({g} days)" for g, a, b in quiet[:5]) or "none")]
        return "\n".join(lines)

    def t_list_corrections(self) -> str:
        return "\n".join(self.a.corrections()) or "No corrections yet."

    # ------------------------------------------------------------ changing
    def t_mark_not_home(self, place: str, note: str = "", **kw) -> str:
        p = self.a.place(place)
        lo, hi = _day(kw.get("from")), _day(kw.get("to"), end=True)
        if lo and hi and lo > hi:
            raise ToolError("from is after to.")
        entry = {**self.a.ref(p), **({"from": lo} if lo else {}), **({"to": hi} if hi else {}),
                 **({"note": note[:200]} if note else {})}
        self._edit(lambda o: o.setdefault("not_home", []).append(entry))
        when = f" between {lo or 'the start'} and {hi or 'the end'}" if lo or hi else ""
        self._note(f"{p['name']} won't count as a home{when}")
        was = any(x["placeId"] == p["id"] for x in self.a.story()["periods"])
        return f"Saved: {p['name']} is not a home{when}." + ("" if was else " (It isn't a home right now either.)")

    def t_set_home(self, place: str, **kw) -> str:
        p = self.a.place(place)
        lo, hi = _day(kw.get("from")), _day(kw.get("to"), end=True)
        if not lo or not hi:
            raise ToolError("set_home needs both from and to.")
        if lo > hi:
            raise ToolError("from is after to.")
        def change(o):
            homes = o.setdefault("homes", [])
            homes[:] = [h for h in homes if not (h.get("from", "") <= hi and h.get("to", "") >= lo)]  # newest wins
            homes.append({**self.a.ref(p), "from": lo, "to": hi})
        self._edit(change)
        self._note(f"Home is {p['name']} from {lo} to {hi}")
        return f"Saved: home is {p['name']} from {lo} to {hi}."

    def t_merge_places(self, keep: str, merge: list) -> str:
        k = self.a.place(keep)
        others = [self.a.place(m) for m in merge]
        others = [o for o in others if o["id"] != k["id"]]
        if not others:
            raise ToolError("Nothing to merge: those are the same place.")
        group = {"into": self.a.ref(k), "from": [self.a.ref(o) for o in others]}
        self._edit(lambda o: o.setdefault("merge_places", []).append(group))
        self._note(f"{', '.join(o['name'] for o in others)} merged into {k['name']}")
        return f"Saved: {', '.join(o['name'] for o in others)} will be part of {k['name']}."

    def t_rename_place(self, place: str, new_name: str) -> str:
        p = self.a.place(place)
        new = new_name.strip()[:80]
        if not new:
            raise ToolError("The new name is empty.")
        self._edit(lambda o: o.setdefault("rename_places", {}).__setitem__(p["name"], new))
        self._note(f"{p['name']} renamed to {new}")
        return f"Saved: {p['name']} will be called {new}."

    def t_rename_person(self, name: str, new_name: str) -> str:
        p = self.a.person(name)
        new = new_name.strip()[:80]
        if not new or new == p["name"]:
            raise ToolError("Give a different new name.")
        exists = any(x["name"] == new for x in self.a.story()["people"])
        self._edit(lambda o: o.setdefault("rename_people", {}).__setitem__(p["name"], new))
        self._note(f"{p['name']} merged into {new}" if exists else f"{p['name']} renamed to {new}")
        return f"Saved: {p['name']} will be " + (f"merged with {new}." if exists else f"called {new}.")

    def t_hide_person(self, name: str) -> str:
        p = self.a.person(name)
        def change(o):
            hidden = o.setdefault("hide_people", [])
            if p["name"] not in hidden:
                hidden.append(p["name"])
        self._edit(change)
        self._note(f"{p['name']} hidden")
        return f"Saved: {p['name']} will be left out."

    def t_set_option(self, name: str, value) -> str:
        if name not in TUNING:
            raise ToolError(f"Unknown setting {name!r}.")
        kind, lo, hi, what = TUNING[name]
        try:
            v = kind(value)
        except (TypeError, ValueError):
            raise ToolError(f"{value!r} is not a number.") from None
        if not lo <= v <= hi:
            raise ToolError(f"{name} must be between {lo} and {hi}.")
        self._edit(lambda o: o.setdefault("settings", {}).__setitem__(name, v))
        self._note(f"{name.replace('_', ' ')} set to {v:g}")
        return f"Saved: {name} = {v:g} ({what})."

    def t_remove_correction(self, id: str) -> str:  # noqa: A002 - the model's word for it
        m = re.fullmatch(r"(not_home|homes|merge_places)#(\d+)|(rename_places|rename_people|hide_people|settings|day_labels):(.+)",
                         str(id).strip().strip("[]"))
        if not m:
            raise ToolError(f"{id!r} is not an id from list_corrections.")
        o = self.a.overrides()
        if m[1]:
            items = o.get(m[1]) or []
            i = int(m[2])
            if i >= len(items):
                raise ToolError(f"There is no {id}. Call list_corrections again (ids shift after a removal).")
            items.pop(i)
        else:
            sect, key = m[3], m[4]
            box = o.get(sect)
            if isinstance(box, dict) and key in box:
                del box[key]
            elif isinstance(box, list) and key in box:
                box.remove(key)
            else:
                raise ToolError(f"There is no {id}.")
        self.a.save(o)
        self._note(f"Removed correction {id}")
        return f"Removed {id}. Ids of the remaining corrections may have shifted."

    # ------------------------------------------------------------ showing
    def _tag(self, item: dict, s: dict) -> tuple[str, str]:
        """One item of a selection -> (the page's tag, how to say it)."""
        kind, name, when = item["kind"], str(item["name"]).strip(), item.get("when")
        if kind in ("lived", "place"):
            p = self.a.place(name)
            stays = [x for x in s["periods"] if x["placeId"] == p["id"]]
            if kind == "place":
                return f"city:{p['id']}", f"photos taken in {p['name']}"
            if not stays:
                raise ToolError(f"{p['name']} was never a home. For the photos taken there, use kind place.")
            if when:
                d = _day(when)
                stay = next((x for x in stays if x["start"] <= d <= x["end"]), None)
                if stay is None:
                    raise ToolError(f"The user didn't live in {p['name']} on {d}. Stays there: "
                                    + "; ".join(f"{x['start']} to {x['end']}" for x in stays))
                tag = f"stay:{stay['id']}" if len(stays) > 1 else f"home:{p['id']}"
                return tag, f"lived in {p['name']} {stay['start']} to {stay['end']}"
            return f"home:{p['id']}", f"lived in {p['name']}"
        if kind == "trip":
            q = name.lower()
            found = sorted({t["name"] for t in s["trips"] if t["name"].lower() == q}
                           or {t["name"] for t in s["trips"] if q and q in t["name"].lower()})
            if len(found) != 1:
                raise ToolError(f"{name!r} could mean the trips: {', '.join(found[:10])}" if found
                                else f"No trip called {name!r}. Use list_trips.")
            return f"trip:{found[0]}", f"trip {found[0]}"
        if kind == "person":
            who = self.a.person(name)["name"]
            return f"person:{who}", who
        if kind == "activity":
            q = name.lower()
            acts = [a for a, _ in s["activities"]]
            found = [a for a in acts if a.lower() == q] or [a for a in acts if q and q in a.lower()]
            if len(found) != 1:
                raise ToolError(f"{name!r} could mean: {', '.join(found)}" if found
                                else f"No activity called {name!r}. Activities: {', '.join(acts)}")
            return f"act:{found[0]}", found[0]
        if kind == "country":
            c = self.a.country(name)
            return f"country:{c}", c
        y0, y1 = s["range"][0][:4], s["range"][1][:4]
        if not re_year.fullmatch(name) or not y0 <= name <= y1:
            raise ToolError(f"A year is YYYY, from {y0} to {y1}.")
        return f"year:{name}", name

    def _tags(self, items: list, s: dict) -> tuple[list, list]:
        tags, said = [], []
        for item in items:
            tag, words = self._tag(item, s)
            if tag not in tags:
                tags.append(tag)
                said.append(words)
        return tags, said

    def t_show(self, select: list, view: str | None = None, main: str = "places lived", photos: bool = True,
               dots: list | None = None, stat: str | None = None, answer: str | None = None,
               zoom: dict | None = None, compare: list | None = None, note: bool = False, replay: bool = False,
               about: list | None = None) -> str:
        """Tags the page understands (see app.js, "tags: what a photo is about"), sent to it as a show event."""
        answer = " ".join(str(answer or "").split())[:160] or None
        said_answer = f' Answer shown: "{answer}".' if answer else ""
        if view == "stats":  # the whole life in numbers: no selection, a part of the page to scroll to
            if select or compare:
                raise ToolError("stats is the review of the user's whole life and can't show or count a selection. For a number "
                                "about something specific, look it up (list_trips, find_places) and show it in the "
                                "timeline with the number in answer.")
            self.emit({"type": "show", "view": "stats", "main": AROUND[main], "path": [], "dots": None,
                       "photos": False, "stat": STAT_PARTS.get(stat), "answer": answer})
            return f"Shown: the review of the whole life{f', at {stat}' if stat else ''}.{said_answer} Done: the turn ends here."
        s = self.a.story()
        tags, said = self._tags(select, s)
        other, said_other = self._tags(compare or [], s)
        if compare is not None and not other:
            raise ToolError("compare needs at least one item, like select.")
        span = None
        if zoom:
            span = [_day(zoom.get("from")), _day(zoom.get("to"), end=True)]
            if not all(span) or span[0] > span[1]:
                raise ToolError("zoom needs from and to as dates, from before to.")
        labels = None
        if about:
            vocab = self.a.photo_labels()[0]
            labels = list(dict.fromkeys(str(x).strip().lower().replace(" ", "_") for x in about if str(x).strip()))
            unknown = [x for x in labels if x not in vocab]
            if not vocab:
                raise ToolError("The photos have no labels: the build needs --labels to search photos by content.")
            if unknown:
                raise ToolError(f"Not a label: {', '.join(unknown)}. Use find_photos to get the labels.")
            if replay or other or view in ("stats", "review"):
                raise ToolError("about filters the photo panel: use it without replay, compare or a stats/review view.")
        if replay and not tags:
            raise ToolError("replay needs something in select (a trip, a person in a summer, ...).")
        if replay and (other or span):
            raise ToolError("replay plays one selection on the globe: leave out compare and zoom.")
        if replay:
            view = "globe"
        if other or span:
            view = "timeline"  # comparing and zooming happen in the timeline
        where = {None: "the view the user is in", "graph": "the graph", "globe": "the globe",
                 "review": "a review page" if tags else "the review picker (years and chapters)",
                 "timeline": "the timeline (zoomed to it)" if tags or span else "the timeline"}[view]
        if replay:
            where = "the globe, replaying it day by day"
        kinds = list(dict.fromkeys(AROUND[d] for d in dots)) if dots is not None else None
        self.emit({"type": "show", "view": VIEWS.get(view), "main": AROUND[main], "path": tags, "dots": kinds,
                   "photos": bool((photos or labels) and tags and not other and view != "review" and not replay), "answer": answer, "compare": other or None,
                   "zoom": span, "note": bool(note and span), "replay": bool(replay), "about": labels})
        around = ("" if dots is None else f", with only {', '.join(dict.fromkeys(dots))} around it" if dots
                  else ", with nothing around it")
        extra = (f", compared with {' › '.join(said_other)}" if other else "") + (
            f", zoomed to {span[0]} to {span[1]}" if span else "") + (", with a button to write a note" if note and span else "")
        if labels:
            extra += f", the photo panel showing only photos of {', '.join(labels)}"
        if not tags:
            return (f"Shown: {where} with nothing selected" + (f", its main dots {main}" if main != "places lived" else "")
                    + around + extra + "." + said_answer + " Done: the turn ends here.")
        return (f"Shown: {where} with {' › '.join(said)} selected{around}{extra}"
                + (", photos open" if photos and not other and view != "review" and not replay else "") + "." + said_answer + " Done: the turn ends here.")

    def t_rebuild(self) -> str:
        if not self.a.build_args():
            raise ToolError("The app doesn't know how the data was built (data/last-build.json is missing): the user "
                            "has to pick their photos once in Settings › Photos › Change photos, then corrections can "
                            "be applied from here. The corrections are saved meanwhile.")
        before = self.a.homes()
        self.emit({"type": "rebuild", "state": "start"})
        try:
            code, log = run_build(self.a, self.emit)
        except NoBuild:
            raise ToolError("data/last-build.json is missing: pick the photos in Settings › Photos › Change photos.") from None
        if code != 0:
            self.emit({"type": "rebuild", "state": "failed"})
            raise ToolError("The build failed:\n" + "\n".join(log[-15:]))
        self.rebuilt = True
        self.emit({"type": "rebuild", "state": "done"})
        after = self.a.homes()
        s = self.a.story()
        warnings = [ln.strip() for ln in log if ln.strip().startswith("!")]
        return ("Rebuilt.\nHomes before:\n" + "\n".join(before) + "\nHomes now:\n" + "\n".join(after)
                + f"\nNow {len(s['trips'])} trips, {len(s['places'])} places, {len(s['people'])} people."
                + ("\nWarnings:\n" + "\n".join(warnings) if warnings else ""))


# ---------------------------------------------------------------- the conversation

def engine_of(privacy: dict) -> str:
    """Which model answers: "local" (Ollama, the default), "claude", "openai" or "custom" (see llm.py)."""
    return llm.engine_of(privacy)


def ai_name(privacy: dict) -> str:
    """What the page calls the model: "Claude", "ChatGPT", or the local model's family ("Qwen")."""
    return llm.ai_name(privacy)


OLLAMA_PATHS = {
    "darwin": ("/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/Applications/Ollama.app/Contents/Resources/ollama"),
    "win32": (os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe"),
              os.path.join(os.environ.get("ProgramFiles", ""), "Ollama", "ollama.exe")),
    "linux": ("/usr/local/bin/ollama", "/usr/bin/ollama", "/snap/bin/ollama"),
}


def _ollama_exe() -> str | None:
    """serve.py may run without the folder Ollama was installed to on its PATH."""
    return shutil.which("ollama") or next((p for p in OLLAMA_PATHS.get(sys.platform, ()) if p and os.path.exists(p)), None)


def _ollama_get(path: str, timeout: float = 1.0):
    with urllib.request.urlopen(LOCAL_URL + path, timeout=timeout) as r:
        return json.load(r)


def _ollama_models() -> set:
    names = set()
    for m in _ollama_get("/api/tags", 3).get("models", []):
        names |= {m.get("name"), m.get("model")}
    return names


def _ollama_has_model(model: str, names: set | None = None) -> bool:
    names = _ollama_models() if names is None else names
    return model in names or f"{model}:latest" in names


def _model_on_disk(model: str) -> bool:
    """Is the model downloaded, while Ollama isn't running? Its manifest says (~/.ollama/models or OLLAMA_MODELS)."""
    name, _, tag = model.partition(":")
    if "/" not in name:
        name = "library/" + name
    if name.count("/") == 1:
        name = "registry.ollama.ai/" + name
    base = os.environ.get("OLLAMA_MODELS") or os.path.join(os.path.expanduser("~"), ".ollama", "models")
    return os.path.isfile(os.path.join(base, "manifests", *name.split("/"), tag or "latest"))


def local_status(model: str) -> dict:
    """Quick, for the page: is Ollama installed, running, and is the model there? Starts nothing."""
    try:
        _ollama_get("/api/version", 0.4)
        running = True
    except (OSError, ValueError):
        running = False
    has = False
    if running:
        try:
            has = _ollama_has_model(model)
        except (OSError, ValueError):
            pass
    else:
        has = _model_on_disk(model)
    return {"installed": running or _ollama_exe() is not None, "running": running, "hasModel": has}


def _start_ollama() -> str | None:
    """Start Ollama if it's installed and not running. What to tell the user, or None when it runs."""
    try:
        _ollama_get("/api/version")
        return None
    except (OSError, ValueError):
        pass
    exe = _ollama_exe()
    if not exe:
        return local_setup()
    # it keeps running after serve.py stops, like the Ollama app would; the next start finds it
    flags = {"creationflags": 0x00000008 | 0x00000200} if os.name == "nt" else {"start_new_session": True}
    subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     stdin=subprocess.DEVNULL, **flags)  # Windows: DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    for _ in range(60):
        time.sleep(0.25)
        try:
            _ollama_get("/api/version")
            return None
        except (OSError, ValueError):
            continue
    return "Ollama didn't start. Open the Ollama app (or run `ollama serve`), then ask again."


def ensure_ollama(model: str) -> str | None:
    """Before a local answer: start Ollama if it's installed and not running, and check the model is downloaded.
    Returns what to tell the user, or None when it's ready. Never downloads anything (pull_model does, when asked)."""
    problem = _start_ollama()
    if problem:
        return problem
    try:
        names = _ollama_models()
        if not _ollama_has_model(model, names):
            return (f"The local model ({model}) isn't downloaded yet. Click Download model above the chat, "
                    "or switch the chat to another model in Settings › AI & privacy.")
        run = local_run(model)
        if run not in names and f"{run}:latest" not in names:  # once: the copy with the context size
            body = {"model": run, "from": model, "parameters": {"num_ctx": LOCAL_CTX}, "stream": False}
            req = urllib.request.Request(LOCAL_URL + "/api/create", data=json.dumps(body).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as r:
                r.read()
    except (OSError, ValueError):
        return "Ollama is running but didn't answer. Try again in a moment."
    return None


class Pull:
    """Downloading the local model with Ollama, in the background, when you click Download model."""

    def __init__(self):
        self.lock = threading.Lock()
        self.state = {"state": "idle"}

    def status(self) -> dict:
        with self.lock:
            return dict(self.state)

    def start(self, model: str) -> dict:
        with self.lock:
            if self.state.get("state") == "running":
                return dict(self.state)
            self.state = {"state": "running", "model": model, "done": 0, "total": 0, "step": "Starting"}
        threading.Thread(target=self._run, args=(model,), name="ollama-pull", daemon=True).start()
        return self.status()

    def _run(self, model: str) -> None:
        problem = _start_ollama()
        if problem:
            with self.lock:
                self.state = {"state": "failed", "model": model, "error": problem}
            return
        req = urllib.request.Request(LOCAL_URL + "/api/pull", data=json.dumps({"model": model, "stream": True}).encode(),
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                for line in r:
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        continue
                    if ev.get("error"):
                        raise RuntimeError(ev["error"])
                    with self.lock:
                        self.state["step"] = ev.get("status", "")
                        if ev.get("total"):
                            self.state["total"], self.state["done"] = ev["total"], ev.get("completed", 0)
            with self.lock:
                self.state = {"state": "done", "model": model}
        except Exception as exc:  # noqa: BLE001 - shown on the page
            with self.lock:
                self.state = {"state": "failed", "model": model, "error": f"The download stopped: {exc}"}


PULL = Pull()


def local_setup() -> str:
    how = {"darwin": "download it from ollama.com/download (or `brew install ollama`)",
           "win32": "download it from ollama.com/download (or `winget install Ollama.Ollama`)"}.get(
        sys.platform, "install it from ollama.com/download (`curl -fsSL https://ollama.com/install.sh | sh`)")
    return (f"The chat runs on this computer with Ollama, which isn't installed: {how}. Then ask again. "
            "Or pick Claude, ChatGPT or another server in Settings › AI & privacy.")


def sdk_status(privacy: dict | None = None) -> dict:
    """What the page needs to know about the chat's model: which one, whether it can answer, and the settings."""
    privacy = privacy or {}
    engine = engine_of(privacy)
    try:
        import anthropic  # noqa: F401
        sdk = True
    except ImportError:
        sdk = False
    local_model = llm.model_of(privacy, "local")
    out = {
        "engine": engine, "ai": ai_name(privacy), "model": llm.model_of(privacy), "onDevice": llm.on_device(privacy),
        "company": llm.company(privacy), "localModel": local_model, "models": {e: llm.model_of(privacy, e) for e in llm.ENGINES},
        "defaults": dict(llm.DEFAULT_MODELS), "url": llm.custom_url(privacy), "keys": {e: llm.key_hint(e) for e in ("claude", "openai", "custom")},
        "keyPages": llm.KEY_PAGES, "antProfile": llm.anthropic_profile(), "platform": sys.platform, "pull": PULL.status(),
        "sdk": True, "signedIn": True, "problem": None,
    }
    if engine == "local":
        out["sdk"] = sdk
        out["local"] = local_status(local_model)
        if not sdk:
            out["problem"] = SETUP
    elif engine == "claude":
        out["sdk"] = sdk
        out["signedIn"] = bool(llm.get_key("claude") or os.environ.get("ANTHROPIC_AUTH_TOKEN") or llm.anthropic_profile())
        out["problem"] = SETUP if not sdk else None if out["signedIn"] else (
            "Add your Anthropic API key in Settings › AI & privacy (or sign in with `ant auth login`).")
    elif engine == "openai":
        out["signedIn"] = bool(llm.get_key("openai"))
        out["problem"] = None if out["signedIn"] else "Add your OpenAI API key in Settings › AI & privacy."
    else:
        url = llm.custom_url(privacy)
        out["problem"] = ("Set the server's address and model in Settings › AI & privacy." if not url or not
                          llm.model_of(privacy, "custom") else None)
        out["signedIn"] = out["problem"] is None
    return out


SETUP = ("The chat needs the `anthropic` Python package, which the start script installs. Close Life Atlas and "
         "open it again with the start script (start.command, start.bat or start.sh).")


def _echo(content: list) -> list:
    """The assistant turn as it goes back into the history. After a server-side fallback switched models
    mid-answer, the declined model's thinking and tool calls before the switch are left out (the API's rule);
    everything from the last fallback block on is kept as it came."""
    kinds = [getattr(b, "type", None) for b in content]
    if "fallback" not in kinds:
        return list(content)
    cut = len(kinds) - 1 - kinds[::-1].index("fallback")
    keep = {"text", "fallback", "server_tool_use", "web_search_tool_result"}
    return [b for i, b in enumerate(content) if i >= cut or getattr(b, "type", None) in keep]


def _problem(spec: dict, val, where: str) -> str | None:
    want = spec.get("type")
    if want == "string":
        if not isinstance(val, str):
            return f"{where} should be a string"
        if "enum" in spec and val not in spec["enum"]:
            return f"{where} should be one of {', '.join(spec['enum'])}"
    elif want == "number":
        if not isinstance(val, (int, float)) or isinstance(val, bool):
            return f"{where} should be a number"
    elif want == "boolean":
        if not isinstance(val, bool):
            return f"{where} should be true or false"
    elif want == "array":
        if not isinstance(val, list):
            return f"{where} should be an array"
        if len(val) < spec.get("minItems", 0) or len(val) > spec.get("maxItems", len(val)):
            return f"{where} has {len(val)} items"
        for i, x in enumerate(val):
            p = _problem(spec.get("items", {}), x, f"{where}[{i}]")
            if p:
                return p
    elif want == "object":
        if not isinstance(val, dict):
            return f"{where} should be an object"
        for key in spec.get("required", []):
            if key not in val:
                return f"missing {where + '.' if where else ''}{key}"
        for key, x in val.items():
            sub = spec.get("properties", {}).get(key)
            if sub is None:
                return f"unexpected field {where + '.' if where else ''}{key}"
            p = _problem(sub, x, f"{where + '.' if where else ''}{key}")
            if p:
                return p
    return None


def _valid(name: str, args) -> str | None:
    """With eager input streaming the API doesn't validate tool input, so check it against the schema here."""
    schema = next((t["input_schema"] for t in TOOLS if t["name"] == name), None)
    if schema is None:
        return f"unknown tool {name}"
    if not isinstance(args, dict):
        return "input is not an object"
    return _problem(schema, args, "")


class Chat:
    """Conversations in memory (one per open page), each a growing list of messages."""

    def __init__(self, root: str = ROOT):
        self.atlas = Atlas(root)
        self.convs: dict[str, dict] = {}
        self.lock = threading.Lock()
        self.build_lock = BUILD_LOCK
        self.clients: dict[tuple, object] = {}

    def _client(self, privacy: dict):
        """The client for the chosen model (a new one when its key, address or model changes)."""
        engine = engine_of(privacy)
        key = llm.get_key(engine) if engine != "local" else None
        sig = (engine, key, llm.custom_url(privacy) if engine == "custom" else "", llm.model_of(privacy))
        if sig not in self.clients:
            if engine == "local":  # Ollama ignores the key; long answers on a small computer can take a while
                import anthropic
                client = anthropic.Anthropic(base_url=LOCAL_URL, api_key="ollama", timeout=600, max_retries=0)
            elif engine == "claude":
                import anthropic
                # a key saved in Settings, else ANTHROPIC_API_KEY or the `ant auth login` profile
                client = anthropic.Anthropic(api_key=key) if key else anthropic.Anthropic()
            elif engine == "openai":
                client = llm.OpenAICompat(llm.OPENAI_URL, key, llm.model_of(privacy), official=True)
            else:
                client = llm.OpenAICompat(llm.custom_url(privacy), key, llm.model_of(privacy))
            self.clients = {k: v for k, v in self.clients.items() if k[0] != engine}  # drop the old one
            self.clients[sig] = client
        return self.clients[sig]

    def turn(self, conv_id: str, text: str, page: str, emit) -> None:
        """Answer one message. Calls emit({...}) for each event: text, action, progress, rebuild, error, done."""
        privacy = self.atlas.overrides().get("chat") or {}
        if privacy.get("enabled") is False:
            emit({"type": "error", "text": "The chat is turned off in Settings (Privacy)."})
            emit({"type": "done"})
            return
        engine = engine_of(privacy)
        who = (engine, llm.model_of(privacy))
        hide_names = privacy.get("names") is False and not llm.on_device(privacy)  # a local model sends nothing anywhere
        with self.lock:
            conv = self.convs.setdefault(conv_id, {"messages": [], "busy": False})
            if conv["busy"]:
                emit({"type": "error", "text": "Still working on your last message."})
                emit({"type": "done"})
                return
            conv["busy"] = True
            if conv.get("engine", who) != who and conv["messages"]:
                conv["messages"] = []  # another model: it starts over (thinking and tool calls don't carry across)
                emit({"type": "action", "text": f"New conversation: now with {ai_name(privacy)}"})
            conv["engine"] = who
            if conv.get("hide_names", hide_names) != hide_names and conv["messages"]:
                conv["messages"] = []  # names on or off: Claude starts over, so a name sent before isn't mixed with labels
                emit({"type": "action", "text": "New conversation: the names setting changed"})
            conv["hide_names"] = hide_names
            if hide_names:
                conv.setdefault("names", Names())
        names = conv.get("names") if hide_names else None
        if names:
            names.extend(self.atlas.all_names())
            emit = names.stream(emit)
        tools = Tools(self.atlas, emit)
        try:
            problem = ensure_ollama(llm.model_of(privacy, "local")) if engine == "local" else sdk_status(privacy)["problem"]
            if problem:
                emit({"type": "error", "text": problem})
            else:
                self._turn(conv["messages"], text, page, emit, tools, names, privacy)
        except ImportError:
            emit({"type": "error", "text": SETUP})
        except Exception as exc:  # noqa: BLE001 - every failure ends up in the chat, not in a traceback
            emit({"type": "error", "text": self._explain(exc, privacy)})
        finally:
            conv["busy"] = False
            emit({"type": "done", "rebuilt": tools.rebuilt})

    def _explain(self, exc: Exception, privacy: dict) -> str:
        engine = engine_of(privacy)
        if isinstance(exc, llm.LLMError):
            return llm.explain(exc, privacy)
        try:
            import anthropic
        except ImportError:
            return SETUP
        model = llm.model_of(privacy)
        if engine == "local":
            if isinstance(exc, anthropic.NotFoundError):
                return f"The local model ({model}) isn't downloaded yet. Click Download model above the chat."
            if isinstance(exc, anthropic.APITimeoutError):
                return "The local model took too long. Try a shorter question, or ask again."
            if isinstance(exc, anthropic.APIConnectionError):
                return "Couldn't reach Ollama on this computer. Open the Ollama app (or run `ollama serve`), then ask again."
            if isinstance(exc, anthropic.APIStatusError):
                return f"Ollama returned an error ({exc.status_code}): {getattr(exc, 'message', exc)}"
            return f"Something went wrong: {exc}"
        if isinstance(exc, anthropic.AuthenticationError):
            return "The Anthropic API didn't accept the key. Check it in Settings › AI & privacy (or run `ant auth login`)."
        if isinstance(exc, anthropic.PermissionDeniedError):
            return "Your Anthropic account can't use this model (permission denied)."
        if isinstance(exc, anthropic.NotFoundError):
            return f"The model {model} isn't available to your Anthropic account. Check its name in Settings › AI & privacy."
        if isinstance(exc, anthropic.RateLimitError):
            return "The Anthropic API is rate-limiting this account. Try again in a minute."
        if isinstance(exc, anthropic.APIStatusError):
            return f"The Anthropic API returned an error ({exc.status_code}): {getattr(exc, 'message', exc)}"
        if isinstance(exc, anthropic.APIConnectionError):
            return "Couldn't reach the Anthropic API. Check the internet connection."
        if isinstance(exc, anthropic.AnthropicError) and any(
                w in str(exc).lower() for w in ("credential", "api_key", "api key", "auth")):
            return "Add your Anthropic API key in Settings › AI & privacy (or sign in with `ant auth login`)."
        return f"Something went wrong: {exc}"

    STORY_KINDS = {
        "question": ("Ask ONE follow-up question about this: short, warm, easy to answer in a sentence or two, "
                     "about something the answers so far mention but don't explain, or a person, place or feeling "
                     "worth a story. Never ask something already answered.",
                     {"question": {"type": "string"}}),
        "titles": ("Suggest three short chapter titles (2 to 6 words each), plain and personal, drawn from what the "
                   "person said. No clichés, no quotation marks.",
                   {"titles": {"type": "array", "items": {"type": "string"}}}),
        "draft": ("Write this chapter of the person's memoir in the first person, as they would tell it: two to four "
                  "short paragraphs, plain words, from their answers ONLY. Keep their phrasing where you can. Don't "
                  "invent events, feelings, people or details; where the answers are thin, keep it short.",
                  {"text": {"type": "string"}}),
    }

    def story_help(self, body: dict) -> dict:
        """The optional Claude part of recording memories (only after the person chose it): a follow-up question
        about what they're recording about (a chapter, a trip, a person, a place, a year), or title ideas and a first
        draft for a chapter. Sends its place and dates, a few facts, and the memories written about it."""
        kind = body.get("kind")
        if kind not in self.STORY_KINDS:
            return {"error": "Unknown request."}
        privacy = self.atlas.overrides().get("chat") or {}
        engine = engine_of(privacy)
        if privacy.get("enabled") is False:
            return {"error": f"{ai_name(privacy)} is turned off in Settings (AI & privacy)."}
        ch = body.get("chapter") if isinstance(body.get("chapter"), dict) else {}
        qa = [x for x in body.get("qa") or [] if isinstance(x, dict)][:40]

        def s(v, n=4000):
            return str(v or "").strip()[:n]
        what = s(ch.get("what"), 20) or "Chapter"
        lines = [f"{what}: {s(ch.get('place'), 200)}, {s(ch.get('start'), 10)} to {s(ch.get('end'), 10)}"]
        if s(ch.get("title"), 200):
            lines.append(f"Title so far: {s(ch.get('title'), 200)}")
        if s(ch.get("text")):
            lines.append(f"Their own summary: {s(ch.get('text'))}")
        lines += [f"- {s(f, 300)}" for f in (ch.get("facts") or [])[:12]]
        lines.append("\nWhat they wrote so far (title, then their words):" if qa else "\nNothing written yet.")
        for x in qa:
            if s(x.get("a")):
                lines.append(f"Q: {s(x.get('q'), 400)}\nA: {s(x.get('a'))}")
        text = "\n".join(lines)
        names = None
        if privacy.get("names") is False and not llm.on_device(privacy):
            names = Names()
            names.extend(self.atlas.all_names())
            text = names.out(text, user=True)
        task, props = self.STORY_KINDS[kind]
        system = ("You help someone write down their memories and life story from their photos, one part at a time: "
                  "a chapter (a period they lived somewhere), a trip, a person, a place, a year or a day. Be kind and "
                  "curious, never clinical; they may be older and not used to computers. Reply in the language "
                  "their answers are written in"
                  + (f" (or {s(body.get('lang'), 20)} if there are none)" if s(body.get("lang"), 20) else "")
                  + "." + (" People's names are replaced by Person 1, Person 2, ... for privacy; use these labels "
                           "exactly as given." if names else ""))
        if engine == "local":
            out = self._local_json(system, f"{text}\n\n{task}", props, llm.model_of(privacy, "local"))
            return out if "error" in out else (names.back_args(out) if names else out)
        if engine in ("openai", "custom"):
            problem = sdk_status(privacy)["problem"]
            if problem:
                return {"error": problem}
            try:
                out = self._client(privacy).json(system, f"{text}\n\n{task}", props)
            except llm.LLMError as exc:
                return {"error": llm.explain(exc, privacy)}
            return names.back_args(out) if names else out
        try:
            msg = self._client(privacy).messages.create(
                model=llm.model_of(privacy),
                max_tokens=16000,
                system=system,
                messages=[{"role": "user", "content": f"{text}\n\n{task}"}],
                output_config={"effort": "low", "format": {"type": "json_schema", "schema": {
                    "type": "object", "properties": props, "required": list(props), "additionalProperties": False}}},
            )
            if msg.stop_reason == "refusal":
                return {"error": "Claude didn't answer this one. Try again, or skip it."}
            out = json.loads(next(b.text for b in msg.content if b.type == "text"))
        except ImportError:
            return {"error": SETUP}
        except (StopIteration, json.JSONDecodeError):
            return {"error": "Claude's answer came back cut off. Try again."}
        except Exception as exc:  # noqa: BLE001 - shown on the page
            return {"error": self._explain(exc, privacy)}
        return names.back_args(out) if names else out

    @staticmethod
    def _local_json(system: str, user: str, props: dict, model: str) -> dict:
        """A short JSON answer from the local model, shaped by a schema (Ollama's own /api/chat: its Anthropic
        endpoint has no structured output)."""
        problem = ensure_ollama(model)
        if problem:
            return {"error": problem}
        schema = {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}
        body = {"model": local_run(model), "stream": False, "think": False, "format": schema,  # the chat's copy: no reload
                "messages": [{"role": "system", "content": system},
                             {"role": "user", "content": user + "\nAnswer with JSON only."}]}
        req = urllib.request.Request(LOCAL_URL + "/api/chat", data=json.dumps(body).encode(),
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return json.loads(json.load(r)["message"]["content"])
        except urllib.error.HTTPError as exc:
            return {"error": f"Ollama returned an error ({exc.code}). Try again."}
        except (OSError, TimeoutError):
            return {"error": "Couldn't reach Ollama on this computer, or it took too long. Try again."}
        except (KeyError, ValueError):
            return {"error": "The local model's answer came back garbled. Try again."}

    def _turn(self, messages: list, text: str, page: str, emit, tools: Tools, names: Names | None = None,
              privacy: dict | None = None) -> None:
        privacy = privacy or {}
        out = names.out if names else (lambda s, user=False: s)
        content = []
        if not messages:
            note = ("\nPeople's names are kept from you for privacy: they appear as Person 1, Person 2, ... Use these "
                    "labels exactly as given; the user sees the real names in their place.") if names else ""
            content.append({"type": "text", "text": f"<timeline>\n{out(self.atlas.summary())}{note}\n</timeline>"})
        if page:
            content.append({"type": "text", "text": f"<page>{out(page[:600])}</page>"})
        content.append({"type": "text", "text": out(text[:4000], user=True)})
        if messages and messages[-1]["role"] == "user":  # the last turn ended with a show and its tool result
            messages[-1] = {"role": "user", "content": [*messages[-1]["content"], *content]}
        else:
            messages.append({"role": "user", "content": content})
        client = self._client(privacy)
        for _ in range(MAX_ROUNDS):
            msg = self._call(client, messages, emit, privacy)
            blocks = _echo(msg.content)
            if blocks:
                messages.append({"role": "assistant", "content": blocks})
            if msg.stop_reason == "pause_turn":
                continue
            calls = [b for b in blocks if getattr(b, "type", None) == "tool_use"]
            if msg.stop_reason == "refusal":
                emit({"type": "error", "text": f"{ai_name(privacy)} declined to answer this one."})
                self._close(messages, calls, "Not run: the answer was declined.")
                return
            if not calls:
                return
            if msg.stop_reason == "max_tokens":
                emit({"type": "error", "text": "The answer was cut off. Please try again."})
                self._close(messages, calls, "Not run: the input was cut off at max_tokens.")
                return
            results = []
            shown = False  # a show worked: the graph is the answer, so no more model calls this turn
            for b in calls:
                args = names.back_args(b.input) if names else b.input
                problem = _valid(b.name, args)
                if problem:
                    results.append({"type": "tool_result", "tool_use_id": b.id, "is_error": True,
                                    "content": json.dumps({"INVALID_JSON": json.dumps(b.input), "problem": problem})})
                    continue
                if b.name in READ_ONLY:
                    emit({"type": "look", "text": b.name})
                try:
                    if b.name == "rebuild":
                        with self.build_lock:
                            res = tools.run(b.name, args)
                    else:
                        res = tools.run(b.name, args)
                    results.append({"type": "tool_result", "tool_use_id": b.id, "content": out(res)})
                    shown = shown or b.name == "show"
                except ToolError as exc:
                    results.append({"type": "tool_result", "tool_use_id": b.id, "is_error": True, "content": out(str(exc))})
            messages.append({"role": "user", "content": results})
            if shown and all(b.name == "show" or b.name in READ_ONLY for b in calls):
                return  # the next message joins this one (see above), after the tool results
        emit({"type": "error", "text": f"Stopped after {MAX_ROUNDS} steps. Say what to do next."})

    @staticmethod
    def _close(messages, calls, why):
        """Every tool call in the history needs a result, or the next message is rejected."""
        if calls:
            messages.append({"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": b.id, "is_error": True, "content": why} for b in calls]})

    def _call(self, client, messages, emit, privacy: dict):
        """One streamed model call: text goes to the page as it arrives. Returns the final message."""
        engine, model = engine_of(privacy), llm.model_of(privacy)
        tries = 0
        while True:
            try:
                if engine in ("openai", "custom"):  # Chat Completions (llm.py), same tools and history
                    return client.stream(SYSTEM, LOCAL_TOOLS, messages, emit, max_tokens=16000)
                if engine == "local":  # Ollama: no prompt caching, fallbacks or eager input streaming
                    with client.messages.stream(
                        model=local_run(model),
                        max_tokens=8192,
                        system=SYSTEM,
                        tools=LOCAL_TOOLS,
                        messages=messages,
                        thinking={"type": "disabled"},  # thinking makes a small model slow; the tools do the work
                    ) as stream:
                        for event in stream:
                            if event.type == "text":
                                emit({"type": "text", "text": event.text})
                        return stream.get_final_message()
                extra = {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"} \
                    if model in FALLBACK_MODELS else {}  # if the model declines, the API retries on its fallback model
                with client.beta.messages.stream(
                    model=model,
                    max_tokens=64000,
                    system=SYSTEM,
                    tools=TOOLS,
                    messages=messages,
                    output_config={"effort": "medium"},
                    cache_control={"type": "ephemeral"},  # the summary and earlier turns are re-read every round
                    **extra,
                ) as stream:
                    for event in stream:
                        if event.type == "text":
                            emit({"type": "text", "text": event.text})
                    return stream.get_final_message()
            except ValueError:
                # Tool input the SDK couldn't parse at all (eager input streaming): ask again, a few times.
                tries += 1
                if tries > 2:
                    raise
                emit({"type": "reset"})  # the page drops the half-streamed text of the failed attempt
