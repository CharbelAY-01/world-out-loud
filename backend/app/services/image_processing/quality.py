"""Cheap, deterministic image quality measurements used for frame selection.

All metrics are computed on a grey image resized to ``ANALYSIS_WIDTH`` pixels wide so thresholds are
independent of the camera resolution.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import imagehash
import numpy as np
from PIL import Image

ANALYSIS_WIDTH = 640
cv2.ocl.setUseOpenCL(False)  # not used; avoids an OpenCL teardown crash at interpreter exit on Windows


@dataclass(slots=True)
class QualityMetrics:
    sharpness: float  # variance of Laplacian (higher = sharper)
    brightness: float  # mean luminance 0..255
    contrast: float  # std-dev of luminance
    clipped_dark: float  # fraction of pixels < 16
    clipped_bright: float  # fraction of pixels > 240
    text_score: float  # 0..1 heuristic likelihood of printed text (edge/MSER density)
    phash: str
    thumb: np.ndarray | None = None  # 64x36 blurred grey thumbnail for SSIM
    anisotropy: float = 1.0  # min/max gradient energy across x/y on strong edges (motion blur -> ~0)
    edge_density: float = 0.0
    flags: list[str] = field(default_factory=list)


def to_grey(bgr: np.ndarray) -> np.ndarray:
    h, w = bgr.shape[:2]
    if w != ANALYSIS_WIDTH:
        scale = ANALYSIS_WIDTH / float(w)
        bgr = cv2.resize(bgr, (ANALYSIS_WIDTH, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr


def sharpness(grey: np.ndarray) -> float:
    return float(cv2.Laplacian(grey, cv2.CV_64F).var())


def phash_hex(bgr: np.ndarray) -> str:
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    return str(imagehash.phash(Image.fromarray(rgb), hash_size=8))


def thumbnail(grey: np.ndarray) -> np.ndarray:
    t = cv2.resize(grey, (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)
    return cv2.GaussianBlur(t, (3, 3), 0)


def ssim(a: np.ndarray, b: np.ndarray) -> float:
    """Mean structural similarity of two thumbnails (Wang et al. 2004, Gaussian window)."""
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    mu_a, mu_b = cv2.GaussianBlur(a, (7, 7), 1.5), cv2.GaussianBlur(b, (7, 7), 1.5)
    var_a = cv2.GaussianBlur(a * a, (7, 7), 1.5) - mu_a**2
    var_b = cv2.GaussianBlur(b * b, (7, 7), 1.5) - mu_b**2
    cov = cv2.GaussianBlur(a * b, (7, 7), 1.5) - mu_a * mu_b
    m = ((2 * mu_a * mu_b + c1) * (2 * cov + c2)) / ((mu_a**2 + mu_b**2 + c1) * (var_a + var_b + c2))
    return float(m.mean())


def hash_distance(a: str, b: str) -> float:
    """Normalised Hamming distance between two 64-bit pHash hex strings (0 = identical, 1 = opposite)."""
    return (imagehash.hex_to_hash(a) - imagehash.hex_to_hash(b)) / 64.0


def gradient_stats(grey: np.ndarray) -> tuple[float, float]:
    """(anisotropy, edge density). Linear motion blur suppresses gradients along the motion direction
    while Laplacian variance can stay high, so it needs its own detector."""
    g = grey.astype(np.float32)
    gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.hypot(gx, gy)
    density = float((mag > 60).mean())
    strong = mag > np.percentile(mag, 90)
    if not strong.any():
        return 1.0, density
    ex, ey = float((gx[strong] ** 2).mean()), float((gy[strong] ** 2).mean())
    return (min(ex, ey) / max(ex, ey) if max(ex, ey) > 0 else 1.0), density


MOTION_ANISOTROPY = 0.12
MIN_EDGE_DENSITY = 0.02  # below this the view is featureless and anisotropy is meaningless


def text_likelihood(grey: np.ndarray) -> float:
    """Heuristic text-presence score (0..1) from MSER character candidates grouped into text lines.

    Printed text yields several stable regions of similar height, horizontally adjacent. The score is
    the number of such lines (>= 3 characters) divided by 3. It only biases frame *retention*; it is never
    used as OCR evidence.
    """
    mser = cv2.MSER_create(delta=5, min_area=30, max_area=4000)  # type: ignore[attr-defined]
    _, boxes = mser.detectRegions(grey)
    h = grey.shape[0]
    cands = sorted(
        (
            (int(x), int(y), int(bw), int(bh))
            for x, y, bw, bh in boxes
            if 8 <= bh <= h * 0.3 and bh * 0.15 <= bw <= bh * 2.5
        ),
        key=lambda b: (b[1] + b[3] // 2, b[0]),
    )
    lines = 0
    used: set[int] = set()
    for i, (x, y, bw, bh) in enumerate(cands):
        if i in used:
            continue
        n, cy, right = 1, y + bh / 2, x + bw
        for j in range(i + 1, len(cands)):
            x2, y2, bw2, bh2 = cands[j]
            if abs((y2 + bh2 / 2) - cy) < bh * 0.4 and 0.6 < bh2 / bh < 1.6 and -bh < x2 - right < bh * 1.2:
                n += 1
                used.add(j)
                right = max(right, x2 + bw2)
        if n >= 3:
            lines += 1
    return float(min(1.0, lines / 3.0))


def measure(
    bgr: np.ndarray,
    *,
    blur_threshold: float,
    dark_threshold: float,
    bright_threshold: float,
    min_contrast: float,
) -> QualityMetrics:
    grey = to_grey(bgr)
    mean = float(grey.mean())
    std = float(grey.std())
    n = grey.size
    m = QualityMetrics(
        sharpness=sharpness(grey),
        brightness=mean,
        contrast=std,
        clipped_dark=float(np.count_nonzero(grey < 16)) / n,
        clipped_bright=float(np.count_nonzero(grey > 240)) / n,
        text_score=text_likelihood(grey),
        phash=phash_hex(bgr),
        thumb=thumbnail(grey),
    )
    m.anisotropy, m.edge_density = gradient_stats(grey)
    if m.sharpness < blur_threshold:
        m.flags.append("blurry")
    if m.edge_density >= MIN_EDGE_DENSITY and m.anisotropy < MOTION_ANISOTROPY:
        m.flags.append("motion_blur")
        if "blurry" not in m.flags:
            m.flags.append("blurry")
    if mean < dark_threshold:
        m.flags.append("dark")
    if mean > bright_threshold or m.clipped_bright > 0.35:
        m.flags.append("overexposed")
    if std < min_contrast:
        m.flags.append("low_contrast")
    return m
