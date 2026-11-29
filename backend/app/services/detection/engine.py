"""Object detection adapters (Hugging Face transformers, CPU).

* Closed-set: RT-DETR R18 (COCO 80 classes; Apache-2.0) - fast, good for chairs/tables/people/etc.
* Open-vocabulary: OWL-ViT B/32 (Apache-2.0) - adds classes absent from COCO such as "door" and "sign".

People are only ever reported with the generic label ``person``; no identity is computed anywhere.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

import cv2
import numpy as np


@dataclass(slots=True)
class DetectionResult:
    label: str
    score: float
    bbox: list[float]  # normalised [x0, y0, x1, y1]
    model: str


class Detector(Protocol):
    model_id: str

    def detect(self, bgr: np.ndarray) -> list[DetectionResult]: ...


# Detector class names (COCO and the VOC-style spellings used by RT-DETR) reworded for spoken output
# and for matching the vocabulary of the query parser.
_RENAME = {
    "dining table": "table",
    "diningtable": "table",
    "tv": "screen",
    "tvmonitor": "screen",
    "cell phone": "phone",
    "potted plant": "plant",
    "pottedplant": "plant",
    "sofa": "couch",
    "motorbike": "motorcycle",
    "aeroplane": "airplane",
}


def _to_pil(bgr: np.ndarray, max_side: int = 800) -> Any:
    from PIL import Image

    h, w = bgr.shape[:2]
    s = min(1.0, max_side / float(max(h, w)))
    if s < 1.0:
        bgr = cv2.resize(bgr, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
    return Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))


def _norm_box(box: list[float], w: int, h: int) -> list[float]:
    x0, y0, x1, y1 = box
    return [max(0.0, x0 / w), max(0.0, y0 / h), min(1.0, x1 / w), min(1.0, y1 / h)]


class HfClosedSetDetector:
    def __init__(self, model_id: str, threshold: float) -> None:
        import torch
        from transformers import AutoImageProcessor, AutoModelForObjectDetection

        self.torch = torch
        self.processor = AutoImageProcessor.from_pretrained(model_id)
        self.model = AutoModelForObjectDetection.from_pretrained(model_id).eval()
        self.model_id = model_id
        self.threshold = threshold

    def detect(self, bgr: np.ndarray) -> list[DetectionResult]:
        img = _to_pil(bgr)
        w, h = img.size
        with self.torch.inference_mode():
            inputs = self.processor(images=img, return_tensors="pt")
            outputs = self.model(**inputs)
        res = self.processor.post_process_object_detection(
            outputs, threshold=self.threshold, target_sizes=[(h, w)]
        )[0]
        out = []
        for score, label, box in zip(res["scores"], res["labels"], res["boxes"], strict=False):
            name = self.model.config.id2label[int(label)]
            name = _RENAME.get(name, name)
            out.append(
                DetectionResult(name, round(float(score), 4), _norm_box(box.tolist(), w, h), self.model_id)
            )
        return out


class HfOpenVocabDetector:
    def __init__(self, model_id: str, labels: list[str], threshold: float) -> None:
        import torch
        from transformers import OwlViTForObjectDetection, OwlViTProcessor

        self.torch = torch
        self.processor = OwlViTProcessor.from_pretrained(model_id)
        self.model = OwlViTForObjectDetection.from_pretrained(model_id).eval()
        self.model_id = model_id
        self.labels = labels
        self.threshold = threshold
        self._queries = [[f"a photo of a {lbl}" for lbl in labels]]

    def detect(self, bgr: np.ndarray) -> list[DetectionResult]:
        img = _to_pil(bgr, max_side=768)
        w, h = img.size
        with self.torch.inference_mode():
            inputs = self.processor(text=self._queries, images=img, return_tensors="pt")
            outputs = self.model(**inputs)
        res = self.processor.post_process_grounded_object_detection(
            outputs, threshold=self.threshold, target_sizes=[(h, w)]
        )[0]
        out = []
        labels = res.get("labels")
        for score, label, box in zip(res["scores"], labels, res["boxes"], strict=False):
            name = self.labels[int(label)]
            out.append(
                DetectionResult(name, round(float(score), 4), _norm_box(box.tolist(), w, h), self.model_id)
            )
        return _nms(out, 0.5)


def _iou(a: list[float], b: list[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _nms(dets: list[DetectionResult], iou: float) -> list[DetectionResult]:
    kept: list[DetectionResult] = []
    for d in sorted(dets, key=lambda d: -d.score):
        if all(k.label != d.label or _iou(k.bbox, d.bbox) < iou for k in kept):
            kept.append(d)
    return kept


class CombinedDetector:
    def __init__(self, detectors: list[Detector]) -> None:
        self.detectors = detectors
        self.model_id = "+".join(d.model_id for d in detectors)

    def detect(self, bgr: np.ndarray) -> list[DetectionResult]:
        out: list[DetectionResult] = []
        for d in self.detectors:
            out.extend(d.detect(bgr))
        return _nms(out, 0.6)
