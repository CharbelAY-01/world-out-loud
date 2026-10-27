"""Conventional (non-generative) enhancement for dark, low-contrast or slightly blurred frames.

Only classical, information-preserving operations are used: gamma correction, CLAHE on the luminance
channel, mild non-local-means denoising and unsharp masking. Nothing here can invent text: every
operation is a pixel-wise or local-neighbourhood transform of observed data. The original frame is kept
for traceability and OCR records which variant it read.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(slots=True)
class EnhancementResult:
    image: np.ndarray
    ops: list[str]

    @property
    def changed(self) -> bool:
        return bool(self.ops)


def gamma_for_brightness(mean: float, target: float = 115.0) -> float:
    """Gamma (<1 brightens) that maps the current mean luminance roughly to ``target``."""
    mean = min(max(mean, 1.0), 254.0)
    g = np.log(target / 255.0) / np.log(mean / 255.0)
    return float(np.clip(g, 0.3, 1.0))


def apply_gamma(bgr: np.ndarray, gamma: float) -> np.ndarray:
    lut = np.array([((i / 255.0) ** gamma) * 255.0 for i in range(256)], dtype=np.uint8)
    return cv2.LUT(bgr, lut)


def clahe_luma(bgr: np.ndarray, clip: float = 2.0, grid: int = 8) -> np.ndarray:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_chan, a_chan, b_chan = cv2.split(lab)
    l_chan = cv2.createCLAHE(clipLimit=clip, tileGridSize=(grid, grid)).apply(l_chan)
    return cv2.cvtColor(cv2.merge((l_chan, a_chan, b_chan)), cv2.COLOR_LAB2BGR)


def unsharp(bgr: np.ndarray, amount: float = 0.8, sigma: float = 1.2) -> np.ndarray:
    blur = cv2.GaussianBlur(bgr, (0, 0), sigma)
    return cv2.addWeighted(bgr, 1.0 + amount, blur, -amount, 0)


def enhance(bgr: np.ndarray, flags: list[str], brightness: float) -> EnhancementResult:
    """Apply only the corrections that the quality flags call for."""
    img = bgr
    ops: list[str] = []
    if "dark" in flags:
        g = gamma_for_brightness(brightness)
        img = apply_gamma(img, g)
        ops.append(f"gamma({g:.2f})")
        # dark frames are noisy; denoise lightly before boosting local contrast
        img = cv2.fastNlMeansDenoisingColored(img, None, 5, 5, 7, 21)
        ops.append("nlmeans_denoise(h=5)")
    if "dark" in flags or "low_contrast" in flags or "overexposed" in flags:
        img = clahe_luma(img)
        ops.append("clahe(clip=2.0,grid=8)")
    if "blurry" in flags:
        img = unsharp(img)
        ops.append("unsharp(amount=0.8,sigma=1.2)")
    return EnhancementResult(image=img, ops=ops)
