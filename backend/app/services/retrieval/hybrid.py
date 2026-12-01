"""Hybrid multimedia retrieval: temporal filter + OCR/label keyword match + object filter + semantic text
(multilingual) + semantic image (CLIP) + recency + quality, fused with intent-dependent weights.

Every signal is normalised to [0, 1] before fusion so the weights are interpretable; the per-frame
breakdown is persisted with each answer for traceability (dashboard "why this frame?").
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.text import fuzzy_contains, normalize
from app.models.orm import Frame
from app.services.retrieval.query_parser import OBJECT_SYNONYMS, ParsedQuery, named_content

if TYPE_CHECKING:
    from app.services.container import AIServices

WEIGHTS: dict[str, dict[str, float]] = {
    "read_text": {"text": 0.35, "lexical": 0.2, "sem_text": 0.1, "recency": 0.25, "quality": 0.1},
    "find_object": {"object": 0.45, "sem_image": 0.15, "sem_text": 0.1, "recency": 0.2, "quality": 0.1},
    "count": {"object": 0.45, "recency": 0.45, "quality": 0.1},
    "describe": {"recency": 0.6, "quality": 0.2, "content": 0.2},
    "general": {"lexical": 0.3, "sem_text": 0.25, "sem_image": 0.15, "recency": 0.2, "quality": 0.1},
}
WEIGHTS["attribute"] = WEIGHTS["describe"]
WEIGHTS["identity"] = WEIGHTS["describe"]
WEIGHTS["navigate"] = WEIGHTS["describe"]
WEIGHTS["chat"] = WEIGHTS["describe"]
WEIGHTS["emotion"] = WEIGHTS["describe"]

# Situational adjustments to WEIGHTS (all score-fusion weights live in this module).
READ_TEXT_NAMED_CONTENT = {"text": 0.25, "lexical": 0.4, "recency": 0.15, "sem_text": 0.1, "quality": 0.1}
FIND_OBJECT_LEXICAL = 0.25  # "where did I see the toilets?" may be evidenced by sign text only
# "did you see the EXIT door?": the named text decides which door, not which door is newest
FIND_OBJECT_NAMED_CONTENT = {"object": 0.3, "lexical": 0.45, "recency": 0.1, "sem_text": 0.05, "quality": 0.1}
READ_TEXT_ON_OBJECT = 0.3  # "what was written on the door I just passed" -> prefer frames with a door


def fusion_weights(pq: ParsedQuery) -> dict[str, float]:
    weights = dict(WEIGHTS.get(pq.intent, WEIGHTS["general"]))
    if pq.intent == "read_text" and pq.keywords:  # named content must beat recency
        weights.update(READ_TEXT_NAMED_CONTENT)
    if pq.intent == "find_object":
        weights["lexical"] = FIND_OBJECT_LEXICAL
        if named_content(pq):
            weights = dict(FIND_OBJECT_NAMED_CONTENT)
    if pq.intent == "read_text" and any(o != "sign" for o in pq.objects):
        weights["object"] = READ_TEXT_ON_OBJECT
    return weights


JUST_PASSED_EXCLUDE_S = 4.0
JUST_PASSED_WINDOW_S = 60.0  # "the door I just passed" means within the last minute when there is one
NOW_WIDEN_S = 60.0  # "what does this sign say?" just after the sign left the frame  # "the sign I just passed" must not be answered from what is in view now


@dataclass(slots=True)
class Candidate:
    frame: Frame
    score: float
    breakdown: dict[str, float]
    age_s: float


@dataclass(slots=True)
class RetrievalResult:
    candidates: list[Candidate]
    current_view: Frame | None
    latest: Frame | None
    considered: int
    window: tuple[datetime, datetime]
    timings: dict[str, float] = field(default_factory=dict)
    widened: bool = False  # a "now" question was answered from the last NOW_WIDEN_S seconds


def frame_document(frame: Frame) -> str:
    """Text representation of a frame used for text embeddings and keyword match."""
    parts = []
    if frame.text_content:
        parts.append(f"text: {frame.text_content}")
    if frame.labels:
        parts.append(f"objects: {frame.labels}")
    return ". ".join(parts) or "empty view"


def _time_window(pq: ParsedQuery, now: datetime, lookback_s: float) -> tuple[datetime, datetime]:
    if pq.seconds_ago is not None:
        span = max(30.0, pq.seconds_ago * 0.6)
        return now - timedelta(seconds=pq.seconds_ago + span), now - timedelta(
            seconds=max(0.0, pq.seconds_ago - span)
        )
    return now - timedelta(seconds=lookback_s), now


def _recency(age_s: float, pq: ParsedQuery) -> float:
    if pq.temporal == "now" or pq.just_passed or pq.intent == "read_text":
        tau = 120.0 if pq.temporal != "now" else 60.0
    else:
        tau = 600.0
    return math.exp(-max(0.0, age_s) / tau)


def _quality(frame: Frame, blur_threshold: float) -> float:
    q = min(1.0, frame.sharpness / (2.0 * blur_threshold))
    if "dark" in frame.quality_flags:
        q *= 0.7
    if "blurry" in frame.quality_flags:
        q *= 0.6
    return q


def _lexical(pq: ParsedQuery, frame: Frame) -> float:
    if not pq.keywords:
        return 0.0
    # for text questions only the OCR text counts (detector labels such as "exit sign" are not text)
    hay = frame.text_content if pq.intent == "read_text" else f"{frame.text_content} {frame.labels}"
    hits = sum(1 for kw in pq.keywords if fuzzy_contains(kw, hay, threshold=0.75))
    return hits / len(pq.keywords)


def _object(pq: ParsedQuery, frame: Frame) -> float:
    if not pq.objects:
        return 0.0
    best = 0.0
    for d in frame.detections:
        if d.label in pq.objects:
            best = max(best, d.score)
    # a sign can also be evidenced by OCR text when the detector misses it
    if "sign" in pq.objects and frame.text_content and best < 0.5:
        best = max(best, 0.5)
    return best


def retrieve(
    db: Session,
    services: AIServices,
    session_id: str | None,
    pq: ParsedQuery,
    now: datetime,
    *,
    k: int = 3,
    lookback_s: float = 3600.0,
    current_view_max_age_s: float = 10.0,
    blur_threshold: float = 60.0,
    limit_frames: int = 400,
) -> RetrievalResult:
    t0 = time.perf_counter()
    start, end = _time_window(pq, now, lookback_s)
    stmt = select(Frame).where(
        Frame.analysis_status == "done", Frame.last_seen_at >= start, Frame.captured_at <= end
    )
    if session_id is not None:
        stmt = stmt.where(Frame.session_id == session_id)
    frames = list(
        db.scalars(
            stmt.options(selectinload(Frame.ocr_spans), selectinload(Frame.detections))
            .order_by(Frame.last_seen_at.desc())
            .limit(limit_frames)
        )
    )
    latest = frames[0] if frames else None
    current = (
        latest if latest and (now - latest.last_seen_at).total_seconds() <= current_view_max_age_s else None
    )
    timings = {"db_ms": (time.perf_counter() - t0) * 1000.0}

    pool = frames
    widened = False
    if pq.temporal == "now":
        pool = [f for f in frames if (now - f.last_seen_at).total_seconds() <= current_view_max_age_s]
        needs_text = pq.intent == "read_text" and not any(f.text_content for f in pool)
        if (not pool or needs_text) and pq.intent != "describe":
            pool = [f for f in frames if (now - f.last_seen_at).total_seconds() <= NOW_WIDEN_S]
            widened = True
    elif pq.just_passed:
        # what is in front of the user now is not what they passed: the newest view (a live stream keeps
        # refreshing it) and anything seen in the last few seconds
        pool = [
            f
            for f in frames
            if (now - f.last_seen_at).total_seconds() > JUST_PASSED_EXCLUDE_S and f is not latest
        ]
        # "just passed" = the last minute: if something relevant was seen then, older views do not compete;
        # if not, the older memory still answers (and the answer says how long ago)
        wanted = set(pq.objects) - {"sign"}
        last_minute = [
            f
            for f in pool
            if (now - f.last_seen_at).total_seconds() <= JUST_PASSED_WINDOW_S
            and (
                # "the DOOR I just passed": a door must be in that minute (a sign alone is not the door)
                any(d.label in wanted for d in f.detections)
                if wanted
                else (pq.intent == "read_text" and bool(f.text_content))
            )
        ]
        if last_minute:
            pool = last_minute

    weights = fusion_weights(pq)
    sem_text: dict[str, float] = {}
    sem_image: dict[str, float] = {}
    t1 = time.perf_counter()
    if pool and ("sem_text" in weights or "sem_image" in weights):
        ids = {f.id for f in pool}
        if "sem_text" in weights:
            sem_text = services.semantic_text_scores(db, pq.text, ids)
        if "sem_image" in weights:
            sem_image = services.semantic_image_scores(db, _object_prompt(pq), ids)
    timings["semantic_ms"] = (time.perf_counter() - t1) * 1000.0

    cands: list[Candidate] = []
    for f in pool:
        age = (now - f.last_seen_at).total_seconds()
        signals = {
            "recency": _recency(age, pq),
            "quality": _quality(f, blur_threshold),
            "lexical": _lexical(pq, f),
            "object": _object(pq, f),
            "text": max((s.confidence or 0.5 for s in f.ocr_spans), default=0.0),
            "content": min(1.0, 0.25 * len(f.detections) + (0.5 if f.text_content else 0.0)),
            "sem_text": sem_text.get(f.id, 0.0),
            "sem_image": sem_image.get(f.id, 0.0),
        }
        score = sum(w * signals[name] for name, w in weights.items())
        breakdown = {name: round(signals[name], 4) for name in weights}
        cands.append(Candidate(frame=f, score=round(score, 4), breakdown=breakdown, age_s=age))
    cands.sort(key=lambda c: (-c.score, c.age_s))
    timings["total_ms"] = (time.perf_counter() - t0) * 1000.0
    return RetrievalResult(cands[:k], current, latest, len(pool), (start, end), timings, widened)


def _object_prompt(pq: ParsedQuery) -> str:
    if pq.objects:
        return "a photo of " + ", ".join(pq.objects)
    return pq.text


def keyword_search_terms(q: str) -> list[str]:
    """Expand a search phrase with EN/FR object synonyms (dashboard search)."""
    norm = normalize(q)
    out = [norm]
    for label, syns in OBJECT_SYNONYMS.items():
        if norm in syns or norm == label:
            out.append(label)
    return list(dict.fromkeys(out))
