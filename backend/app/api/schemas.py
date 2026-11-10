"""Typed request/response DTOs for the /api/v1 contract (mirrored in packages/shared-types)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Language = Literal["en", "fr"]


class LoginIn(BaseModel):
    password: str = Field(min_length=1, max_length=200)


class TokenOut(BaseModel):
    token: str
    role: str
    expires_at: datetime | None = None
    device_id: str | None = None


class MeOut(BaseModel):
    role: str
    device_id: str | None = None


class PairingCodeOut(BaseModel):
    code: str
    expires_at: datetime


class PairIn(BaseModel):
    code: str = Field(pattern=r"^\d{6}$")
    name: str = Field(default="Phone", min_length=1, max_length=80)


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    name: str
    created_at: datetime
    last_seen_at: datetime | None
    revoked: bool
    user_agent: str | None = None
    live_session_id: str | None = None


class SessionCreate(BaseModel):
    language: Language = "en"
    proactive_enabled: bool = False
    consent: bool
    label: str | None = Field(default=None, max_length=120)


class SessionPatch(BaseModel):
    language: Language | None = None
    proactive_enabled: bool | None = None
    label: str | None = Field(default=None, max_length=120)


class SessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    device_id: str | None
    language: str
    status: str
    started_at: datetime
    ended_at: datetime | None
    consent_at: datetime | None
    proactive_enabled: bool
    stream_mime: str | None
    stream_epoch: int
    is_demo: bool
    label: str | None
    frame_count: int = 0
    question_count: int = 0


class OcrSpanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    text: str
    normalized: str
    confidence: float | None
    bbox: list[float]
    language: str | None
    image_variant: str
    model: str


class DetectionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    label: str
    score: float
    bbox: list[float]
    model: str


class FrameOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    session_id: str
    captured_at: datetime
    last_seen_at: datetime
    source: str
    width: int
    height: int
    sharpness: float
    brightness: float
    contrast: float
    novelty: float
    text_score: float
    quality_flags: list[str]
    enhancement_ops: list[str]
    selection_reason: str
    text_content: str
    labels: str
    label_list: list[str] = []  # unambiguous list (multi-word labels such as "exit sign")
    faces_blurred: int
    analysis_status: str
    analysis_ms: float | None
    image_url: str | None = None
    enhanced_url: str | None = None


class FrameDetail(FrameOut):
    ocr_spans: list[OcrSpanOut]
    detections: list[DetectionOut]
    provenance: dict[str, Any]


class Page(BaseModel):
    items: list[Any]
    next_cursor: str | None = None
    total: int | None = None


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=300)
    language: Language = "en"
    session_id: str | None = None
    limit: int = Field(default=12, ge=1, le=50)


class SearchHit(BaseModel):
    frame: FrameOut
    score: float
    breakdown: dict[str, float]
    age_s: float


class SearchOut(BaseModel):
    intent: str
    temporal: str
    objects: list[str]
    keywords: list[str]
    hits: list[SearchHit]
    timings: dict[str, float]


class QuestionIn(BaseModel):
    session_id: str
    text: str = Field(min_length=1, max_length=500)
    language: Language = "en"
    input_mode: Literal["voice", "text", "guide"] = "text"  # guide = automatic re-check while walking
    transcript_original: str | None = Field(default=None, max_length=500)
    asr_ms: float | None = None
    asr_model: str | None = None


class EvidenceOut(BaseModel):
    frame_id: str | None
    rank: int
    score: float
    breakdown: dict[str, float]
    frame_time: datetime | None
    used_text: str | None
    image_url: str | None = None


class AnswerOut(BaseModel):
    id: str
    query_id: str
    session_id: str
    question: str
    transcript_original: str | None
    input_mode: str
    language: str
    text: str
    spoken_text: str
    mode: str
    model: str
    intent: str
    abstained: bool
    confidence: float
    reasons: list[str]
    timings: dict[str, float]
    created_at: datetime
    evidence: list[EvidenceOut]
    feedback: int | None = None


class TranscriptOut(BaseModel):
    text: str
    language: str
    language_probability: float | None
    duration_s: float
    asr_ms: float
    model: str
    # True when the clip held no usable speech (silence, noise, a known Whisper hallucination): the
    # hands-free phone app ignores it silently instead of asking a question
    noise_only: bool = False


class FeedbackIn(BaseModel):
    rating: int = Field(ge=-1, le=1)
    comment: str | None = Field(default=None, max_length=500)


class RetentionIn(BaseModel):
    retention_hours: float = Field(gt=0, le=24 * 30)


class RetentionOut(BaseModel):
    retention_hours: float
    sweep_interval_s: int
    blur_faces_in_stored_frames: bool
    keep_original_frames: bool
    oldest_frame_at: datetime | None
    next_purge_estimate: datetime | None


class DeletionOut(BaseModel):
    frames: int
    vectors: int
    files: int
    queries: int
    sessions: int


class NoticeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    session_id: str
    frame_id: str | None
    created_at: datetime
    kind: str
    text: str
    language: str
    confidence: float
