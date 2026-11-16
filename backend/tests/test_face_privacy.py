"""Face blurring (privacy redaction only; nothing is recognised or compared).

Test face: scikit-image's ``astronaut`` (NASA photo of Eileen Collins, public domain), already installed as an
EasyOCR dependency, so no photo of a real person is committed to the repository.
"""

from __future__ import annotations

import asyncio

import av
import cv2
import numpy as np
import pytest
from skimage import data

from app.services.image_processing import privacy as P
from app.services.webrtc.tracks import ForwardedVideoTrack


@pytest.fixture(scope="module")
def face() -> np.ndarray:
    return cv2.cvtColor(data.astronaut(), cv2.COLOR_RGB2BGR)


def _rot(img: np.ndarray, deg: float) -> np.ndarray:
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), deg, 1)
    return cv2.warpAffine(img, m, (w, h), borderMode=cv2.BORDER_REFLECT)


def _in_phone_frame(img: np.ndarray, f: float) -> np.ndarray:
    canvas = np.full((960, 540, 3), 120, np.uint8)
    s = cv2.resize(img, None, fx=f, fy=f)
    canvas[300 : 300 + s.shape[0], 100 : 100 + s.shape[1]] = s
    return canvas


def test_the_pinned_yunet_detector_is_used():
    assert P.detector_name() == "yunet-2023mar"


@pytest.mark.parametrize(
    "variant",
    ["frontal", "rotated 30", "rotated -45", "dim", "small in a phone frame"],
)
def test_faces_are_found_also_tilted_small_and_dim(face: np.ndarray, variant: str):
    img = {
        "frontal": face,
        "rotated 30": _rot(face, 30),  # the old Haar detector missed these
        "rotated -45": _rot(face, -45),
        "dim": (face * 0.35).astype(np.uint8),
        "small in a phone frame": _in_phone_frame(face, 0.35),
    }[variant]
    assert len(P.face_boxes(img)) >= 1


def test_no_faces_on_a_blank_wall():
    assert P.face_boxes(np.full((960, 540, 3), 90, np.uint8)) == []


def _detail(img: np.ndarray, box: tuple[int, int, int, int]) -> float:
    x, y, w, h = box
    return float(cv2.Laplacian(cv2.cvtColor(img[y : y + h, x : x + w], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())


def test_blurring_removes_the_facial_detail(face: np.ndarray):
    # (a detector may still see a head-shaped blob: it reacts to the layout, not to who it is)
    boxes = P.face_boxes(face)
    out = P.blur_regions(face, boxes)
    assert _detail(out, boxes[0]) < 0.02 * _detail(face, boxes[0]), "over 98 % of the facial detail removed"


def test_person_without_a_found_face_gets_the_head_area_blurred():
    # two people seen by the object detector; only the second one's face was found
    persons = [(0.10, 0.20, 0.30, 0.90), (0.60, 0.20, 0.80, 0.90)]
    faces = [(int(0.65 * 1000), int(0.25 * 1000), 60, 60)]
    heads = P.head_boxes_for_people(persons, faces, 1000, 1000)
    assert len(heads) == 1
    x, y, w, h = heads[0]
    assert 100 <= x and x + w <= 300 and y == 200 and 0 < h <= 0.3 * 700 + 1  # top of the first person only


def test_live_redactor_searches_at_most_every_interval_and_holds_briefly(monkeypatch: pytest.MonkeyPatch):
    calls: list[int] = []
    results = iter([[(10, 10, 40, 40)], [], [], []])

    def fake(img: np.ndarray):
        calls.append(1)
        return next(results)

    monkeypatch.setattr(P, "face_boxes", fake)
    r = P.LiveFaceRedactor(detect_every_s=0.2, hold_s=0.5)
    img = np.full((120, 120, 3), 200, np.uint8)
    img[10:50, 10:50] = 0  # something to blur
    assert not np.array_equal(r.apply(img, now=0.0), img)  # found -> blurred
    assert not np.array_equal(r.apply(img, now=0.1), img)  # no new search yet: same boxes
    assert len(calls) == 1
    assert not np.array_equal(r.apply(img, now=0.3), img)  # missed once: still held (no flash)
    assert np.array_equal(r.apply(img, now=0.7), img)  # gone for > hold_s: no blur
    assert len(calls) == 3


def test_the_helpers_live_view_is_redacted_before_it_is_sent(face: np.ndarray):
    async def go() -> np.ndarray:
        track = ForwardedVideoTrack(max_fps=100, redact=P.LiveFaceRedactor().apply)
        track.push(av.VideoFrame.from_ndarray(face, format="bgr24"))
        out = await track.recv()
        track.stop()
        return out.to_ndarray(format="bgr24")

    sent = asyncio.run(go())
    box = P.face_boxes(face)[0]
    assert _detail(sent, box) < 0.05 * _detail(face, box), "the face is blurred before it leaves the server"
