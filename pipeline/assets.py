#!/usr/bin/env python3
"""Files Life Atlas downloads once, on first start (about 60 MB). None of them is personal.

    python3 pipeline/assets.py            # download whatever is missing
    python3 pipeline/assets.py --check    # only say what is missing

  data/geonames/   town names, so places get names offline (GeoNames, CC BY 4.0)
  data/models/     two small face models (find faces, tell people apart) and a small image classifier
                   (what's in a photo, for activities and search on Windows and Linux), all from the
                   OpenCV model zoo (Apache 2.0)

Model files are checked against a SHA-256 hash, so a damaged or tampered download is thrown away.
Only the standard library is used: the start scripts run this before anything else is installed.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import ssl
import sys
import tempfile
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GEONAMES = os.path.join(ROOT, "data", "geonames")
MODELS = os.path.join(ROOT, "data", "models")
ZOO = "https://github.com/opencv/opencv_zoo/raw/main/models"

# name: (url, target file, sha256 or None, approximate MB, what it's for)
ASSETS = {
    "towns": ("https://download.geonames.org/export/dump/cities15000.zip",
              os.path.join(GEONAMES, "cities15000.txt"), None, 3.4, "town names (GeoNames)"),
    "countries": ("https://download.geonames.org/export/dump/countryInfo.txt",
                  os.path.join(GEONAMES, "countryInfo.txt"), None, 0.1, "country names (GeoNames)"),
    "face-finder": (f"{ZOO}/face_detection_yunet/face_detection_yunet_2023mar.onnx",
                    os.path.join(MODELS, "face_detection_yunet_2023mar.onnx"),
                    "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4", 0.2, "face finder (YuNet)"),
    "face-matcher": (f"{ZOO}/face_recognition_sface/face_recognition_sface_2021dec.onnx",
                     os.path.join(MODELS, "face_recognition_sface_2021dec.onnx"),
                     "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79", 38.7, "face matcher (SFace)"),
    "classifier": (f"{ZOO}/image_classification_mobilenet/image_classification_mobilenetv2_2022apr.onnx",
                   os.path.join(MODELS, "image_classification_mobilenetv2_2022apr.onnx"),
                   "c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5", 14.0, "photo classifier (MobileNetV2)"),
}


def path_of(name: str) -> str:
    return ASSETS[name][1]


def missing() -> list[str]:
    return [name for name, (_, target, *_rest) in ASSETS.items() if not os.path.exists(target)]


def _context() -> ssl.SSLContext:
    """Python from python.org on a Mac ships without certificates until "Install Certificates" was run;
    certifi (installed with the other packages) fills that gap when it's there."""
    try:
        import certifi  # noqa: PLC0415
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        return ssl.create_default_context()


def _download(url: str, dest: str, label: str, mb: float, out=sys.stderr) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "life-atlas-setup"})
    with urllib.request.urlopen(req, timeout=60, context=_context()) as r, open(dest, "wb") as fh:
        total = int(r.headers.get("Content-Length") or 0) or int(mb * 1e6)
        done, last = 0, -1
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            fh.write(chunk)
            done += len(chunk)
            pct = min(100, done * 100 // max(total, 1))
            if pct // 10 != last // 10 and out:
                print(f"\r  {label}: {pct:3d}% of {total / 1e6:.1f} MB", end="", file=out, flush=True)
                last = pct
    if out:
        print(file=out)


def _sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch(name: str, out=sys.stderr) -> bool:
    """Download one asset if it's missing. True when it's there afterwards."""
    url, target, sha, mb, label = ASSETS[name]
    if os.path.exists(target):
        return True
    os.makedirs(os.path.dirname(target), exist_ok=True)
    fd, part = tempfile.mkstemp(prefix=".download-", dir=os.path.dirname(target))
    os.close(fd)
    try:
        _download(url, part, label, mb, out)
        if sha and _sha256(part) != sha:
            print(f"  ! {label}: the download doesn't match its checksum, so it was thrown away. Try again later.",
                  file=out)
            return False
        if url.endswith(".zip"):
            with zipfile.ZipFile(part) as zf:
                member = os.path.basename(target)
                with zf.open(member) as src, open(target + ".part", "wb") as dst:
                    shutil.copyfileobj(src, dst)
            os.replace(target + ".part", target)
        else:
            os.replace(part, target)
        os.chmod(target, 0o644)  # the temp file was private to this user; it's a public file
        return True
    except (OSError, zipfile.BadZipFile, KeyError) as exc:
        print(f"\n  ! Couldn't download the {label} ({exc}). Life Atlas works without it; "
              "it tries again next start.", file=out)
        return False
    finally:
        for leftover in (part, target + ".part"):
            if os.path.exists(leftover):
                os.remove(leftover)


def fetch_all(out=sys.stderr) -> list[str]:
    """Download everything missing; returns what is still missing."""
    todo = missing()
    if todo and out:
        mb = sum(ASSETS[n][3] for n in todo)
        print(f"Downloading what Life Atlas needs once (about {mb:.0f} MB)...", file=out)
    for name in todo:
        fetch(name, out)
    return missing()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="only list what is missing")
    args = ap.parse_args()
    if args.check:
        for name in missing():
            print(f"missing: {ASSETS[name][4]} -> {os.path.relpath(path_of(name), ROOT)}")
        return 0
    left = fetch_all()
    return 1 if any(n in left for n in ("towns", "countries")) else 0


if __name__ == "__main__":
    sys.exit(main())
