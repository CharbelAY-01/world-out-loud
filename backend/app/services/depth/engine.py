"""Metric depth (metres per pixel) from one camera picture.

No phone in this project exposes a LiDAR / time-of-flight depth camera to the app (the S-series probe reports
none), so distances come from a monocular metric depth model: Depth Anything V2 Metric Indoor *Small*
(Apache-2.0 per the upstream project: "Depth-Anything-V2-Small model is under the Apache-2.0 license"; the larger
variants are non-commercial and not used). Trained on indoor scenes (max 20 m). It is an *estimate*: typically
within ~10-25 % indoors at a few metres, worse on glass, mirrors, very dark or very close scenes. The app always
says "about".

Used for: the distance to each detected object (replacing the typical-height guess), a door's width, and a
close-obstacle check that also catches things the object detector has no name for (walls, poles, glass edges).
"""

from __future__ import annotations

import math
import statistics
import threading
import time
from dataclasses import dataclass
from typing import Any

import numpy as np

from app.services.navigation import FOV_LONG_DEG, FOV_SHORT_DEG

DEPTH_MODEL = "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf"
DEPTH_REVISION = "8078d68a9c75a972131914f6afd0c1723be0da7f"

# central "corridor" the user walks into: middle third of the width, rows from above the horizon to just below
# it (a phone held upright at chest height). The floor only enters this band when the phone points steeply down.
AHEAD_COLS = (0.33, 0.67)
AHEAD_ROWS = (0.25, 0.65)


# The model's metres come out too large on phone pictures (wider lens than its training camera). Measured
# 2026-11-16 on 44 whole, known-size objects in real phone frames (chairs, backpacks, doors, beds...): median
# ratio typical-height distance / model distance = 0.56 (IQR 0.46-0.62). Each answer re-measures the scale from
# the known-size objects in view; this prior is only used until then.
DEPTH_SCALE_PRIOR = 0.6
# objects whose real height varies little and that are usually seen whole (people sit, beds and windows vary)
ANCHOR_LABELS = {"chair", "door", "backpack", "suitcase", "toilet", "refrigerator", "fire hydrant", "bench"}


class DepthScale:
    """Running metric scale for the depth model, learned from known-size objects (thread-safe)."""

    def __init__(self, prior: float = DEPTH_SCALE_PRIOR, alpha: float = 0.25) -> None:
        self.value = prior
        self.alpha = alpha
        self.samples = 0
        self._lock = threading.Lock()

    def update(self, ratios: list[float]) -> float:
        good = [r for r in ratios if 0.2 <= r <= 2.0]
        if good:
            with self._lock:
                self.value += self.alpha * (statistics.median(good) - self.value)
                self.samples += len(good)
        return self.value


@dataclass(slots=True)
class DepthMap:
    """Metres per pixel at the model's resolution (same aspect ratio as the camera picture). ``scale`` turns
    the model's metres into real ones (see DepthScale)."""

    metres: np.ndarray
    portrait: bool  # the camera picture was taller than wide
    elapsed_ms: float = 0.0
    model: str = DEPTH_MODEL
    scale: float = 1.0

    def _crop(self, x0: float, y0: float, x1: float, y1: float) -> np.ndarray:
        h, w = self.metres.shape
        c0, c1 = max(0, int(x0 * w)), min(w, max(int(x0 * w) + 1, int(math.ceil(x1 * w))))
        r0, r1 = max(0, int(y0 * h)), min(h, max(int(y0 * h) + 1, int(math.ceil(y1 * h))))
        return self.metres[r0:r1, c0:c1]

    def distance_in(self, bbox: list[float]) -> float | None:
        """Distance to an object from its (normalised) box: the near part of its central region, so a bit of
        background inside the box does not push the estimate away."""
        x0, y0, x1, y1 = bbox
        if x1 - x0 < 0.01 or y1 - y0 < 0.01:
            return None
        dx, dy = (x1 - x0) * 0.2, (y1 - y0) * 0.2
        region = self._crop(x0 + dx, y0 + dy, x1 - dx, y1 - dy)
        vals = region[np.isfinite(region) & (region > 0.05)]
        if vals.size < 4:
            return None
        return float(np.percentile(vals, 30)) * self.scale

    def width_m(self, bbox: list[float], distance_m: float) -> float:
        """Real width of something at ``distance_m`` that spans the box horizontally (pinhole camera)."""
        hfov = math.radians(FOV_SHORT_DEG if self.portrait else FOV_LONG_DEG)
        return float((bbox[2] - bbox[0]) * 2.0 * distance_m * math.tan(hfov / 2.0))

    def nearest_ahead(self) -> float | None:
        """The closest surface straight ahead (10th percentile of the walking corridor)."""
        return self.nearest_in(AHEAD_COLS)

    def nearest_in(self, cols: tuple[float, float]) -> float | None:
        """The closest surface in a vertical band (walking height rows), in metres."""
        region = self._crop(cols[0], AHEAD_ROWS[0], cols[1], AHEAD_ROWS[1])
        vals = region[np.isfinite(region) & (region > 0.05)]
        return float(np.percentile(vals, 10)) * self.scale if vals.size else None


class HfMetricDepth:
    """Transformers depth-estimation model on CPU. ``short_side`` trades speed for detail (252 px: ~160 ms)."""

    def __init__(
        self, model_id: str = DEPTH_MODEL, revision: str = DEPTH_REVISION, short_side: int = 252
    ) -> None:
        import torch
        from transformers import AutoImageProcessor, AutoModelForDepthEstimation

        self.model_id = model_id
        self._torch = torch
        self.short_side = short_side
        self.processor: Any = AutoImageProcessor.from_pretrained(model_id, revision=revision)
        self.model: Any = AutoModelForDepthEstimation.from_pretrained(model_id, revision=revision).eval()

    def estimate(self, bgr: np.ndarray) -> DepthMap:
        rgb = np.ascontiguousarray(bgr[:, :, ::-1])
        h, w = rgb.shape[:2]
        t0 = time.perf_counter()
        inputs = self.processor(
            images=rgb,
            return_tensors="pt",
            size={"height": self.short_side, "width": self.short_side},
            keep_aspect_ratio=True,
            ensure_multiple_of=14,
            do_resize=True,
        )
        with self._torch.inference_mode():
            depth = self.model(**inputs).predicted_depth[0].float().numpy()
        return DepthMap(
            depth, portrait=h >= w, elapsed_ms=(time.perf_counter() - t0) * 1000.0, model=self.model_id
        )
