"""OCR adapter. Default engine: EasyOCR (Apache-2.0) with the Latin model for English + French, CPU."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Protocol, TypeVar

import cv2
import numpy as np

from app.core.text import normalize

_FR_HINTS = re.compile(
    r"[àâçéèêëîïôûùüÿœ]|\b(sortie|entrée|entree|porte|toilettes|salle|étage|etage|ascenseur|escalier|"
    r"poussez|tirez|fermé|ferme|ouvert|interdit|attention|danger|accueil|le|la|les|de|des|du)\b",
    re.IGNORECASE,
)
_EN_HINTS = re.compile(
    r"\b(exit|entrance|door|push|pull|room|floor|closed|open|toilet|restroom|stairs|elevator|lift|"
    r"caution|warning|welcome|the|of|and|to|no)\b",
    re.IGNORECASE,
)


@dataclass(slots=True)
class OcrResult:
    text: str
    normalized: str
    confidence: float | None
    bbox: list[float]  # normalised [x0, y0, x1, y1]
    language: str | None


_S = TypeVar("_S")  # OcrResult or the OcrSpan ORM row (anything with a normalised .bbox)


def _box(r: Any) -> list[float]:
    return list(r.bbox)


class OcrEngine(Protocol):
    model_id: str

    def read(self, bgr: np.ndarray) -> list[OcrResult]: ...


def guess_language(text: str) -> str | None:
    fr = len(_FR_HINTS.findall(text))
    en = len(_EN_HINTS.findall(text))
    if fr == en == 0:
        return None
    return "fr" if fr > en else "en"


class EasyOcrEngine:
    def __init__(self, languages: list[str], min_confidence: float) -> None:
        import easyocr  # heavy import, deferred

        self.reader: Any = easyocr.Reader(languages, gpu=False, verbose=False)
        self.model_id = f"easyocr-1.7.2[{'+'.join(languages)}]"
        self.min_confidence = min_confidence

    def read(self, bgr: np.ndarray) -> list[OcrResult]:
        h, w = bgr.shape[:2]
        scale = 1.0
        if w > 1280:
            scale = 1280.0 / w
            bgr = cv2.resize(bgr, (1280, int(h * scale)), interpolation=cv2.INTER_AREA)
        hh, ww = bgr.shape[:2]
        raw = self.reader.readtext(bgr, detail=1, paragraph=False)
        out: list[OcrResult] = []
        for box, text, conf in raw:
            text = str(text).strip()
            if not text or float(conf) < self.min_confidence:
                continue
            xs = [float(p[0]) for p in box]
            ys = [float(p[1]) for p in box]
            out.append(
                OcrResult(
                    text=text,
                    normalized=normalize(text),
                    confidence=round(float(conf), 4),
                    bbox=[
                        max(0.0, min(xs) / ww),
                        max(0.0, min(ys) / hh),
                        min(1.0, max(xs) / ww),
                        min(1.0, max(ys) / hh),
                    ],
                    language=guess_language(text),
                )
            )
        return reading_order(out)


def reading_order(spans: list[_S]) -> list[_S]:
    """Top-to-bottom lines, left-to-right within a line. Spans whose vertical centres are within half a
    line height belong to the same line (rounding y coordinates split lines; see BUG-021)."""
    lines: list[list[_S]] = []
    for s in sorted(spans, key=lambda r: (_box(r)[1] + _box(r)[3]) / 2):
        b = _box(s)
        cy, h = (b[1] + b[3]) / 2, max(1e-6, b[3] - b[1])
        if lines:
            last = lines[-1]
            lcy = sum((_box(r)[1] + _box(r)[3]) / 2 for r in last) / len(last)
            lh = max(_box(r)[3] - _box(r)[1] for r in last)
            if abs(cy - lcy) < 0.5 * max(h, lh):
                last.append(s)
                continue
        lines.append([s])
    return [s for line in lines for s in sorted(line, key=lambda r: _box(r)[0])]
