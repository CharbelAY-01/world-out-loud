"""Embedding adapters. Each embedder declares an explicit embedding *space*; vectors from different
spaces are stored with their space id and dimension (pgvector rows) and are never compared with each other.

Spaces:
* text  - ``paraphrase-multilingual-MiniLM-L12-v2`` (384-d): frame documents (OCR + labels) vs. query
* image - ``clip-ViT-B-32`` (512-d): CLIP image encoder for frames; the query is encoded with
          ``clip-ViT-B-32-multilingual-v1``, which was distilled into the same CLIP text/image space.
* text (fallback) - ``hashing-trigram-256-v1``: deterministic character-trigram hashing (no model).
"""

from __future__ import annotations

import hashlib
from typing import Any, Protocol

import cv2
import numpy as np

from app.core.text import char_ngrams


def l2n(v: np.ndarray) -> np.ndarray:
    v = np.asarray(v, dtype=np.float32)
    if v.ndim == 1:
        v = v[None, :]
    n = np.linalg.norm(v, axis=1, keepdims=True)
    n[n == 0] = 1.0
    return (v / n).astype(np.float32)


class TextEmbedder(Protocol):
    space: str
    dim: int

    def encode(self, texts: list[str]) -> np.ndarray: ...


class HashingTextEmbedder:
    """Deterministic, dependency-free fallback. Captures lexical (not semantic) similarity."""

    space = "hashing-trigram-256-v1"
    dim = 256

    def encode(self, texts: list[str]) -> np.ndarray:
        out = np.zeros((len(texts), self.dim), dtype=np.float32)
        for i, t in enumerate(texts):
            for g in char_ngrams(t):
                h = int(hashlib.md5(g.encode(), usedforsecurity=False).hexdigest()[:8], 16)
                out[i, h % self.dim] += 1.0 if (h >> 31) & 1 else -1.0
        return l2n(out)


class SentenceTransformerTextEmbedder:
    def __init__(self, model_id: str) -> None:
        from sentence_transformers import SentenceTransformer

        self.model: Any = SentenceTransformer(model_id, device="cpu")
        self.space = model_id
        self.dim = int(self.model.get_embedding_dimension())

    def encode(self, texts: list[str]) -> np.ndarray:
        return l2n(self.model.encode(texts, convert_to_numpy=True, normalize_embeddings=True))


class ClipEmbedder:
    """CLIP image encoder + multilingual text encoder aligned to the same 512-d space."""

    def __init__(self, image_model_id: str, text_model_id: str) -> None:
        from sentence_transformers import SentenceTransformer

        self.image_model: Any = SentenceTransformer(image_model_id, device="cpu")
        self.text_model: Any = SentenceTransformer(text_model_id, device="cpu")
        self.space = image_model_id
        self.dim = 512

    def encode_images(self, bgrs: list[np.ndarray]) -> np.ndarray:
        from PIL import Image

        imgs = [Image.fromarray(cv2.cvtColor(b, cv2.COLOR_BGR2RGB)) for b in bgrs]
        return l2n(self.image_model.encode(imgs, convert_to_numpy=True))

    def encode_texts(self, texts: list[str]) -> np.ndarray:
        return l2n(self.text_model.encode(texts, convert_to_numpy=True))
