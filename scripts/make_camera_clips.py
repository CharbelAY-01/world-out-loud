"""Render synthetic scenes into .y4m clips for Chromium's fake camera (integrated E2E test).

backend\\.venv\\Scripts\\python scripts\\make_camera_clips.py        # -> .dev-e2e/exit_sign.y4m, sortie_secours.y4m
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))

from generate import SCENES, render  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", default="exit_sign,sortie_secours")
    ap.add_argument("--out", type=Path, default=ROOT / ".dev-e2e")
    ap.add_argument("--seconds", type=float, default=6.0)
    a = ap.parse_args()
    import imageio_ffmpeg

    ff = imageio_ffmpeg.get_ffmpeg_exe()
    by_id = {s.id: s for s in SCENES}
    a.out.mkdir(parents=True, exist_ok=True)
    for sid in a.scenes.split(","):
        img = cv2.resize(render(by_id[sid], seed=1), (640, 360), interpolation=cv2.INTER_AREA)
        dst = a.out / f"{sid}.y4m"
        p = subprocess.Popen(
            [
                ff,
                "-y",
                "-loglevel",
                "error",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "bgr24",
                "-s",
                "640x360",
                "-r",
                "15",
                "-i",
                "pipe:0",
                "-pix_fmt",
                "yuv420p",
                str(dst),
            ],
            stdin=subprocess.PIPE,
        )
        assert p.stdin is not None
        for _ in range(int(15 * a.seconds)):
            p.stdin.write(img.tobytes())
        p.stdin.close()
        p.wait()
        print("wrote", dst)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
