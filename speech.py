"""Turn a spoken answer into text, for memoir mode.

The page records the answer and sends it here as a WAV; the small Swift helper in
tools/ (Apple's Speech framework) writes down what was said. Recordings are
transcribed on this Mac only, never on Apple's servers, and deleted right after.
The first time, macOS asks whether "speech-tool" may use Speech Recognition.
On Windows and Linux there's no dictation (type the answers instead).

    python3 speech.py                      # languages this Mac can take dictation in
    python3 speech.py answer.wav de-DE     # transcribe a file
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.abspath(__file__))
TOOL_SRC = os.path.join(ROOT, "tools", "speech_tool.swift")
TOOL_PLIST = os.path.join(ROOT, "tools", "speech-tool-Info.plist")
TOOL_BIN = os.path.join(ROOT, "tools", "bin", "speech-tool")
BUNDLE_ID = "local.lifeatlas.speech-tool"

MAX_BYTES = 25 * 1024 * 1024  # 3 minutes of 16-bit mono: 5.8 MB at 16 kHz, 17 MB at 48 kHz
TIMEOUT = 720  # seconds; the helper gives up sooner (60 s for the permission dialog + up to 10 min)
_LOCALE = re.compile(r"[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*")
_build_lock = threading.Lock()

NO_SWIFT = ("Dictation needs Apple's free developer tools, which aren't installed on this Mac. "
            "Open Terminal, run  xcode-select --install , then try again.")
NOT_MAC = "Dictation works on a Mac only (it uses Apple's on-device speech recognition). Type your answer instead."


def _has_swift() -> bool:
    """The developer tools are installed (asking /usr/bin/swiftc without them opens an install dialog)."""
    if sys.platform != "darwin" or shutil.which("swiftc") is None:
        return False
    try:
        return subprocess.run(["xcode-select", "-p"], capture_output=True, timeout=10).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


class SpeechError(Exception):
    """Why an answer couldn't be turned into text, in words to show the person.
    `code` says which case it was (e.g. "auth_denied", "not_on_device", "no_speech")."""

    def __init__(self, message: str, code: str = "error"):
        super().__init__(message)
        self.message = message
        self.code = code


def ensure_speech_tool() -> str | None:
    """Path to the compiled helper, compiling it on first use. None if Swift is missing."""
    with _build_lock:
        newest = max(os.path.getmtime(TOOL_SRC), os.path.getmtime(TOOL_PLIST))
        if os.path.exists(TOOL_BIN) and os.path.getmtime(TOOL_BIN) >= newest:
            return TOOL_BIN
        if not _has_swift():
            print("  Swift is not installed (run `xcode-select --install`), so dictation is "
                  "unavailable.", file=sys.stderr)
            return None
        print("  Compiling tools/speech_tool.swift (once, ~30 s)...", file=sys.stderr)
        os.makedirs(os.path.dirname(TOOL_BIN), exist_ok=True)
        tmp = TOOL_BIN + ".new"
        # The Info.plist goes inside the binary: macOS stops a program that asks for
        # Speech Recognition without saying why.
        result = subprocess.run(["swiftc", "-O", "-swift-version", "5", TOOL_SRC, "-o", tmp,
                                 "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT",
                                 "-Xlinker", "__info_plist", "-Xlinker", TOOL_PLIST],
                                capture_output=True, text=True)
        if result.returncode != 0:
            if "xcrun" in result.stderr or "developer path" in result.stderr:
                print("  The Xcode command line tools are missing (run `xcode-select --install`), "
                      "so dictation is unavailable.", file=sys.stderr)
            else:
                print(result.stderr, file=sys.stderr)
            return None
        # Signed under its bundle id (not just "speech-tool.new"), with the Info.plist bound.
        subprocess.run(["codesign", "--force", "--sign", "-", "--identifier", BUNDLE_ID, tmp],
                       capture_output=True)
        os.replace(tmp, TOOL_BIN)
        return TOOL_BIN


def _run(tool: str, args: list[str], timeout: float) -> tuple[dict | None, int, str]:
    """(last JSON line of the helper's output, exit status, stderr)."""
    # Own process group: the helper restarts itself (see tools/speech_tool.swift), and a
    # timeout has to stop both.
    proc = subprocess.Popen([tool, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate()
        raise
    for line in reversed(out.splitlines()):
        try:
            reply = json.loads(line)
        except ValueError:
            continue
        if isinstance(reply, dict):
            return reply, proc.returncode, err
    return None, proc.returncode, err


def locales() -> dict:
    """{"locales": [{"id": "de-DE", "onDevice": true}, ...], "auth": "authorized"}.

    Only onDevice languages can be transcribed (the others need a dictation language
    installed in System Settings › Keyboard › Dictation). "auth" is authorized, denied,
    restricted or notDetermined. {"locales": [], "error": ...} if the helper can't run.
    """
    if sys.platform != "darwin":
        return {"locales": [], "error": NOT_MAC, "code": "not_mac"}
    tool = ensure_speech_tool()
    if tool is None:
        return {"locales": [], "error": NO_SWIFT}
    try:
        reply, _, err = _run(tool, ["locales"], 60)
    except subprocess.TimeoutExpired:
        reply, err = None, "timed out"
    if reply and isinstance(reply.get("locales"), list):
        return reply
    print(f"  speech-tool locales: {err.strip()[-500:]}", file=sys.stderr)
    return {"locales": [], "error": (reply or {}).get("message")
            or "Couldn't find out which languages this Mac can take dictation in."}


def transcribe(wav: bytes, locale: str) -> str:
    """The text spoken in a WAV recording, in a language like "de-DE" or "en-US".

    Raises SpeechError (with a message for the person) if it can't. The recording is
    written to a private temporary file for the helper and deleted in every case.
    """
    if sys.platform != "darwin":
        raise SpeechError(NOT_MAC, "not_mac")
    if not isinstance(locale, str) or not _LOCALE.fullmatch(locale):
        raise SpeechError("The language for dictation isn't set correctly. Please choose it again.",
                          "bad_locale")
    if not wav:
        raise SpeechError("The recording is empty. Hold the button a little longer while you speak.",
                          "empty_audio")
    if len(wav) > MAX_BYTES:
        raise SpeechError("This recording is too long to turn into text in one go. Please answer in "
                          "shorter parts, up to about three minutes each.", "too_long")
    tool = ensure_speech_tool()
    if tool is None:
        raise SpeechError(NO_SWIFT, "no_swift")
    fd, path = tempfile.mkstemp(prefix="lifeatlas-answer-", suffix=".wav")  # mode 0600
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(wav)
        reply, status, err = _run(tool, ["transcribe", path, locale], TIMEOUT)
    except subprocess.TimeoutExpired:
        raise SpeechError("Turning your answer into text took too long. Please try again.",
                          "timeout") from None
    finally:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
    if reply and status == 0 and isinstance(reply.get("text"), str):
        return reply["text"]
    if reply and reply.get("message"):
        if reply.get("detail"):
            print(f"  speech-tool: {reply.get('error')}: {reply['detail']}", file=sys.stderr)
        raise SpeechError(reply["message"], str(reply.get("error") or "error"))
    print(f"  speech-tool exited with {status}: {err.strip()[-500:]}", file=sys.stderr)
    raise SpeechError("The dictation helper stopped unexpectedly, so your answer couldn't be turned "
                      "into text. Please try again.", "helper_failed")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        print(json.dumps(locales(), indent=1))
    else:
        with open(sys.argv[1], "rb") as f:
            try:
                print(transcribe(f.read(), sys.argv[2] if len(sys.argv) > 2 else "en-US"))
            except SpeechError as e:
                sys.exit(f"{e.code}: {e.message}")
