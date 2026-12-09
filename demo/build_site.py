#!/usr/bin/env python3
"""Make the website: a page about Life Atlas, with the app on the demo data (and its guided tour) in demo/, as plain
files for any web host.

    python3 pipeline/assets.py            # town names, once
    python3 demo/make_demo_takeout.py
    python3 pipeline/build.py demo/takeout-demo.zip --demo --day-labels demo/demo-labels.json
    python3 demo/build_site.py            # writes site/: upload it to any web host as it is

site/index.html is the page about Life Atlas (demo/landing/), site/demo/ the app, site/media/ the video and clips.

The page has no server behind it here: demo/tour/tour.js answers its few calls, draws the demo photos
in the browser and plays the chat answers in demo/tour/answers.json. Those are calls of the chat's show
tool, run through chat.py against this build, so they select what a live answer would. Only a demo build
is accepted: your own photos never end up in the folder. The recorded tour and the clips (docs/media/, made with
demo/record_tour.py) are copied along."""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
TOUR = os.path.join(ROOT, "demo", "tour")
LANDING = os.path.join(ROOT, "demo", "landing")
MEDIA = os.path.join(ROOT, "docs", "media")
DESCRIPTION = ("Life Atlas turns a photo library into the story of a life: where you lived, where you went and who "
               "was there. A guided tour on made-up photos.")
sys.path.insert(0, ROOT)

import chat  # noqa: E402 - after the path


def load_data() -> dict:
    with open(os.path.join(WEB, "data.js"), encoding="utf-8") as fh:
        s = fh.read()
    return json.loads(s[s.index("{"):s.rindex("}") + 1])


def key(q: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", q.lower()).split())


def tokens(text: str) -> list[str]:
    """Text in small pieces, the way a model streams it."""
    return re.findall(r"\S{1,6}\s*|\s+", text)


def answer_events(spec: dict, tools: chat.Tools, events: list) -> list:
    """One answer as the page's chat events, each with the milliseconds after the question it arrives at."""
    out = [[500, {"type": "look", "text": "find_places"}]]
    t = 1300
    events.clear()
    if spec.get("text"):
        for piece in tokens(spec["text"]):
            out.append([t, {"type": "text", "text": piece}])
            t += 28
    if spec.get("show") is not None:
        tools.run("show", spec["show"])
        if not events:
            raise SystemExit(f"show sent nothing for {spec['q']!r}")
        out += [[t, ev] for ev in events]
    out.append([t + 50, {"type": "done", "rebuilt": False}])
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default=os.path.join(ROOT, "site"), help="the folder to write (default: site/)")
    args = ap.parse_args()

    data = load_data()
    if not (data.get("meta") or {}).get("demo"):
        raise SystemExit("web/data.js isn't the demo. Build the demo first (see the top of this file): "
                         "the online demo never uses your own photos.")
    with open(os.path.join(ROOT, "data", "photo-index.json"), encoding="utf-8") as fh:
        index = json.load(fh)
    if any(not e or e[0] != "demo" for e in index):
        raise SystemExit("data/photo-index.json has photos that aren't demo photos: build the demo first.")

    with open(os.path.join(TOUR, "answers.json"), encoding="utf-8") as fh:
        spec = json.load(fh)
    sent: list = []
    tools = chat.Tools(chat.Atlas(ROOT), sent.append)
    answers = {}
    for a in spec["answers"]:
        try:
            answers[key(a["q"])] = answer_events(a, tools, sent)
        except chat.ToolError as exc:
            raise SystemExit(f"The answer to {a['q']!r} doesn't fit this build: {exc}") from None
    fallback = [[700, {"type": "text", "text": piece}] for piece in tokens(spec["fallback"])]
    fallback = [[700 + 28 * i, ev] for i, (_, ev) in enumerate(fallback)]
    fallback.append([fallback[-1][0] + 50, {"type": "done", "rebuilt": False}])

    site = os.path.abspath(args.out)
    if os.path.isdir(site):
        shutil.rmtree(site)
    shutil.copytree(LANDING, site)  # the page about Life Atlas
    if os.path.isdir(MEDIA):
        shutil.copytree(MEDIA, os.path.join(site, "media"))
    out = os.path.join(site, "demo")  # the app
    os.makedirs(out)
    for name in os.listdir(WEB):
        if name.endswith((".js", ".css")):
            shutil.copy2(os.path.join(WEB, name), out)
    for name in ("tour.js", "tour.css"):
        shutil.copy2(os.path.join(TOUR, name), out)
    with open(os.path.join(out, "demo-data.js"), "w", encoding="utf-8") as fh:
        fh.write("// The demo's photo index and chat answers (made by demo/build_site.py)\n")
        fh.write("window.LIFE_ATLAS_DEMO = ")
        json.dump({"photos": [e[1:] for e in index], "answers": answers, "fallback": fallback,
                   "questions": [a["q"] for a in spec["answers"]]}, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write(";\n")

    with open(os.path.join(WEB, "index.html"), encoding="utf-8") as fh:
        page = fh.read()
    page = page.replace('<link rel="stylesheet" href="style.css">',
                        '<link rel="stylesheet" href="style.css">\n  <link rel="stylesheet" href="tour.css">', 1)
    page = page.replace('<script src="countries.js"></script>',
                        '<script src="demo-data.js"></script>\n<script src="tour.js"></script>\n'
                        '<script src="countries.js"></script>', 1)
    page = page.replace("<title>Life Atlas</title>", "<title>Life Atlas · demo</title>\n"
                        f'  <meta name="description" content="{DESCRIPTION}">\n'
                        '  <meta property="og:title" content="Life Atlas · demo">\n'
                        f'  <meta property="og:description" content="{DESCRIPTION}">', 1)
    if "tour.js" not in page or "tour.css" not in page:
        raise SystemExit("web/index.html changed: update how demo/build_site.py adds the tour.")
    with open(os.path.join(out, "index.html"), "w", encoding="utf-8") as fh:
        fh.write(page)
    open(os.path.join(site, ".nojekyll"), "w").close()  # GitHub Pages: serve the files as they are
    files = [os.path.join(d, f) for d, _, fs in os.walk(site) for f in fs]
    size = sum(os.path.getsize(f) for f in files)
    print(f"Wrote {site} ({len(files)} files, {size / 1e6:.1f} MB, {len(answers)} chat answers).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
