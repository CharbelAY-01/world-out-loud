"""Background frame analysis: select -> enhance -> OCR -> detect -> redact -> store -> index -> notify.

Runs on its own thread with a bounded drop-oldest queue so heavy CPU inference never blocks the
asyncio loop or the video transport (ffmpeg runs in a separate process).
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import numpy as np
from sqlalchemy import select

from app.core.media import MediaStore
from app.core.text import char_ngrams
from app.database.base import db_session
from app.models.orm import Detection, Frame, OcrSpan, ProactiveNotice, ProcessingJob, StreamSession
from app.services.frame_selection.selector import FrameSelector, SelectionConfig
from app.services.image_processing.enhance import enhance
from app.services.image_processing.privacy import blur_regions, face_boxes, head_boxes_for_people
from app.services.registry import ModelUnavailable
from app.services.retrieval.hybrid import frame_document
from app.services.safety.proactive import ProactiveEngine

if TYPE_CHECKING:
    from app.core.config import Settings
    from app.core.events import EventBus
    from app.services.container import AIServices

logger = logging.getLogger("wol.frames")

# same threshold the answer composer uses to call a reading "confident" (answering.CONFIDENT_OCR)
CLEARER_TEXT_BELOW = 0.55


@dataclass(slots=True)
class FrameTask:
    session_id: str
    image: np.ndarray
    captured_at: datetime
    source: str = "stream"
    force_keep: bool = False
    done: threading.Event | None = None
    result: dict[str, Any] = field(default_factory=dict)


@dataclass
class SessionStats:
    sampled: int = 0
    kept: int = 0
    refreshed: int = 0
    rejected: Counter[str] = field(default_factory=Counter)
    dropped: int = 0
    failed: int = 0
    last_analysis_ms: float | None = None
    analysis_ms_total: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return {
            "sampled": self.sampled,
            "kept": self.kept,
            "refreshed": self.refreshed,
            "rejected": dict(self.rejected),
            "dropped": self.dropped,
            "failed": self.failed,
            "last_analysis_ms": self.last_analysis_ms,
            "avg_analysis_ms": (self.analysis_ms_total / self.kept) if self.kept else None,
        }


class FrameProcessor:
    def __init__(
        self,
        settings: Settings,
        services: AIServices,
        media: MediaStore,
        bus: EventBus,
        proactive: ProactiveEngine,
    ) -> None:
        self.s = settings
        self.services = services
        self.media = media
        self.bus = bus
        self.proactive = proactive
        self.q: queue.Queue[FrameTask | None] = queue.Queue(maxsize=max(1, settings.analysis_queue_size))
        self.selectors: dict[str, FrameSelector] = {}
        self.stats: dict[str, SessionStats] = {}
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self.stage = "idle"
        self._last_refresh: dict[str, float] = {}
        self._hold_until = 0.0

    # ---------- CPU sharing ----------
    def hold(self, seconds: float) -> None:
        """Skip background frame analysis for a while: a walking question needs the CPU for the VLM right now.
        Frames sampled meanwhile are dropped (the live stream goes on); explicit on-demand frames still run."""
        self._hold_until = max(self._hold_until, time.monotonic() + seconds)

    def release(self) -> None:
        self._hold_until = 0.0

    # ---------- lifecycle ----------
    def start(self) -> None:
        if self._thread is None or not self._thread.is_alive():
            self._thread = threading.Thread(target=self._run, name="frame-analysis", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        if self._thread and self._thread.is_alive():
            # unblock the worker even if the queue is full
            while True:
                try:
                    self.q.put_nowait(None)
                    break
                except queue.Full:
                    try:
                        self.q.get_nowait()
                    except queue.Empty:
                        pass
            self._thread.join(timeout=10)

    def submit(self, task: FrameTask) -> bool:
        """Enqueue a frame; drops the oldest queued frame when full (live data beats stale data)."""
        st = self._stats(task.session_id)
        st.sampled += 1
        try:
            self.q.put_nowait(task)
            return True
        except queue.Full:
            try:
                old = self.q.get_nowait()
                if old is not None:
                    self._stats(old.session_id).dropped += 1
                    if old.done:
                        old.result["status"] = "dropped"
                        old.done.set()
            except queue.Empty:
                pass
            try:
                self.q.put_nowait(task)
                return True
            except queue.Full:
                st.dropped += 1
                return False

    def queue_depth(self) -> int:
        return self.q.qsize()

    def _stats(self, sid: str) -> SessionStats:
        with self._lock:
            return self.stats.setdefault(sid, SessionStats())

    def selector(self, sid: str) -> FrameSelector:
        with self._lock:
            if sid not in self.selectors:
                s = self.s
                self.selectors[sid] = FrameSelector(
                    SelectionConfig(
                        blur_threshold=s.blur_threshold,
                        dark_threshold=s.dark_threshold,
                        bright_threshold=s.bright_threshold,
                        min_contrast=s.min_contrast,
                        novelty_threshold=s.novelty_threshold,
                        history=s.novelty_history,
                    )
                )
            return self.selectors[sid]

    def forget_session(self, sid: str) -> None:
        with self._lock:
            self.selectors.pop(sid, None)
            self.stats.pop(sid, None)
        self.proactive.reset(sid)

    def forget_frames(self, sid: str, frame_ids: set[str]) -> None:
        with self._lock:
            sel = self.selectors.get(sid)
        if sel:
            sel.forget(frame_ids)

    # ---------- worker ----------
    def _run(self) -> None:
        while True:
            task = self.q.get()
            if task is None:
                return
            if task.done is None and time.monotonic() < self._hold_until:
                self._stats(task.session_id).dropped += 1
                continue
            try:
                task.result.update(self.process(task))
            except Exception as exc:
                self._stats(task.session_id).failed += 1
                logger.exception("frame analysis failed")
                task.result.update({"status": "failed", "error": str(exc)[:200]})
                self._job(task.session_id, None, "failed", str(exc), None)
            finally:
                self.stage = "idle"
                if task.done:
                    task.done.set()

    def _job(
        self, sid: str | None, target: str | None, status: str, err: str | None, ms: float | None
    ) -> None:
        try:
            with db_session() as db:
                db.add(
                    ProcessingJob(
                        kind="frame_analysis",
                        session_id=sid,
                        target_id=target,
                        status=status,
                        error=(err or None) and err[:500],
                        duration_ms=ms,
                    )
                )
        except Exception:
            logger.exception("could not record job")

    TEXT_RECHECK_S = 4.0
    last_text_reason = "new_text"

    def _best_ocr(self, original: np.ndarray, enh: Any) -> tuple[list[Any], str, dict[str, Any]]:
        """OCR the original and, if enhancement ran, the enhanced frame; keep the more confident reading.
        Measured on our eval set, enhancement rarely helps EasyOCR and can hurt (docs/qa/results/vision_eval.md),
        so it must never replace a better reading of the original."""
        res_o, model = self.services.run_ocr(original)
        info: dict[str, Any] = {"model": model, "variant": "original"}
        if not enh.changed:
            return res_o, model, info
        res_e, _ = self.services.run_ocr(enh.image)

        def score(rs: list[Any]) -> float:
            return sum((r.confidence or 0.5) * len(r.normalized) for r in rs)

        info.update({"score_original": round(score(res_o), 2), "score_enhanced": round(score(res_e), 2)})
        if score(res_e) > 1.05 * score(res_o):  # prefer the original unless clearly better
            info["variant"] = "enhanced"
            return res_e, model, info
        return res_o, model, info

    def _text_changed(
        self, task: FrameTask, decision: Any, dup_id: str | None
    ) -> tuple[Any, list[Any], str] | None:
        """Informativeness check for near-duplicates: same layout, but is the *text* different?

        Global perceptual hashes cannot tell "ROOM 204" from "SALLE B12" on the same door, so when text may
        be present we OCR the frame (throttled per scene) and compare with the stored text.
        Returns (enhancement, ocr_results, model) when the frame carries new text, else None.
        """
        if dup_id is None or self.services.ocr.status in ("disabled", "failed"):
            return None
        with db_session() as db:
            dup = db.get(Frame, dup_id)
            dup_text = dup.text_content if dup is not None else ""
            dup_conf = (
                min((s.confidence or 0.0 for s in dup.ocr_spans), default=0.0) if dup is not None else 0.0
            )
        if decision.metrics.text_score <= 0 and not dup_text:
            return None
        now = time.monotonic()
        key = f"ocr:{dup_id}"
        if task.source == "stream" and now - self._last_refresh.get(key, 0.0) < self.TEXT_RECHECK_S:
            return None
        self._last_refresh[key] = now
        m = decision.metrics
        enh = enhance(task.image, m.flags, m.brightness)
        try:
            results, model, _ = self._best_ocr(task.image, enh)
        except ModelUnavailable:
            return None
        new_text = " ".join(r.normalized for r in results)
        if len(new_text) < 2:
            return None
        if dup_text and text_similarity(new_text, dup_text) >= 0.6:
            # same text: keep it only if it is a clearly more confident reading of an uncertain one
            # (WebRTC ramps up quality after connecting, so the first kept view is often the worst one)
            new_conf = min((r.confidence or 0.0 for r in results), default=0.0)
            if dup_conf < CLEARER_TEXT_BELOW and new_conf >= max(CLEARER_TEXT_BELOW, dup_conf + 0.1):
                self.last_text_reason = "clearer_text"
                return enh, results, model
            return None
        self.last_text_reason = "new_text"
        return enh, results, model

    def process(self, task: FrameTask) -> dict[str, Any]:
        sid = task.session_id
        st = self._stats(sid)
        with db_session() as db:
            sess = db.get(StreamSession, sid)
            if sess is None or sess.status == "ended" and task.source == "stream":
                return {"status": "ignored"}
            language, proactive_on = sess.language, sess.proactive_enabled

        self.stage = "selecting"
        sel = self.selector(sid)
        decision = sel.evaluate(task.image)
        m = decision.metrics
        if decision.action == "reject" and not task.force_keep:
            st.rejected[decision.reason] += 1
            self.bus.publish(
                "frame_rejected",
                session_id=sid,
                reason=decision.reason,
                audience="admin",
                metrics={"sharpness": round(m.sharpness, 1), "brightness": round(m.brightness, 1)},
            )
            return {"status": "rejected", "reason": decision.reason}
        pre: tuple[Any, list[Any], str | None] | None = None  # (enhancement, ocr results, ocr model)
        reason = decision.reason
        if decision.action == "refresh" and not task.force_keep:
            dup_id = decision.duplicate_of
            pre = self._text_changed(task, decision, dup_id)
            if pre is None:
                st.refreshed += 1
                now = time.monotonic()
                if dup_id and now - self._last_refresh.get(dup_id, 0.0) > 1.5:
                    self._last_refresh[dup_id] = now
                    with db_session() as db:
                        f = db.get(Frame, dup_id)
                        if f is not None:
                            f.last_seen_at = task.captured_at
                return {"status": "refreshed", "frame_id": dup_id}
            reason = self.last_text_reason

        t0 = time.perf_counter()
        frame = Frame(
            session_id=sid,
            captured_at=task.captured_at,
            last_seen_at=task.captured_at,
            source=task.source,
            width=int(task.image.shape[1]),
            height=int(task.image.shape[0]),
            sharpness=m.sharpness,
            brightness=m.brightness,
            contrast=m.contrast,
            novelty=decision.novelty,
            text_score=m.text_score,
            phash=m.phash,
            quality_flags=list(m.flags),
            selection_reason="on_demand" if task.force_keep and decision.action != "keep" else reason,
        )
        prov: dict[str, Any] = {
            "selector": {"novelty": round(decision.novelty, 3), "metrics_on": "640px grey"}
        }

        self.stage = "enhancing"
        enh = pre[0] if pre is not None else enhance(task.image, m.flags, m.brightness)
        analysis_img = enh.image if enh.changed else task.image
        variant = "enhanced" if enh.changed else "original"
        frame.enhancement_ops = enh.ops

        self.stage = "ocr"
        ocr_results: list[Any] = []
        ocr_variant = "original"
        if pre is not None:
            ocr_results = pre[1]
            prov["ocr"] = {"model": pre[2], "variant": "best-of"}
        else:
            try:
                ocr_results, _, info = self._best_ocr(task.image, enh)
                prov["ocr"] = info
                ocr_variant = info["variant"]
            except ModelUnavailable as exc:
                prov["ocr"] = {"error": str(exc)[:200]}

        self.stage = "detection"
        det_results: list[Any] = []
        try:
            det_results, det_model = self.services.run_detection(analysis_img)
            prov["detection"] = {"model": det_model, "variant": variant}
        except ModelUnavailable as exc:
            prov["detection"] = {"error": str(exc)[:200]}

        det_results, relabelled = corroborate_detections(det_results, ocr_results)
        if relabelled:
            prov["detection_postprocess"] = relabelled

        # privacy redaction of stored media (analysis above used the in-memory frame only)
        boxes: list[tuple[int, int, int, int]] = []
        if self.s.blur_faces_in_stored_frames:
            boxes = face_boxes(task.image)
            ih, iw = task.image.shape[:2]
            people = [d.bbox for d in det_results if d.label == "person"]
            boxes += head_boxes_for_people(people, boxes, iw, ih)  # faces the face detector missed
        frame.faces_blurred = len(boxes)
        stored_orig = blur_regions(task.image, boxes)
        stored_enh = blur_regions(enh.image, boxes) if enh.changed else None

        frame.text_content = " ".join(r.normalized for r in ocr_results)
        frame.labels = " ".join(sorted({d.label for d in det_results}))
        self.stage = "storing"
        with db_session() as db:
            db.add(frame)
            db.flush()
            if self.s.keep_original_frames or stored_enh is None:
                frame.path_original = self.media.save_jpeg(sid, frame.id, "orig", stored_orig)
            if stored_enh is not None:
                frame.path_enhanced = self.media.save_jpeg(sid, frame.id, "enh", stored_enh)
            for r in ocr_results:
                db.add(
                    OcrSpan(
                        frame_id=frame.id,
                        text=r.text,
                        normalized=r.normalized,
                        confidence=r.confidence,
                        bbox=r.bbox,
                        language=r.language,
                        image_variant=ocr_variant,
                        model=prov.get("ocr", {}).get("model", ""),
                    )
                )
            for d in det_results:
                db.add(Detection(frame_id=frame.id, label=d.label, score=d.score, bbox=d.bbox, model=d.model))
            self.stage = "embedding"
            prov["embeddings"] = self.services.index_frame(db, frame, analysis_img, frame_document(frame))
            frame.analysis_ms = (time.perf_counter() - t0) * 1000.0
            frame.analysis_status = "done"
            frame.provenance = prov
            fid = frame.id

            notice = None
            if proactive_on:
                notice = self.proactive.evaluate(
                    sid,
                    language,
                    time.monotonic(),
                    [(d.label, d.score, d.bbox) for d in det_results],
                    [(r.text, r.confidence) for r in ocr_results],
                    list(m.flags),
                )
                if notice:
                    db.add(
                        ProactiveNotice(
                            session_id=sid,
                            frame_id=fid,
                            kind=notice.kind,
                            key=notice.key,
                            text=notice.text,
                            language=language,
                            confidence=notice.confidence,
                        )
                    )

        sel.remember(fid, m)
        st.kept += 1
        st.last_analysis_ms = frame.analysis_ms
        st.analysis_ms_total += frame.analysis_ms or 0.0
        self.bus.publish(
            "frame_stored",
            session_id=sid,
            audience="all",
            frame_id=fid,
            captured_at=task.captured_at.isoformat(),
            reason=frame.selection_reason,
            labels=frame.labels.split(),
            text=" ".join(r.text for r in ocr_results)[:200],
            analysis_ms=round(frame.analysis_ms or 0.0, 1),
            flags=list(m.flags),
            enhanced=enh.changed,
        )
        if notice:
            self.bus.publish(
                "proactive_notice",
                session_id=sid,
                audience="all",
                kind=notice.kind,
                text=notice.text,
                confidence=round(notice.confidence, 3),
                frame_id=fid,
                language=language,
            )
        return {"status": "kept", "frame_id": fid, "reason": frame.selection_reason}


def latest_frame_time(db: Any, sid: str) -> datetime | None:
    return db.scalar(
        select(Frame.last_seen_at).where(Frame.session_id == sid).order_by(Frame.last_seen_at.desc()).limit(1)
    )


def utcnow() -> datetime:
    return datetime.now(UTC)


def text_similarity(a: str, b: str) -> float:
    """Jaccard similarity of character trigrams (robust to small OCR noise)."""
    ga, gb = char_ngrams(a), char_ngrams(b)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / len(ga | gb)


def corroborate_detections(dets: list[Any], ocr: list[Any]) -> tuple[list[Any], list[str]]:
    """COCO detectors label most rectangular signs "stop sign". Keep that label only when OCR reads
    STOP/ARRET; otherwise report the generic, still-true label "sign"."""
    text = " ".join(r.normalized for r in ocr)
    notes: list[str] = []
    for d in dets:
        if d.label == "stop sign" and not any(w in text.split() for w in ("stop", "arret")):
            d.label = "sign"
            notes.append("stop sign->sign (no STOP text)")
    return dets, notes
