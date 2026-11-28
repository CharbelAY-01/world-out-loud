"""Schema of the multimedia memory database (PostgreSQL 17 + pgvector).

See docs/architecture/DATA_MODEL.md for the ERD. All timestamps are ``timestamptz`` in UTC, JSON columns are
JSONB, frame text is indexed for full-text (generated ``tsvector``) and fuzzy (trigram) search, and the
embedding vectors live in the same database as pgvector ``vector`` values.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

import numpy as np
from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    Boolean,
    Computed,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.base import Base, UTCDateTime, utcnow

FRAME_TSV_EXPR = "to_tsvector('simple'::regconfig, coalesce(text_content, '') || ' ' || coalesce(labels, ''))"


def new_id() -> str:
    return uuid.uuid4().hex


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(80))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    user_agent: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_seen_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    sessions: Mapped[list[StreamSession]] = relationship(back_populates="device")


class PairingCode(Base):
    __tablename__ = "pairing_codes"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    code_hash: Mapped[str] = mapped_column(String(64), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    device_id: Mapped[str | None] = mapped_column(ForeignKey("devices.id", ondelete="SET NULL"))


class AdminToken(Base):
    __tablename__ = "admin_tokens"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class StreamSession(Base):
    __tablename__ = "sessions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    device_id: Mapped[str | None] = mapped_column(ForeignKey("devices.id", ondelete="SET NULL"), index=True)
    language: Mapped[str] = mapped_column(String(8), default="en")
    status: Mapped[str] = mapped_column(String(16), default="created")  # created|live|interrupted|ended
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    consent_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    proactive_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    stream_mime: Mapped[str | None] = mapped_column(String(80))
    stream_epoch: Mapped[int] = mapped_column(Integer, default=0)
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    label: Mapped[str | None] = mapped_column(String(120))
    device: Mapped[Device | None] = relationship(back_populates="sessions")
    frames: Mapped[list[Frame]] = relationship(
        back_populates="session", cascade="all, delete-orphan", passive_deletes=True
    )


class Frame(Base):
    __tablename__ = "frames"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"))
    captured_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    # updated when a near-duplicate view is seen again (the scene was still in view at that time)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    source: Mapped[str] = mapped_column(String(16), default="stream")  # stream|upload|seed|on_demand
    path_original: Mapped[str | None] = mapped_column(String(300))
    path_enhanced: Mapped[str | None] = mapped_column(String(300))
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    sharpness: Mapped[float] = mapped_column(Float)
    brightness: Mapped[float] = mapped_column(Float)
    contrast: Mapped[float] = mapped_column(Float)
    novelty: Mapped[float] = mapped_column(Float)
    text_score: Mapped[float] = mapped_column(Float, default=0.0)
    phash: Mapped[str] = mapped_column(String(32))
    quality_flags: Mapped[list[str]] = mapped_column(JSONB, default=list)
    enhancement_ops: Mapped[list[str]] = mapped_column(JSONB, default=list)
    selection_reason: Mapped[str] = mapped_column(String(40))
    text_content: Mapped[str] = mapped_column(Text, default="")  # normalised OCR text (searchable)
    labels: Mapped[str] = mapped_column(Text, default="")  # space-separated labels (searchable)
    faces_blurred: Mapped[int] = mapped_column(Integer, default=0)
    analysis_status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|done|failed
    analysis_ms: Mapped[float | None] = mapped_column(Float)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    # full-text document over OCR text + labels; 'simple' config because the text is EN and FR
    search_tsv: Mapped[str | None] = mapped_column(
        TSVECTOR,
        Computed(FRAME_TSV_EXPR, persisted=True),
        deferred=True,
    )
    session: Mapped[StreamSession] = relationship(back_populates="frames")
    ocr_spans: Mapped[list[OcrSpan]] = relationship(cascade="all, delete-orphan", passive_deletes=True)
    detections: Mapped[list[Detection]] = relationship(cascade="all, delete-orphan", passive_deletes=True)
    embeddings: Mapped[list[EmbeddingRecord]] = relationship(
        cascade="all, delete-orphan", passive_deletes=True
    )

    __table_args__ = (
        Index("ix_frames_session_time", "session_id", "captured_at"),
        Index("ix_frames_last_seen_at", "last_seen_at"),
        Index("ix_frames_search_tsv", "search_tsv", postgresql_using="gin"),
        Index(
            "ix_frames_text_trgm",
            "text_content",
            postgresql_using="gin",
            postgresql_ops={"text_content": "gin_trgm_ops"},
        ),
    )


class OcrSpan(Base):
    __tablename__ = "ocr_spans"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    frame_id: Mapped[str] = mapped_column(ForeignKey("frames.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    normalized: Mapped[str] = mapped_column(Text, index=True)
    confidence: Mapped[float | None] = mapped_column(Float)
    bbox: Mapped[list[float]] = mapped_column(JSONB)  # [x0,y0,x1,y1] normalised 0..1
    language: Mapped[str | None] = mapped_column(String(8))
    image_variant: Mapped[str] = mapped_column(String(10), default="original")
    model: Mapped[str] = mapped_column(String(80))


class Detection(Base):
    __tablename__ = "detections"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    frame_id: Mapped[str] = mapped_column(ForeignKey("frames.id", ondelete="CASCADE"), index=True)
    label: Mapped[str] = mapped_column(String(60), index=True)
    score: Mapped[float] = mapped_column(Float)
    bbox: Mapped[list[float]] = mapped_column(JSONB)
    model: Mapped[str] = mapped_column(String(80))


class EmbeddingRecord(Base):
    """One L2-normalised embedding of a frame, stored as a pgvector ``vector``.

    The column has no fixed dimension because text and image spaces differ; ``dim`` and ``space`` are
    always part of the search filter, so vectors of different spaces are never compared. Deleting a frame
    deletes its vectors in the same transaction (FK cascade).
    """

    __tablename__ = "embeddings"
    vector_id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    frame_id: Mapped[str] = mapped_column(ForeignKey("frames.id", ondelete="CASCADE"), index=True)
    modality: Mapped[str] = mapped_column(String(10))  # text|image
    space: Mapped[str] = mapped_column(String(120))  # embedding space id (model), never mixed
    dim: Mapped[int] = mapped_column(Integer)
    vector: Mapped[np.ndarray] = mapped_column(Vector())
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    __table_args__ = (
        UniqueConstraint("frame_id", "modality", "space"),
        Index("ix_embeddings_space", "modality", "space", "dim"),
    )


class Query(Base):
    __tablename__ = "queries"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    text: Mapped[str] = mapped_column(Text)
    transcript_original: Mapped[str | None] = mapped_column(Text)
    language: Mapped[str] = mapped_column(String(8))
    input_mode: Mapped[str] = mapped_column(String(8), default="text")  # voice|text
    asr_ms: Mapped[float | None] = mapped_column(Float)
    asr_model: Mapped[str | None] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|answered|failed
    answer: Mapped[Answer | None] = relationship(
        back_populates="query", cascade="all, delete-orphan", passive_deletes=True, uselist=False
    )


class Answer(Base):
    __tablename__ = "answers"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=new_id)
    query_id: Mapped[str] = mapped_column(ForeignKey("queries.id", ondelete="CASCADE"), unique=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    text: Mapped[str] = mapped_column(Text)
    spoken_text: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(String(8))
    mode: Mapped[str] = mapped_column(String(16))  # evidence|vlm|refusal
    model: Mapped[str] = mapped_column(String(120))
    intent: Mapped[str] = mapped_column(String(24))
    abstained: Mapped[bool] = mapped_column(Boolean, default=False)
    confidence: Mapped[float] = mapped_column(Float, default=0.0)
    reasons: Mapped[list[str]] = mapped_column(JSONB, default=list)
    timings: Mapped[dict[str, float]] = mapped_column(JSONB, default=dict)
    query: Mapped[Query] = relationship(back_populates="answer")
    evidence: Mapped[list[AnswerEvidence]] = relationship(
        cascade="all, delete-orphan", passive_deletes=True, order_by="AnswerEvidence.rank"
    )


class AnswerEvidence(Base):
    __tablename__ = "answer_evidence"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    answer_id: Mapped[str] = mapped_column(ForeignKey("answers.id", ondelete="CASCADE"), index=True)
    frame_id: Mapped[str | None] = mapped_column(ForeignKey("frames.id", ondelete="SET NULL"))
    rank: Mapped[int] = mapped_column(Integer)
    score: Mapped[float] = mapped_column(Float)
    breakdown: Mapped[dict[str, float]] = mapped_column(JSONB, default=dict)
    frame_time: Mapped[datetime | None] = mapped_column(UTCDateTime)
    used_text: Mapped[str | None] = mapped_column(Text)


class Feedback(Base):
    __tablename__ = "feedback"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    answer_id: Mapped[str] = mapped_column(ForeignKey("answers.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    rating: Mapped[int] = mapped_column(Integer)  # 1 helpful / 0 neutral / -1 wrong
    comment: Mapped[str | None] = mapped_column(String(500))


class ProactiveNotice(Base):
    __tablename__ = "proactive_notices"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True)
    frame_id: Mapped[str | None] = mapped_column(ForeignKey("frames.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    kind: Mapped[str] = mapped_column(String(20))
    key: Mapped[str] = mapped_column(String(120))
    text: Mapped[str] = mapped_column(Text)
    language: Mapped[str] = mapped_column(String(8))
    confidence: Mapped[float] = mapped_column(Float)


class ProcessingJob(Base):
    __tablename__ = "processing_jobs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String(24))  # frame_analysis|answer|asr|retention|reindex
    session_id: Mapped[str | None] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True)
    target_id: Mapped[str | None] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(12))  # ok|failed|timeout|dropped
    error: Mapped[str | None] = mapped_column(Text)
    duration_ms: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value: Mapped[Any] = mapped_column(JSONB)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class AuditLog(Base):
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ts: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    actor: Mapped[str] = mapped_column(String(60))
    action: Mapped[str] = mapped_column(String(60))
    target: Mapped[str | None] = mapped_column(String(80))
    detail: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
