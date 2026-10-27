"""Decides which sampled stream frames are worth remembering: sharp, new and informative.

Decision outcomes:
* ``keep``    - store as a new memory frame (reason explains why)
* ``refresh`` - near-duplicate of an already stored frame; only its ``last_seen_at`` is updated
* ``reject``  - unusable (too blurry / too dark) - nothing stored, counted in stats
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from typing import Literal

import numpy as np

from app.services.image_processing.quality import QualityMetrics, hash_distance, measure, ssim


@dataclass(slots=True)
class SelectionConfig:
    blur_threshold: float = 60.0
    dark_threshold: float = 55.0
    bright_threshold: float = 215.0
    min_contrast: float = 18.0
    novelty_threshold: float = 0.22
    history: int = 8
    # frames below blur_threshold * hard_blur_factor are rejected outright (unsharp masking can't fix them)
    hard_blur_factor: float = 0.45
    # mean luminance below this is treated as "lens covered / no light"
    black_threshold: float = 12.0
    text_score_keep: float = 0.5
    # 1-SSIM on 64x36 thumbnails below this = same view. pHash alone is unstable on featureless scenes
    # (noise flips DCT signs); SSIM alone misses exposure changes. A frame is a duplicate if EITHER says so.
    ssim_duplicate: float = 0.03
    # strong linear motion blur smears text beyond OCR (measured CER ~0.99) -> reject
    motion_reject_anisotropy: float = 0.08
    sharper_factor: float = 1.6


@dataclass(slots=True)
class _Kept:
    frame_id: str
    phash: str
    sharpness: float
    text_score: float
    thumb: object = None


@dataclass(slots=True)
class Decision:
    action: Literal["keep", "refresh", "reject"]
    reason: str
    metrics: QualityMetrics
    novelty: float
    duplicate_of: str | None = None


@dataclass
class FrameSelector:
    cfg: SelectionConfig = field(default_factory=SelectionConfig)
    _kept: deque[_Kept] = field(init=False)

    def __post_init__(self) -> None:
        self._kept = deque(maxlen=self.cfg.history)

    def novelty_of(self, m: QualityMetrics) -> tuple[float, _Kept | None]:
        """Combined distance to the closest remembered view, normalised so that values below
        ``novelty_threshold`` mean "same view" according to pHash OR thumbnail SSIM."""
        c = self.cfg
        best: tuple[float, _Kept | None] = (1.0, None)
        for k in self._kept:
            d = hash_distance(m.phash, k.phash)
            if m.thumb is not None and k.thumb is not None:
                d_ssim = (1.0 - ssim(m.thumb, k.thumb)) * (c.novelty_threshold / c.ssim_duplicate)  # type: ignore[arg-type]
                d = min(d, d_ssim)
            if d < best[0]:
                best = (d, k)
        return best

    def evaluate(self, bgr: np.ndarray) -> Decision:
        c = self.cfg
        m = measure(
            bgr,
            blur_threshold=c.blur_threshold,
            dark_threshold=c.dark_threshold,
            bright_threshold=c.bright_threshold,
            min_contrast=c.min_contrast,
        )
        novelty, nearest = self.novelty_of(m)

        if m.brightness < c.black_threshold:
            return Decision("reject", "too_dark", m, novelty)
        # Darkness lowers Laplacian variance, so judge blur leniently on dark frames (they get enhanced).
        blur_limit = c.blur_threshold * c.hard_blur_factor * (0.5 if "dark" in m.flags else 1.0)
        if m.sharpness < blur_limit:
            return Decision("reject", "too_blurry", m, novelty)
        if "motion_blur" in m.flags and m.anisotropy < c.motion_reject_anisotropy:
            return Decision("reject", "motion_blur", m, novelty)

        if nearest is None:
            return Decision("keep", "first_view", m, novelty)
        if novelty >= c.novelty_threshold:
            return Decision("keep", "novel_scene", m, novelty)
        if m.text_score >= c.text_score_keep and novelty >= c.novelty_threshold * 0.4:
            return Decision("keep", "new_text_candidate", m, novelty)
        if (
            m.text_score >= c.text_score_keep * 0.6
            and m.sharpness > nearest.sharpness * c.sharper_factor
            and "blurry" not in m.flags
        ):
            return Decision("keep", "sharper_text_view", m, novelty)
        return Decision("refresh", "near_duplicate", m, novelty, duplicate_of=nearest.frame_id)

    def remember(self, frame_id: str, m: QualityMetrics) -> None:
        self._kept.append(_Kept(frame_id, m.phash, m.sharpness, m.text_score, m.thumb))

    def seed(self, frame_id: str, phash: str, sharpness: float, text_score: float) -> None:
        """Restore history from stored frames (e.g. after a server restart); no thumbnail available."""
        self._kept.append(_Kept(frame_id, phash, sharpness, text_score, None))

    def forget(self, frame_ids: set[str]) -> None:
        self._kept = deque((k for k in self._kept if k.frame_id not in frame_ids), maxlen=self.cfg.history)
