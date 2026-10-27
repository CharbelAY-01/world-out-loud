"""Unit tests: quality metrics, enhancement and frame selection (sharp / new / informative)."""

from __future__ import annotations

import cv2
import numpy as np

from app.services.frame_selection.selector import FrameSelector, SelectionConfig
from app.services.image_processing.enhance import enhance, gamma_for_brightness
from app.services.image_processing.privacy import blur_regions
from app.services.image_processing.quality import hash_distance, measure, phash_hex, text_likelihood, to_grey
from tests.conftest import scene_image

CFG = SelectionConfig()


def m(img: np.ndarray):
    return measure(
        img,
        blur_threshold=CFG.blur_threshold,
        dark_threshold=CFG.dark_threshold,
        bright_threshold=CFG.bright_threshold,
        min_contrast=CFG.min_contrast,
    )


def pan(img: np.ndarray, dx: int) -> np.ndarray:
    return cv2.warpAffine(
        img,
        np.float32([[1, 0, dx], [0, 1, 0]]),
        (img.shape[1], img.shape[0]),
        borderMode=cv2.BORDER_REPLICATE,
    )


def test_sharp_scene_not_flagged():
    q = m(scene_image("exit_sign"))
    assert q.sharpness > CFG.blur_threshold
    assert "blurry" not in q.flags and "dark" not in q.flags


def test_blur_lowers_sharpness_and_is_flagged():
    sharp = m(scene_image("exit_sign"))
    blurry = m(scene_image("exit_blurry"))
    assert blurry.sharpness < sharp.sharpness / 5
    assert "blurry" in blurry.flags


def test_dark_flag_and_black_frame():
    assert "dark" in m(scene_image("exit_dark")).flags
    black = np.zeros((720, 1280, 3), np.uint8)
    assert m(black).brightness < 1


def test_overexposed_flag():
    white = np.full((720, 1280, 3), 250, np.uint8)
    assert "overexposed" in m(white).flags


def test_metrics_resolution_independent():
    img = scene_image("exit_sign")
    small = cv2.resize(img, (640, 360), interpolation=cv2.INTER_AREA)
    a, b = m(img), m(small)
    assert abs(a.brightness - b.brightness) < 3
    assert 0.5 < a.sharpness / b.sharpness < 2.0


def test_text_likelihood_separates_text_from_blank():
    assert text_likelihood(to_grey(scene_image("blank_wall"))) == 0.0
    for sid in ("exit_sign", "room_204_door", "sortie_secours"):
        assert text_likelihood(to_grey(scene_image(sid))) > 0.0, sid


def test_phash_distance_bounds():
    a = phash_hex(scene_image("exit_sign"))
    assert hash_distance(a, a) == 0.0
    assert 0.0 < hash_distance(a, phash_hex(scene_image("push_door"))) <= 1.0


def test_gamma_brightens_dark_and_is_bounded():
    assert gamma_for_brightness(20) < 1.0
    assert gamma_for_brightness(240) == 1.0
    assert 0.3 <= gamma_for_brightness(1) <= 1.0


def test_enhancement_brightens_dark_frame_and_records_ops():
    dark = scene_image("exit_dark")
    q = m(dark)
    res = enhance(dark, q.flags, q.brightness)
    assert res.changed
    assert any(op.startswith("gamma") for op in res.ops) and any(op.startswith("clahe") for op in res.ops)
    assert m(res.image).brightness > q.brightness * 2
    assert res.image.shape == dark.shape


def test_enhancement_noop_for_good_frame():
    img = scene_image("exit_sign")
    q = m(img)
    res = enhance(img, q.flags, q.brightness)
    assert not res.changed and res.image is img


def test_selector_first_then_duplicate_then_novel():
    sel = FrameSelector(CFG)
    a = scene_image("exit_sign")
    d1 = sel.evaluate(a)
    assert d1.action == "keep" and d1.reason == "first_view"
    sel.remember("f1", d1.metrics)
    d2 = sel.evaluate(pan(scene_image("exit_sign", seed=5), 15))  # hand-held jitter + new noise
    assert d2.action == "refresh" and d2.duplicate_of == "f1"
    d3 = sel.evaluate(scene_image("push_door"))
    assert d3.action == "keep" and d3.reason == "novel_scene"


def test_selector_featureless_wall_is_not_repeatedly_novel():
    """Regression (BUG-003): pHash flips on flat images; SSIM must keep them as one view."""
    sel = FrameSelector(CFG)
    first = sel.evaluate(scene_image("blank_wall", seed=0))
    sel.remember("w", first.metrics)
    for seed in range(1, 6):
        d = sel.evaluate(pan(scene_image("blank_wall", seed=seed), seed * 4))
        assert d.action == "refresh", (seed, d.novelty)


def test_selector_rejects_blurry_and_black():
    sel = FrameSelector(CFG)
    assert sel.evaluate(scene_image("exit_blurry")).action == "reject"
    black = np.full((720, 1280, 3), 3, np.uint8)
    d = sel.evaluate(black)
    assert d.action == "reject" and d.reason == "too_dark"


def test_selector_keeps_dark_but_usable_frame():
    sel = FrameSelector(CFG)
    d = sel.evaluate(scene_image("exit_dark"))
    assert d.action == "keep" and "dark" in d.metrics.flags


def test_selector_forget():
    sel = FrameSelector(CFG)
    d = sel.evaluate(scene_image("exit_sign"))
    sel.remember("f1", d.metrics)
    sel.forget({"f1"})
    assert sel.evaluate(scene_image("exit_sign")).reason == "first_view"


def test_face_blur_regions_changes_only_box():
    img = scene_image("exit_sign")
    out = blur_regions(img, [(100, 100, 80, 80)])
    assert not np.array_equal(out[100:180, 100:180], img[100:180, 100:180])
    assert np.array_equal(out[400:500, 900:1000], img[400:500, 900:1000])
    assert blur_regions(img, []) is img


def test_motion_blur_flagged_and_rejected_but_blank_wall_is_not():
    """Regression (BUG-005): horizontal motion blur kept Laplacian variance high, OCR CER ~0.99."""
    k = np.zeros((25, 25), np.float32)
    k[12, :] = 1 / 25
    moving = cv2.filter2D(scene_image("exit_sign"), -1, k)
    q = m(moving)
    assert "motion_blur" in q.flags and "blurry" in q.flags
    sel = FrameSelector(CFG)
    assert sel.evaluate(moving).reason == "motion_blur"
    for sid in ("blank_wall", "exit_sign", "room_204_door"):
        assert "motion_blur" not in m(scene_image(sid)).flags, sid
