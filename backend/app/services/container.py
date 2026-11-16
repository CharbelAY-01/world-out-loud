"""Wires AI adapters into a registry and exposes the operations the pipeline needs, with explicit,
truthful fallbacks (e.g. hashing text embeddings when the transformer model is unavailable)."""

from __future__ import annotations

import logging
import time
from typing import Any

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.orm import EmbeddingRecord, Frame
from app.services.detection.engine import CombinedDetector, DetectionResult
from app.services.embeddings.embedders import HashingTextEmbedder, TextEmbedder, l2n
from app.services.embeddings.vector_store import VectorStore
from app.services.ocr.engine import OcrResult
from app.services.registry import ModelSlot, ModelUnavailable, Registry, torch_device

logger = logging.getLogger("wol.ai")


class AIServices:
    def __init__(self, settings: Settings, vectors: VectorStore) -> None:
        self.s = settings
        self.vectors = vectors
        self.registry = Registry()
        self.hashing = HashingTextEmbedder()
        dev = torch_device()
        self._set_threads()

        def ocr_loader() -> Any:
            from app.services.ocr.engine import EasyOcrEngine

            return EasyOcrEngine(settings.ocr_languages, settings.ocr_min_confidence)

        def det_loader() -> Any:
            from app.services.detection.engine import HfClosedSetDetector, HfOpenVocabDetector

            dets: list[Any] = [HfClosedSetDetector(settings.detector_model, settings.detector_threshold)]
            if settings.open_vocab_model:
                dets.append(
                    HfOpenVocabDetector(
                        settings.open_vocab_model, settings.open_vocab_labels, settings.open_vocab_threshold
                    )
                )
            return CombinedDetector(dets)

        def depth_loader() -> Any:
            from app.services.depth.engine import DEPTH_REVISION, HfMetricDepth

            rev = DEPTH_REVISION if settings.depth_model.endswith("Metric-Indoor-Small-hf") else None
            return HfMetricDepth(settings.depth_model, rev or "main", settings.depth_short_side)

        def text_loader() -> Any:
            from app.services.embeddings.embedders import SentenceTransformerTextEmbedder

            return SentenceTransformerTextEmbedder(settings.text_embedding_model)

        def clip_loader() -> Any:
            from app.services.embeddings.embedders import ClipEmbedder

            return ClipEmbedder(settings.clip_image_model, settings.clip_text_model)

        def asr_loader() -> Any:
            from app.services.speech.asr import WhisperAsr

            return WhisperAsr(settings.asr_model, settings.asr_compute_type, settings.cpu_threads)

        def vlm_loader() -> Any:
            from app.services.vlm.adapter import HfVlm, LlamaCppVlm

            if settings.vlm_backend == "llamacpp":
                return LlamaCppVlm(
                    settings.vlm_llamacpp_url,
                    settings.vlm_model,
                    settings.vlm_max_new_tokens,
                    settings.vlm_timeout_s,
                )
            return HfVlm(settings.vlm_model, settings.vlm_max_new_tokens, settings.cpu_threads)

        on = settings
        self.ocr = self.registry.register(
            ModelSlot(
                "ocr",
                f"easyocr[{'+'.join(on.ocr_languages)}]",
                ocr_loader if on.ocr_backend == "easyocr" else None,
                "Apache-2.0",
                device="cpu",
            )
        )
        det_id = on.detector_model + (f" + {on.open_vocab_model}" if on.open_vocab_model else "")
        self.detector = self.registry.register(
            ModelSlot(
                "detector",
                det_id,
                det_loader if on.detector_backend == "hf" else None,
                "Apache-2.0",
                device="cpu",  # detectors are not moved to CUDA,
            )
        )
        from app.services.depth.engine import DepthScale

        self.depth_scale = DepthScale()  # model metres -> real metres, learned from known-size objects
        self.depth = self.registry.register(
            ModelSlot(
                "depth",
                on.depth_model,
                depth_loader if on.depth_backend == "hf" else None,
                "Apache-2.0",
                device="cpu",
            )
        )
        st = on.embedding_backend == "sentence-transformers"
        self.text_emb = self.registry.register(
            ModelSlot(
                "text_embedding",
                on.text_embedding_model,
                text_loader if st else None,
                "Apache-2.0",
                device="cpu",
            )
        )
        self.clip = self.registry.register(
            ModelSlot(
                "image_embedding",
                f"{on.clip_image_model} + {on.clip_text_model}",
                clip_loader if st and on.enable_image_embeddings else None,
                "MIT / Apache-2.0",
                device="cpu",
            )
        )
        self.asr = self.registry.register(
            ModelSlot(
                "asr",
                f"faster-whisper-{on.asr_model}",
                asr_loader if on.asr_backend == "faster-whisper" else None,
                "MIT",
                device="cpu",
            )
        )
        self.vlm = self.registry.register(
            ModelSlot(
                "vlm",
                on.vlm_model,
                vlm_loader if on.vlm_backend != "none" else None,
                "Apache-2.0",
                device="gpu (llama.cpp Vulkan)" if on.vlm_backend == "llamacpp" else dev,
                retry_after_s=15.0 if on.vlm_backend == "llamacpp" else 30.0,
            )
        )

    def _set_threads(self) -> None:
        try:
            import torch

            torch.set_num_threads(max(1, self.s.cpu_threads))
        except Exception:  # torch optional (CI); nothing to configure
            logger.debug("torch not installed; skipping thread configuration")

    # ---------------- perception ----------------
    def run_ocr(self, bgr: np.ndarray) -> tuple[list[OcrResult], str]:
        eng = self.ocr.get()
        t0 = time.perf_counter()
        res = eng.read(bgr)
        self.ocr.record((time.perf_counter() - t0) * 1000.0)
        return res, eng.model_id

    def run_detection(self, bgr: np.ndarray) -> tuple[list[DetectionResult], str]:
        det = self.detector.get()
        t0 = time.perf_counter()
        res = det.detect(bgr)
        self.detector.record((time.perf_counter() - t0) * 1000.0)
        return res, det.model_id

    def run_depth(self, bgr: np.ndarray) -> Any:
        """Metric depth map for one picture, or None (disabled / not loaded yet / failed): callers then fall back
        to the typical-height distance guess."""
        try:
            est = self.depth.get()
        except ModelUnavailable:
            return None
        try:
            dm = est.estimate(bgr)
        except Exception:
            logger.exception("depth estimation failed")
            return None
        self.depth.record(dm.elapsed_ms)
        return dm

    # ---------------- embeddings ----------------
    def active_text_embedder(self) -> TextEmbedder:
        if self.text_emb.status != "disabled":
            try:
                return self.text_emb.get()  # type: ignore[no-any-return]
            except ModelUnavailable:
                pass
        return self.hashing

    def index_frame(self, db: Session, frame: Frame, bgr: np.ndarray, document: str) -> list[str]:
        """Compute and persist embeddings for a frame (DB row + FAISS). Returns the spaces written."""
        written: list[str] = []
        pending: list[tuple[EmbeddingRecord, np.ndarray]] = []
        emb = self.active_text_embedder()
        t0 = time.perf_counter()
        vec = emb.encode([document])[0]
        if emb is not self.hashing:
            self.text_emb.record((time.perf_counter() - t0) * 1000.0)
        pending.append(
            (
                EmbeddingRecord(
                    frame_id=frame.id,
                    modality="text",
                    space=emb.space,
                    dim=emb.dim,
                    vector=vec.astype(np.float32).tobytes(),
                ),
                vec,
            )
        )
        if self.clip.status != "disabled":
            try:
                clip = self.clip.get()
                t1 = time.perf_counter()
                ivec = clip.encode_images([bgr])[0]
                self.clip.record((time.perf_counter() - t1) * 1000.0)
                pending.append(
                    (
                        EmbeddingRecord(
                            frame_id=frame.id,
                            modality="image",
                            space=clip.space,
                            dim=clip.dim,
                            vector=ivec.astype(np.float32).tobytes(),
                        ),
                        ivec,
                    )
                )
            except ModelUnavailable:
                pass
        for rec, _ in pending:
            db.add(rec)
        db.flush()  # assigns vector ids
        for rec, v in pending:
            idx = self.vectors.get(rec.modality, rec.space, rec.dim)
            idx.add([rec.vector_id], v[None, :])
            idx.save()
            written.append(f"{rec.modality}:{rec.space}")
        return written

    def _scores(
        self, db: Session, modality: str, space: str, dim: int, qvec: np.ndarray, frame_ids: set[str]
    ) -> dict[str, float]:
        idx = self.vectors.find(modality, space)
        if idx is None or idx.count == 0:
            return {}
        hits = idx.search(qvec, k=max(50, min(idx.count, 2000)))
        if not hits:
            return {}
        by_vid = dict(hits)
        rows = db.execute(
            select(EmbeddingRecord.vector_id, EmbeddingRecord.frame_id).where(
                EmbeddingRecord.vector_id.in_(list(by_vid)),
                EmbeddingRecord.space == space,
                EmbeddingRecord.modality == modality,
            )
        ).all()
        return {fid: by_vid[vid] for vid, fid in rows if fid in frame_ids}

    def semantic_text_scores(self, db: Session, query: str, frame_ids: set[str]) -> dict[str, float]:
        emb = self.active_text_embedder()
        q = emb.encode([query])[0]
        raw = self._scores(db, "text", emb.space, emb.dim, q, frame_ids)
        return {k: float(np.clip(v, 0.0, 1.0)) for k, v in raw.items()}

    def semantic_image_scores(self, db: Session, query: str, frame_ids: set[str]) -> dict[str, float]:
        if self.clip.status not in ("ready", "not_loaded"):
            return {}
        try:
            clip = self.clip.get()
        except ModelUnavailable:
            return {}
        q = l2n(clip.encode_texts([query]))[0]
        raw = self._scores(db, "image", clip.space, clip.dim, q, frame_ids)
        # CLIP cosine similarities live in a narrow band (~0.1-0.35); rescale to 0..1
        return {k: float(np.clip((v - 0.12) / 0.2, 0.0, 1.0)) for k, v in raw.items()}

    # ---------------- runtime ----------------
    def runtime(self) -> dict[str, Any]:
        dev = torch_device()
        vlm_ready = self.vlm.status == "ready"
        return {
            "device": dev,
            "gpu_available": dev == "cuda",
            "answer_mode": "vlm+verifier"
            if self.vlm.status != "disabled"
            else "evidence-only (deterministic)",
            "vlm_ready": vlm_ready,
            "text_embedding_space": self.active_text_embedder().space,
        }

    def preload(self) -> None:
        for slot in self.registry.slots.values():
            if slot.status == "not_loaded":
                try:
                    slot.get()
                except ModelUnavailable:
                    logger.warning("preload failed for %s", slot.name)
