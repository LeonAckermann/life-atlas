#!/usr/bin/env python3
"""Start Life Atlas. The start scripts (start.command, start.bat, start.sh) run this.

The first time, it sets everything up in this folder: a Python environment (.venv) with the packages from
requirements.txt, and the town names and small models it needs (see pipeline/assets.py). That takes a few
minutes; later starts take a second. Then it starts serve.py, which opens Life Atlas in your browser.

    python3 launch.py               # what the start scripts do
    python3 launch.py --port 9000   # anything after it goes to serve.py
"""

from __future__ import annotations

import hashlib
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
VENV = os.path.join(ROOT, ".venv")
REQUIREMENTS = os.path.join(ROOT, "requirements.txt")
STAMP = os.path.join(VENV, ".installed")  # requirements.txt's hash, once everything in it was installed
CORE = ("Pillow",)  # without it photo folders can't be read; the rest each add a feature
FEATURES = {"pillow-heif": "iPhone photos (HEIC)", "anthropic": "the chat",
            "numpy": "faces and activities", "opencv-python-headless": "faces and activities"}


def say(text: str = "") -> None:
    print(text, flush=True)


def venv_python() -> str:
    return os.path.join(VENV, "Scripts", "python.exe") if os.name == "nt" else os.path.join(VENV, "bin", "python")


def make_venv() -> bool:
    say("Setting up Life Atlas in this folder (once; a few minutes)...")
    try:
        import venv
        venv.EnvBuilder(with_pip=True, clear=os.path.isdir(VENV)).create(VENV)
    except Exception as exc:  # noqa: BLE001 - explained below
        say(f"\nCouldn't create the Python environment ({exc}).")
        if sys.platform.startswith("linux"):
            say("On Debian and Ubuntu, install the venv module first:  sudo apt install python3-venv  "
                "(then start Life Atlas again).")
        return False
    return os.path.exists(venv_python())


def requirements() -> list[str]:
    out = []
    with open(REQUIREMENTS, encoding="utf-8") as fh:
        for line in fh:
            line = line.split("#", 1)[0].strip()
            if line:
                out.append(line)
    return out


def pip(py: str, *args: str) -> int:
    return subprocess.call([py, "-m", "pip", "--disable-pip-version-check", "install", *args])


def install(py: str) -> None:
    """Install requirements.txt; if that fails as a whole, one package at a time, keeping what works."""
    with open(REQUIREMENTS, "rb") as fh:
        want = hashlib.sha256(fh.read()).hexdigest()
    try:
        with open(STAMP, encoding="utf-8") as fh:
            if fh.read().strip() == want:
                return
    except OSError:
        pass
    say("Installing the packages Life Atlas uses (about 150 MB)...")
    if pip(py, "-r", REQUIREMENTS) == 0:
        with open(STAMP, "w", encoding="utf-8") as fh:
            fh.write(want)
        return
    say("\nSome packages didn't install. Trying them one by one...")
    missing = []
    for req in requirements():
        name = req.split(">", 1)[0].split("=", 1)[0].split("<", 1)[0].strip()
        if pip(py, req) != 0:
            missing.append(name)
    for name in missing:
        what = "reading photo folders" if name in CORE else FEATURES.get(name, name)
        say(f"  ! {name} couldn't be installed, so {what} won't work. Life Atlas tries again next start.")


def main() -> int:
    if sys.version_info < (3, 10):
        say(f"Life Atlas needs Python 3.10 or newer; this is {sys.version.split()[0]}. "
            "Get a newer one at https://www.python.org/downloads/")
        return 1
    os.chdir(ROOT)
    py = venv_python()
    if not os.path.exists(py) and not make_venv():
        return 1
    install(py)
    env = {**os.environ, "PYTHONUTF8": "1"}
    subprocess.call([py, os.path.join(ROOT, "pipeline", "assets.py")], env=env)  # what's missing; fine offline
    say()
    try:
        return subprocess.call([py, os.path.join(ROOT, "serve.py"), "--open", *sys.argv[1:]], env=env)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
