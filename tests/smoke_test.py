#!/usr/bin/env python3
"""A quick end-to-end check on this computer: read a folder of made-up photos, build the demo, start the server
and ask it a few things. Writes only to a temporary folder (your own data is left alone), except with --ci, where
the demo is built into web/ so the server has something to serve (what the GitHub workflow does).

    python tests/smoke_test.py          # needs the packages from requirements.txt and pipeline/assets.py run once
"""

from __future__ import annotations

import json
import os
import random
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta
from fractions import Fraction

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PY = sys.executable
ENV = {**os.environ, "PYTHONUTF8": "1", "LIFE_ATLAS_NO_SWIFT": "1"}  # the Pillow path, as on Windows and Linux


def run(*args: str) -> str:
    r = subprocess.run([PY, *args], cwd=ROOT, env=ENV, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = r.stdout + r.stderr
    if r.returncode != 0:
        sys.exit(f"FAILED: {' '.join(args)}\n{out[-3000:]}")
    return out


def make_photos(folder: str) -> int:
    from PIL import Image
    random.seed(7)

    def dms(v):
        v = abs(v)
        d, m = int(v), int((v - int(v)) * 60)
        return (Fraction(d), Fraction(m), Fraction(round(((v - d) * 60 - m) * 60, 2)).limit_denominator(100))
    n = 0
    for lat, lon, start, days in [(52.52, 13.405, datetime(2021, 1, 4), 90), (41.39, 2.17, datetime(2021, 3, 1), 5),
                                  (52.52, 13.405, datetime(2021, 3, 8), 40)]:
        for d in range(0, days, 3 if days > 10 else 1):
            t = start + timedelta(days=d, hours=12)
            ex = Image.Exif()
            ex.get_ifd(0x8769)[0x9003] = t.strftime("%Y:%m:%d %H:%M:%S")
            g = ex.get_ifd(0x8825)
            g[1], g[2], g[3], g[4] = "N", dms(lat), "E", dms(lon)
            sub = os.path.join(folder, "Ünïcode folder", str(t.month))
            os.makedirs(sub, exist_ok=True)
            Image.new("RGB", (320, 240), (40 * (n % 6), 120, 160)).save(os.path.join(sub, f"photo {n}.jpg"), exif=ex.tobytes())
            n += 1
    return n


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get(port: int, path: str):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=20) as r:
        body = r.read()
        return json.loads(body) if r.headers.get("Content-Type", "").startswith("application/json") else body


def main() -> int:
    ci = "--ci" in sys.argv
    missing = run("pipeline/assets.py", "--check").strip()
    if "missing" in missing.lower() and "towns" in missing.lower():
        sys.exit("Run python pipeline/assets.py first (the town names are missing).")
    tmp = tempfile.mkdtemp(prefix="life-atlas-test-")
    out = lambda name: os.path.join(tmp, name)  # noqa: E731
    n = make_photos(out("photos"))
    log = run("pipeline/build.py", "--photos", out("photos"), "--labels", "--out", out("data.js"),
              "--photos-out", out("photos.js"), "--index-out", out("photo-index.json"), "--overrides", out("none.json"))
    with open(out("data.js"), encoding="utf-8") as fh:
        text = fh.read()
    data = json.loads(text[text.index("{"):text.rindex("}") + 1])
    assert data["meta"]["photos"] == n if "photos" in data["meta"] else True, data["meta"]
    assert any("Berlin" in p.get("name", "") for p in data["places"]), "Berlin wasn't found"
    assert data["trips"], "the trip to Barcelona wasn't found"
    print(f"ok  photo folder: {n} photos, {len(data['places'])} places, {len(data['trips'])} trip(s), "
          f"labels: {data['meta'].get('labels', {}).get('source')}")

    run("demo/make_demo_takeout.py")
    target = [] if ci else ["--out", out("demo.js"), "--photos-out", out("demo-photos.js"),
                            "--index-out", out("demo-index.json"), "--overrides", out("none.json")]
    log = run("pipeline/build.py", "demo/takeout-demo.zip", "--demo", "--day-labels", "demo/demo-labels.json", *target)
    assert "Where you lived" in log, log[-2000:]
    print("ok  demo build")

    port = free_port()
    srv = subprocess.Popen([PY, "serve.py", "--port", str(port)], cwd=ROOT, env=ENV,
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
    try:
        for _ in range(60):
            try:
                ping = get(port, "/api/ping")
                break
            except OSError:
                time.sleep(0.5)
        else:
            sys.exit("FAILED: the server didn't start\n" + (srv.stdout.read() if srv.poll() is not None else ""))
        assert ping["app"] == "life-atlas" and ping["previews"], ping
        setup = get(port, "/api/setup")
        assert setup["canReadFolders"] and not setup["missing"], setup
        listing = get(port, "/api/setup/list?path=" + urllib.request.quote(out("photos")))
        assert listing["dirs"] and listing["dirs"][0]["name"] == "Ünïcode folder", listing
        status = get(port, "/api/chat/status")
        assert status["engine"] == "local" and "keys" in status, status
        page = get(port, "/")
        assert b"setup.js" in page
        if ci:
            assert get(port, "/photo/0/thumb")[:4] in (b"<svg", b"\xff\xd8\xff\xe0"), "no demo picture"
        print(f"ok  server: ping, setup, folder list, chat status{', a photo' if ci else ''}")
    finally:
        srv.terminate()
        try:
            srv.wait(10)
        except subprocess.TimeoutExpired:
            srv.kill()
    print("all good")
    return 0


if __name__ == "__main__":
    sys.exit(main())
