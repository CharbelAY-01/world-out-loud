"""Obstacle (looming) cue: deterministic synthetic camera motion. Real-world accuracy is NOT proven by these."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from app.services.safety.obstacle import ObstacleConfig, ObstacleDetector, expansion_by_band, to_small_grey

DT = 0.2  # 5 samples per second, as the server samples the live video


def textured(seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = cv2.GaussianBlur((rng.random((480, 640)) * 255).astype(np.uint8), (0, 0), 3)
    return cv2.normalize(img, None, 0, 255, cv2.NORM_MINMAX)


def zoom(img: np.ndarray, f: float, cx: float | None = None) -> np.ndarray:
    h, w = img.shape
    m = cv2.getRotationMatrix2D((w / 2 if cx is None else cx, h / 2), 0, f)
    return cv2.warpAffine(img, m, (w, h), borderMode=cv2.BORDER_REFLECT)


def run(frames: list[np.ndarray], cfg: ObstacleConfig | None = None) -> list:
    det = ObstacleDetector(cfg)
    return [c for i, f in enumerate(frames) if (c := det.update(f, i * DT)) is not None]


def approach(per_frame: float, n: int = 8, cx: float | None = None) -> list[np.ndarray]:
    base = textured()
    return [zoom(base, per_frame**i, cx) for i in range(n)]


@pytest.mark.parametrize("f", [1.02, 1.05, 1.1])
def test_expansion_rate_matches_the_true_zoom(f: float) -> None:
    base = textured()
    bands = expansion_by_band(to_small_grey(base), to_small_grey(zoom(base, f)), DT, ObstacleConfig())
    assert bands is not None
    true_s = np.log(f) / DT
    assert bands["ahead"].expansion == pytest.approx(true_s, rel=0.2)


def test_fast_approach_gives_one_cue_ahead_with_cooldown() -> None:
    cues = run(approach(1.12, n=10))  # TTC ~1.8 s
    assert len(cues) == 1, "cooldown (4 s) allows only one cue in 2 s"
    assert cues[0].position == "ahead"
    assert cues[0].ttc_s < 2.0


def test_cue_needs_two_agreeing_samples() -> None:
    assert run(approach(1.12, n=2)) == []  # a single frame pair never fires
    assert len(run(approach(1.12, n=3))) == 1


def test_slow_approach_far_away_is_quiet() -> None:
    assert run(approach(1.02, n=12)) == []  # TTC ~10 s


def test_moving_away_is_quiet() -> None:
    assert run(approach(0.9, n=8)) == []


def test_still_camera_is_quiet() -> None:
    base = textured()
    assert run([base] * 10) == []


def test_panning_the_phone_is_not_an_obstacle() -> None:
    base = textured()
    assert run([np.roll(base, 6 * i, axis=1) for i in range(10)]) == []


def test_blank_wall_is_not_judged() -> None:
    """Known limitation: a textureless surface gives no reliable flow - the cue stays silent (a miss)."""
    flat = np.full((480, 640), 128, np.uint8)
    det = ObstacleDetector()
    for i in range(6):
        assert det.update(zoom(flat, 1.12**i), i * DT) is None
    assert det.last is not None and det.last["ahead"].expansion is None


def test_violent_shake_does_not_fire() -> None:
    base = textured()
    det = ObstacleDetector()
    frames = [np.roll(base, 120 * (i % 2), axis=1) for i in range(8)]
    assert all(det.update(f, i * DT) is None for i, f in enumerate(frames))


def test_long_gap_restarts_instead_of_comparing_old_frames() -> None:
    det = ObstacleDetector()
    base = textured()
    det.update(base, 0.0)
    assert det.update(zoom(base, 1.5), 5.0) is None  # 5 s gap: no flow across it
    assert det.samples == 0


def test_object_approaching_on_the_left_is_reported_left() -> None:
    cues = run(approach(1.12, n=8, cx=100))
    assert cues and cues[0].position == "left"


def test_colour_frames_are_accepted() -> None:
    frames = [cv2.cvtColor(f, cv2.COLOR_GRAY2BGR) for f in approach(1.12, n=4)]
    assert len(run(frames)) == 1
