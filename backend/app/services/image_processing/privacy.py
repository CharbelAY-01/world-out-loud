"""Privacy redaction: blur faces in *stored* frames.

This uses OpenCV's Haar cascade purely to locate face-shaped regions so they can be blurred. It never
extracts face embeddings, never compares faces and never identifies anyone (no face recognition).
"""

from __future__ import annotations

import threading

import cv2
import numpy as np

_lock = threading.Lock()
_cascade: cv2.CascadeClassifier | None = None


def _get() -> cv2.CascadeClassifier:
    global _cascade
    with _lock:
        if _cascade is None:
            cascade_dir = cv2.data.haarcascades  # type: ignore[attr-defined]
            _cascade = cv2.CascadeClassifier(cascade_dir + "haarcascade_frontalface_default.xml")
        return _cascade


def face_boxes(bgr: np.ndarray) -> list[tuple[int, int, int, int]]:
    grey = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    h, w = grey.shape
    min_side = max(24, int(min(h, w) * 0.06))
    faces = _get().detectMultiScale(grey, scaleFactor=1.15, minNeighbors=6, minSize=(min_side, min_side))
    return [tuple(int(v) for v in f) for f in faces]  # type: ignore[misc]


def blur_regions(bgr: np.ndarray, boxes: list[tuple[int, int, int, int]]) -> np.ndarray:
    if not boxes:
        return bgr
    out = bgr.copy()
    h, w = out.shape[:2]
    for x, y, bw, bh in boxes:
        pad = int(0.15 * max(bw, bh))
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(w, x + bw + pad), min(h, y + bh + pad)
        roi = out[y0:y1, x0:x1]
        k = max(15, (max(bw, bh) // 3) | 1)
        out[y0:y1, x0:x1] = cv2.GaussianBlur(roi, (k, k), 0)
    return out
