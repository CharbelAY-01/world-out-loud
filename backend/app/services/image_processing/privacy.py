"""Privacy redaction: blur faces in stored frames and in the live view the helper watches.

Faces are only *located* so they can be blurred: no face embeddings are extracted, no faces are compared and
nobody is identified (no face recognition).

Detector: OpenCV YuNet (``opencv/face_detection_yunet``, MIT, 232 KB ONNX, pinned revision + SHA-256) which
finds frontal, angled, small and partly turned faces on CPU in a few milliseconds. If it cannot be loaded, the
older Haar cascades (frontal + profile) are used. The detection threshold is deliberately low: for privacy a
blurred patch of wall is better than a visible face.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from collections.abc import Iterable, Sequence
from pathlib import Path

import cv2
import numpy as np

logger = logging.getLogger(__name__)

YUNET_REPO = "opencv/face_detection_yunet"
YUNET_REVISION = "3cc26e7f1014a5ee5d74a42acee58bafc9d0a310"
YUNET_FILE = "face_detection_yunet_2023mar.onnx"
YUNET_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
YUNET_SCORE = 0.55  # library default 0.9; lower = more faces blurred (privacy first)
_DETECT_SIDE = 640  # faces are found on a downscaled copy (speed); boxes are scaled back

Box = tuple[int, int, int, int]  # x, y, w, h in pixels

_lock = threading.Lock()  # cv2 detectors are not thread-safe (frame worker + live view share them)
_yunet: cv2.FaceDetectorYN | None = None
_yunet_tried = False
_haar: list[cv2.CascadeClassifier] | None = None


def yunet_model_path() -> Path | None:
    """The pinned YuNet ONNX from the Hugging Face cache (downloaded once; works offline after that)."""
    try:
        from huggingface_hub import hf_hub_download

        p = Path(hf_hub_download(YUNET_REPO, YUNET_FILE, revision=YUNET_REVISION))
    except Exception as exc:
        logger.warning("YuNet face detector unavailable (%s); using the Haar fallback", exc)
        return None
    if hashlib.sha256(p.read_bytes()).hexdigest() != YUNET_SHA256:
        logger.error("YuNet model checksum mismatch at %s; not used", p)
        return None
    return p


def _get_yunet() -> cv2.FaceDetectorYN | None:
    global _yunet, _yunet_tried
    if not _yunet_tried:
        _yunet_tried = True
        path = yunet_model_path()
        if path is not None:
            try:
                _yunet = cv2.FaceDetectorYN.create(str(path), "", (320, 320), YUNET_SCORE, 0.3, 5000)
            except cv2.error as exc:
                logger.warning("YuNet failed to load (%s); using the Haar fallback", exc)
    return _yunet


def _get_haar() -> list[cv2.CascadeClassifier]:
    global _haar
    if _haar is None:
        d = cv2.data.haarcascades  # type: ignore[attr-defined]
        _haar = [
            cv2.CascadeClassifier(d + "haarcascade_frontalface_default.xml"),
            cv2.CascadeClassifier(d + "haarcascade_profileface.xml"),
        ]
    return _haar


def detector_name() -> str:
    with _lock:
        return "yunet-2023mar" if _get_yunet() is not None else "haar-frontal+profile"


def face_boxes(bgr: np.ndarray) -> list[Box]:
    h, w = bgr.shape[:2]
    if h < 16 or w < 16:
        return []
    scale = min(1.0, _DETECT_SIDE / max(h, w))
    small = (
        bgr
        if scale == 1.0
        else cv2.resize(bgr, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)
    )
    sh, sw = small.shape[:2]
    with _lock:
        det = _get_yunet()
        if det is not None:
            det.setInputSize((sw, sh))
            _, faces = det.detect(small)
            found = [] if faces is None else [tuple(f[:4]) for f in faces]
        else:
            grey = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
            side = max(20, int(min(sh, sw) * 0.04))
            found = []
            for i, c in enumerate(_get_haar()):
                for img, flipped in ((grey, False), (cv2.flip(grey, 1), True)) if i else ((grey, False),):
                    for x, y, fw, fh in c.detectMultiScale(img, 1.1, 4, minSize=(side, side)):
                        found.append((sw - x - fw if flipped else x, y, fw, fh))
    out: list[Box] = []
    for x, y, fw, fh in found:
        bx, by = max(0, int(x / scale)), max(0, int(y / scale))
        out.append((bx, by, min(w - bx, int(fw / scale)), min(h - by, int(fh / scale))))
    return [b for b in out if b[2] > 0 and b[3] > 0]


def head_boxes_for_people(
    persons: Iterable[Sequence[float]], faces: Sequence[Box], width: int, height: int
) -> list[Box]:
    """Fallback for people whose face was not found (turned away, blurred, far): blur their head area.

    ``persons`` are normalised [x0, y0, x1, y1] boxes from the object detector. A person whose box already
    contains a found face is left alone.
    """
    out: list[Box] = []
    for x0, y0, x1, y1 in persons:
        px0, py0, px1, py1 = x0 * width, y0 * height, x1 * width, y1 * height
        if any(px0 <= fx + fw / 2 <= px1 and py0 <= fy + fh / 2 <= py1 for fx, fy, fw, fh in faces):
            continue
        pw, ph = px1 - px0, py1 - py0
        if pw < 8 or ph < 8:
            continue
        head_h = min(ph * 0.3, pw * 1.1)  # a standing person's head is in the top ~30% of the box
        hw = min(pw, max(pw * 0.7, head_h))
        hx = px0 + (pw - hw) / 2
        out.append((int(hx), int(py0), int(hw), int(head_h)))
    return out


def blur_regions(bgr: np.ndarray, boxes: Sequence[Box]) -> np.ndarray:
    """Pixelate then blur each region (with a margin): unreadable, and not reversible by sharpening."""
    if not boxes:
        return bgr
    out = bgr.copy()
    h, w = out.shape[:2]
    for x, y, bw, bh in boxes:
        pad = int(0.2 * max(bw, bh))
        x0, y0 = max(0, x - pad), max(0, y - int(0.4 * bh))  # face boxes stop at the brow: cover the hair too
        x1, y1 = min(w, x + bw + pad), min(h, y + bh + pad)
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        roi = out[y0:y1, x0:x1]
        bs = max(2, max(x1 - x0, y1 - y0) // 8)  # ~8 blocks across the face
        tiny = cv2.resize(
            roi, (max(1, (x1 - x0) // bs), max(1, (y1 - y0) // bs)), interpolation=cv2.INTER_AREA
        )
        mosaic = cv2.resize(tiny, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)
        k = max(9, (max(x1 - x0, y1 - y0) // 4) | 1)
        out[y0:y1, x0:x1] = cv2.GaussianBlur(mosaic, (k, k), 0)
    return out


class LiveFaceRedactor:
    """Blurs faces in the live video forwarded to the helper.

    Faces are searched at most every ``detect_every_s`` (CPU); between searches the last boxes are reused,
    and a face stays blurred for ``hold_s`` after it was last found, so a missed detection on one frame does
    not flash the face.
    """

    def __init__(self, detect_every_s: float = 0.2, hold_s: float = 0.8) -> None:
        self.detect_every_s = detect_every_s
        self.hold_s = hold_s
        self._boxes: list[Box] = []
        self._detected_at = float("-inf")  # search on the very first frame
        self._seen_at = float("-inf")
        self.frames = 0
        self.frames_blurred = 0

    def apply(self, bgr: np.ndarray, now: float | None = None) -> np.ndarray:
        now = time.monotonic() if now is None else now
        if now - self._detected_at >= self.detect_every_s:
            self._detected_at = now
            found = face_boxes(bgr)
            if found:
                self._boxes, self._seen_at = found, now
        boxes = self._boxes if now - self._seen_at <= self.hold_s else []
        self.frames += 1
        if boxes:
            self.frames_blurred += 1
        return blur_regions(bgr, boxes)
