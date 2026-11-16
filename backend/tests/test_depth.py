"""Metric depth: object distances, door width, unnamed close surfaces (synthetic depth maps with known answers)."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from app.services.depth.engine import DepthMap, DepthScale
from app.services.navigation import build_layout, compose_navigation_state, nearest_obstacle, obstacle_text

PORTRAIT = (720, 1280)


def _room(back_m: float = 5.0) -> np.ndarray:
    """Depth map (portrait, model resolution) of a far wall at ``back_m``."""
    return np.full((448, 252), back_m, np.float32)


def _put(depth: np.ndarray, box: list[float], metres: float) -> None:
    h, w = depth.shape
    depth[int(box[1] * h) : int(box[3] * h), int(box[0] * w) : int(box[2] * w)] = metres


def test_distance_in_a_box_is_measured_not_guessed() -> None:
    d = _room()
    _put(d, [0.4, 0.4, 0.6, 0.9], 1.2)
    dm = DepthMap(d, portrait=True)
    assert dm.distance_in([0.4, 0.4, 0.6, 0.9]) == pytest.approx(1.2)
    assert dm.nearest_ahead() == pytest.approx(1.2)


def test_door_width_from_depth_and_field_of_view() -> None:
    # a door 2 m away spanning 0.5 of a 43 deg (portrait width) view is 2*2*tan(21.5 deg)*0.5 = 0.79 m wide
    dm = DepthMap(_room(), portrait=True)
    assert dm.width_m([0.25, 0.1, 0.75, 0.95], 2.0) == pytest.approx(0.79, abs=0.01)


def test_layout_uses_the_depth_distance_and_says_the_door_width() -> None:
    d = _room()
    door = [0.2, 0.1, 0.77, 0.83]  # a 0.9 x 2.0 m door seen face-on from 2 m (portrait phone)
    _put(d, door, 2.0)
    raw = DepthScale(prior=1.0, alpha=0.0)  # the model's metres as they are (scaling is tested below)
    lay = build_layout([("door", 0.8, door)], *PORTRAIT, DepthMap(d, portrait=True), raw)
    item = lay.items[0]
    assert item.distance_m == pytest.approx(2.0)
    assert item.width_m == pytest.approx(0.9, abs=0.02)
    text, _ = compose_navigation_state(
        "en",
        lay,
        facts=None,
        looming_ahead=False,
        quality_flags=[],
        asks_safety=False,
        crossing=False,
        age_s=0,
    )
    assert text.startswith("Ahead: a door, about 2 meters, 90 centimeters wide.")
    fr, _ = compose_navigation_state(
        "fr",
        lay,
        facts=None,
        looming_ahead=False,
        quality_flags=[],
        asks_safety=False,
        crossing=False,
        age_s=0,
    )
    assert "90 centimètres de large" in fr


def test_an_edge_on_door_leaf_gets_no_width() -> None:
    """Real frames: an open door leaf seen from the side measured 29-47 cm - never say that."""
    d = _room()
    leaf = [0.05, 0.05, 0.25, 0.95]  # narrow, tall box
    _put(d, leaf, 1.4)
    lay = build_layout([("door", 0.8, leaf)], *PORTRAIT, DepthMap(d, portrait=True), DepthScale(1.0, 0.0))
    assert lay.items[0].width_m is None


def test_known_size_objects_set_the_metric_scale() -> None:
    """The model's metres are too large on phone pictures; a whole chair (typical height known) fixes the scale."""
    from app.services.navigation import estimate_distance_m

    chair = [0.4, 0.45, 0.6, 0.8]
    typical = estimate_distance_m("chair", chair, *PORTRAIT)
    assert typical is not None
    d = _room(back_m=8.0)
    _put(d, chair, typical / 0.5)  # the model says twice too far
    _put(d, [0.0, 0.25, 0.3, 0.65], 4.0)  # a wall on the left, no name
    dm = DepthMap(d, portrait=True)
    lay = build_layout([("chair", 0.9, chair)], *PORTRAIT, dm, None)
    assert dm.scale == pytest.approx(0.5)
    assert lay.items[0].distance_m == pytest.approx(typical)
    assert dm.nearest_in((0.0, 0.3)) == pytest.approx(2.0), "the scale applies to unnamed surfaces too"


