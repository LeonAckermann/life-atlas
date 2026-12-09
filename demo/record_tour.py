#!/usr/bin/env python3
"""Record the online demo's tour as a video (MP4), with a headless browser.

    pip install playwright imageio-ffmpeg && python -m playwright install chromium
    python3 demo/build_site.py && python3 -m http.server 8811 --directory site
    python3 demo/record_tour.py                      # writes site/tour.mp4 and site/tour.jpg

It opens the page with ?video (the tour starts at once, without its buttons), keeps every frame the
browser paints until the tour's last card has been up a few seconds, and makes an MP4 from them.
--shots DIR also saves a screenshot every few seconds, to look the tour over. --clips 1,3 also cuts those steps
into short silent clips (clip-1.mp4, and clip-1.jpg from its middle) for the website. A clip starts when the step's
answer shows (1:ask keeps the question being typed); record them with --url ...?video&clean, which hides the
captions, and a smaller --size, so the app's text is bigger in them."""
from __future__ import annotations

import argparse
import base64
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--url", default="http://127.0.0.1:8811/?video")
    ap.add_argument("--out", default=os.path.join(ROOT, "site", "tour.mp4"))
    ap.add_argument("--size", default="1440x900", help="the window, in CSS pixels (default 1440x900)")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--light", action="store_true", help="the light theme instead of the dark one")
    ap.add_argument("--shots", help="also save a screenshot every --every seconds into this folder")
    ap.add_argument("--every", type=float, default=3.0)
    ap.add_argument("--limit", type=float, default=240, help="give up after this many seconds")
    ap.add_argument("--clips", help="steps to cut into clips, like 1,3,5 (counted from 0)")
    ap.add_argument("--clips-out", default=os.path.join(ROOT, "docs", "media", "clips"))
    ap.add_argument("--clip-max", type=float, default=16, help="the longest a clip may be, in seconds")
    args = ap.parse_args()
    try:
        from playwright.sync_api import sync_playwright
        import imageio_ffmpeg
    except ImportError:
        raise SystemExit("Needs: pip install playwright imageio-ffmpeg && python -m playwright install chromium") from None
    w, h = (int(x) for x in args.size.lower().split("x"))
    frames_dir = tempfile.mkdtemp(prefix="life-atlas-tour-")
    frames: list[tuple[float, str]] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--force-color-profile=srgb", "--hide-scrollbars"])
        ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=1,
                                  color_scheme="light" if args.light else "dark")
        page = ctx.new_page()
        if args.light:
            page.add_init_script("localStorage.setItem('life-atlas:theme', JSON.stringify('light'))")
        cdp = ctx.new_cdp_session(page)

        def on_frame(ev):
            path = os.path.join(frames_dir, f"{len(frames):06d}.jpg")
            with open(path, "wb") as fh:
                fh.write(base64.b64decode(ev["data"]))
            frames.append((ev["metadata"]["timestamp"], path))
            cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})

        cdp.on("Page.screencastFrame", on_frame)
        page.goto(args.url, wait_until="load")
        cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": w, "maxHeight": h})
        t0 = time.time()
        next_shot = 0.0
        done_at = None
        while time.time() - t0 < args.limit:
            page.wait_for_timeout(250)
            now = time.time() - t0
            if args.shots and now >= next_shot:
                os.makedirs(args.shots, exist_ok=True)
                page.screenshot(path=os.path.join(args.shots, f"{int(now):03d}s.png"))
                next_shot += args.every
            if done_at is None and page.query_selector(".tour-card:not(.start)"):
                done_at = now
            if done_at is not None and now - done_at > 5:
                break
        else:
            print("The tour didn't finish in time; keeping what was recorded.", file=sys.stderr)
        cdp.send("Page.stopScreencast")
        # when each step started, on the same clock as the frames (seconds since 1970)
        steps = page.evaluate("window.__tourLog.map((x) => [x.step, (performance.timeOrigin + x.t) / 1000, !!x.shown])")
        page.screenshot(path=os.path.splitext(args.out)[0] + ".jpg", type="jpeg", quality=88)
        browser.close()

    if len(frames) < 2:
        raise SystemExit("No frames were recorded.")
    # Frames come only when the page changes: hold each one until the next.
    listing = os.path.join(frames_dir, "frames.txt")
    with open(listing, "w") as fh:
        for (t, path), (t_next, _) in zip(frames, frames[1:] + [(frames[-1][0] + 1.0, None)]):
            fh.write(f"file '{path}'\nduration {max(0.001, t_next - t):.4f}\n")
        fh.write(f"file '{frames[-1][1]}'\n")
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
                    "-i", listing, "-vf", f"fps={args.fps},scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264",
                    "-preset", "slow", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", args.out],
                   check=True)
    secs = frames[-1][0] - frames[0][0]
    print(f"Wrote {args.out} ({secs:.0f} s, {os.path.getsize(args.out) / 1e6:.1f} MB).")
    if args.clips:
        cut_clips(args, imageio_ffmpeg.get_ffmpeg_exe(), steps, frames[0][0], frames[-1][0])
    return 0


def cut_clips(args, ffmpeg: str, steps: list, t0: float, t_end: float) -> None:
    """One clip per chosen step, from its start to the next step's (at most --clip-max), smaller than the video."""
    os.makedirs(args.clips_out, exist_ok=True)
    starts = {step: t - t0 for step, t, shown in steps if not shown}
    shown = {step: t - t0 for step, t, s in steps if s}
    order = sorted(starts.values()) + [t_end - t0]
    for spec in args.clips.split(","):
        want, _, how = spec.partition(":")
        want = int(want)
        if want not in starts:
            print(f"Step {want} never started: no clip.", file=sys.stderr)
            continue
        a = (shown[want] - 0.5) if want in shown and how != "ask" else starts[want] + 0.2
        b = min(next(t for t in order if t > starts[want]), a + args.clip_max)
        out = os.path.join(args.clips_out, f"clip-{want}.mp4")
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-ss", f"{a:.2f}", "-i", args.out, "-t", f"{b - a:.2f}",
                        "-an", "-vf", "scale=1200:-2,fps=30", "-c:v", "libx264", "-preset", "slow", "-crf", "27",
                        "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], check=True)
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-ss", f"{a + min(4.0, (b - a) / 2):.2f}", "-i", args.out, "-frames:v", "1",
                        "-vf", "scale=1200:-2", "-q:v", "4", os.path.splitext(out)[0] + ".jpg"], check=True)
        print(f"  clip of step {want}: {b - a:.1f} s, {os.path.getsize(out) / 1e6:.1f} MB")


if __name__ == "__main__":
    sys.exit(main())
