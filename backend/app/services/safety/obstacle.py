"""Opt-in "possible obstacle close ahead" cue from the live camera (looming / time-to-contact).

What it does
------------
When the user walks toward something, that thing grows in the image: the optical flow inside it *expands*.
For a surface approached at constant speed the local expansion rate ``s`` (1/second) relates to the
time-to-contact as ``TTC ~= 1 / s`` - no depth sensor and no object class needed (walls, doors, poles,
people all count). We estimate ``s`` from dense Farneback optical flow on a small grey image:

* global pan/tilt of the hand-held phone is removed by subtracting the median flow;
* divergence ``du/dx + dv/dy`` of the residual flow is averaged in three vertical bands
  (left / ahead / right); ``s = divergence / 2``;
* a band is only judged when it has enough texture (a blank wall gives no reliable flow - a known miss);
* frames with violent shake are skipped; the cue needs ``min_consecutive`` agreeing samples and respects
  a cooldown, so a single noisy frame never fires.

What it does NOT do
-------------------
It is an attention cue, not collision avoidance. It misses obstacles (textureless surfaces, low objects
outside the view, things moving toward a stationary user are only partly handled, darkness), it can fire
falsely (camera tilted down toward the floor, fast forward motion past things), and it never says a path is
clear. The wording sent to the user is "may be", never "safe" - see ``docs/PROJECT_REPORT.md`` (obstacle cue).
"""

from __future__ import annotations

import threading
from dataclasses import dataclass

import cv2
import numpy as np

WIDTH, HEIGHT = 160, 120
BANDS = ("left", "ahead", "right")


@dataclass(slots=True)
class ObstacleConfig:
    ttc_warn_s: float = 2.0  # warn when the estimated time-to-contact is below this
    min_consecutive: int = 2  # agreeing samples needed before a cue
    cooldown_s: float = 2.5  # minimum time between two cues (the room also allows escalation to "stop")
    min_texture: float = 6.0  # mean gradient magnitude (grey levels/pixel) for a band to be judged
    max_shake_px: float = 12.0  # median flow (pixels at 160x120) above which the frame is skipped
    max_dt_s: float = 0.8  # older previous frame -> restart (no flow across long gaps)
    min_dt_s: float = 0.05


@dataclass(slots=True)
class ObstacleCue:
    position: str  # left | ahead | right
    ttc_s: float
    expansion: float  # 1/s


@dataclass(slots=True)
class BandReading:
    expansion: float | None  # None = not judged (too little texture)
    ttc_s: float | None


def to_small_grey(img: np.ndarray) -> np.ndarray:
    grey = img if img.ndim == 2 else cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return cv2.resize(grey, (WIDTH, HEIGHT), interpolation=cv2.INTER_AREA)


def expansion_by_band(
    prev: np.ndarray, cur: np.ndarray, dt: float, cfg: ObstacleConfig
) -> dict[str, BandReading] | None:
    """Per-band expansion rate (1/s) between two small grey frames; ``None`` if the frame pair is unusable."""
    flow = np.zeros((*cur.shape, 2), np.float32)
    flow = cv2.calcOpticalFlowFarneback(prev, cur, flow, 0.5, 3, 15, 3, 5, 1.2, 0)
    med = np.median(flow.reshape(-1, 2), axis=0)
    if float(np.hypot(*med)) > cfg.max_shake_px:
        return None
    resid = flow - med
    u = cv2.GaussianBlur(resid[..., 0], (0, 0), 2.0)
    v = cv2.GaussianBlur(resid[..., 1], (0, 0), 2.0)
    div = np.gradient(u, axis=1) + np.gradient(v, axis=0)  # per frame
    gx = cv2.Sobel(cur, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(cur, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(gx, gy) / 8.0
    h, w = cur.shape
    # upper-middle rows only: the floor near the bottom of the image expands strongly while walking even when
    # nothing is in the way (with the phone held upright at chest height, rows above 70 % see the floor >~4 m away)
    rows = slice(int(h * 0.10), int(h * 0.70))
    edges = [0, int(w * 0.3), int(w * 0.7), w]
    out: dict[str, BandReading] = {}
    for i, name in enumerate(BANDS):
        cols = slice(edges[i] + 4, edges[i + 1] - 4)  # stay away from the image border (flow is unreliable)
        if float(grad[rows, cols].mean()) < cfg.min_texture:
            out[name] = BandReading(None, None)
            continue
        s = float(div[rows, cols].mean()) / 2.0 / dt
        out[name] = BandReading(s, (1.0 / s) if s > 1e-6 else None)
    return out


class ObstacleDetector:
    """Stateful per session. ``update`` is cheap (~2-4 ms on a laptop CPU at 160x120)."""

    def __init__(self, cfg: ObstacleConfig | None = None) -> None:
        self.cfg = cfg or ObstacleConfig()
        self._prev: np.ndarray | None = None
        self._prev_t = 0.0
        self._streak: dict[str, int] = dict.fromkeys(BANDS, 0)
        self._last_cue = -1e9
        self._lock = threading.Lock()
        self.samples = 0
        self.skipped = 0
        self.cues = 0
        self.last: dict[str, BandReading] | None = None
        self.last_t = -1e9  # time (same clock as update()) of the reading in ``last``

    def reset(self) -> None:
        with self._lock:
            self._prev = None
            self._streak = dict.fromkeys(BANDS, 0)

    def update(self, img: np.ndarray, t: float) -> ObstacleCue | None:
        cur = to_small_grey(img)
        with self._lock:
            prev, prev_t = self._prev, self._prev_t
            dt = t - prev_t
            if prev is not None and dt < self.cfg.min_dt_s:
                return None  # too soon: keep the older reference frame
            self._prev, self._prev_t = cur, t
            if prev is None or dt > self.cfg.max_dt_s:
                self._streak = dict.fromkeys(BANDS, 0)
                return None
            self.samples += 1
            bands = expansion_by_band(prev, cur, dt, self.cfg)
            self.last = bands
            self.last_t = t
            if bands is None:
                self.skipped += 1
                self._streak = dict.fromkeys(BANDS, 0)
                return None
            best: ObstacleCue | None = None
            for name in BANDS:
                r = bands[name]
                close = r.ttc_s is not None and r.ttc_s < self.cfg.ttc_warn_s
                self._streak[name] = self._streak[name] + 1 if close else 0
                if close and self._streak[name] >= self.cfg.min_consecutive:
                    assert r.ttc_s is not None and r.expansion is not None
                    if (
                        best is None
                        or r.ttc_s < best.ttc_s
                        or (name == "ahead" and r.ttc_s <= best.ttc_s * 1.2)
                    ):
                        best = ObstacleCue(name, r.ttc_s, r.expansion)
            if best is None or t - self._last_cue < self.cfg.cooldown_s:
                return None
            self._last_cue = t
            self._streak = dict.fromkeys(BANDS, 0)
            self.cues += 1
            return best


def looming_avoid(bands: dict[str, BandReading] | None, position: str) -> str | None:
    """Side that is expanding clearly less (farther, or not approaching) than the looming band, else None."""
    if not bands or position not in bands:
        return None
    hot = bands[position].expansion or 0.0
    best: tuple[float, str] | None = None
    for side in ("left", "right"):
        if side == position:
            continue
        r = bands.get(side)
        if r is None or r.expansion is None:  # not judged (no texture): no advice from it
            continue
        if (
            r.expansion < 0.5 * hot
            and (r.ttc_s is None or r.ttc_s > 3.0)
            and (best is None or r.expansion < best[0])
        ):
            best = (r.expansion, side)
    return best[1] if best else None