def test_the_running_scale_learns_and_ignores_outliers() -> None:
    s = DepthScale(prior=0.6, alpha=0.5)
    assert s.update([]) == pytest.approx(0.6), "no anchor: the prior"
    assert s.update([0.4, 0.4, 9.0]) == pytest.approx(0.5), "median, outlier ignored"
    assert s.samples == 2


def test_a_cut_off_object_is_never_used_as_a_ruler() -> None:
    d = _room()
    chair = [0.4, 0.5, 0.6, 1.0]  # bottom of the chair outside the picture
    _put(d, chair, 3.0)
    dm = DepthMap(d, portrait=True)
    build_layout([("chair", 0.9, chair)], *PORTRAIT, dm, None)
    assert dm.scale == 1.0


def test_without_depth_the_typical_height_guess_still_works() -> None:
    lay = build_layout([("chair", 0.8, [0.4, 0.5, 0.6, 0.9])], *PORTRAIT)
    assert lay.items[0].distance_m is not None and lay.items[0].width_m is None


class _Services:
    def __init__(self, dets: list[Any], depth: np.ndarray | None) -> None:
        self._dets, self._depth = dets, depth

    def run_detection(self, bgr: np.ndarray) -> tuple[list[Any], str]:
        return self._dets, "fake"

    def run_depth(self, bgr: np.ndarray) -> DepthMap | None:
        return None if self._depth is None else DepthMap(self._depth, portrait=True)


FRAME = np.zeros((1280, 720, 3), np.uint8)


def test_a_wall_the_detector_has_no_name_for_still_gets_a_warning() -> None:
    d = _room()
    _put(d, [0.0, 0.0, 1.0, 1.0], 0.6)  # a wall filling the view at 0.6 m, no object detected
    cue = nearest_obstacle(_Services([], d), FRAME)
    assert cue is not None and cue["label"] is None and cue["level"] == 2 and cue["source"] == "depth"
    assert obstacle_text("en", cue) == "Stop! Something very close ahead."
    d2 = _room()
    _put(d2, [0.0, 0.0, 1.0, 1.0], 0.95)
    cue2 = nearest_obstacle(_Services([], d2), FRAME)
    assert cue2 is not None and cue2["level"] == 1
    assert obstacle_text("en", cue2) == "Careful: something ahead, less than a meter away."


def test_the_floor_in_the_lower_picture_is_not_an_obstacle() -> None:
    d = _room()
    h = d.shape[0]
    for r in range(int(0.7 * h), h):  # floor below the walking corridor: closer towards the bottom
        d[r, :] = 3.0 - 2.5 * (r - 0.7 * h) / (0.3 * h)
    assert nearest_obstacle(_Services([], d), FRAME) is None


def test_a_named_obstacle_keeps_its_name_when_it_is_the_closest_thing() -> None:
    d = _room()
    chair = [0.35, 0.3, 0.65, 0.8]
    _put(d, chair, 1.1)
    det = SimpleNamespace(label="chair", score=0.9, bbox=chair)
    cue = nearest_obstacle(_Services([det], d), FRAME)
    from app.services.navigation import estimate_distance_m

    # the whole chair is also the ruler for the depth map, so its distance is its known-size distance
    assert cue is not None and cue["label"] == "chair"
    assert cue["distance_m"] == pytest.approx(round(estimate_distance_m("chair", chair, *PORTRAIT) or 0, 1))


def test_no_depth_model_means_the_old_behaviour() -> None:
    assert nearest_obstacle(_Services([], None), FRAME) is None


@pytest.mark.ml
def test_real_depth_model_gives_plausible_metres_on_a_portrait_photo() -> None:
    """Public-domain NASA portrait (scikit-image): the subject is ~0.5-3 m from the camera."""
    import cv2
    from skimage import data

    from app.services.depth.engine import HfMetricDepth

    bgr = cv2.cvtColor(data.astronaut(), cv2.COLOR_RGB2BGR)
    dm = HfMetricDepth().estimate(bgr)
    dm.scale = DepthScale().value  # the phone-calibrated prior (no known-size object in this photo)
    face = dm.distance_in([0.35, 0.1, 0.6, 0.45])
    assert face is not None and 0.5 < face < 3.0
    assert dm.elapsed_ms < 5000
