"""Process-wide application state (constructed once in the FastAPI lifespan)."""

from __future__ import annotations

from dataclasses import dataclass

from app.auth.security import RateLimiter
from app.core.config import Settings
from app.core.events import EventBus
from app.core.media import MediaStore
from app.services.answering import AnswerService
from app.services.container import AIServices
from app.services.embeddings.vector_store import VectorStore
from app.services.streaming.manager import StreamManager
from app.services.webrtc.rooms import RtcManager
from app.workers.frame_processor import FrameProcessor


@dataclass
class AppState:
    settings: Settings
    media: MediaStore
    vectors: VectorStore
    services: AIServices
    bus: EventBus
    processor: FrameProcessor
    streams: StreamManager
    rtc: RtcManager
    answers: AnswerService
    limiter: RateLimiter
    admin_password_hash: str
    started_at: float


_state: AppState | None = None


def set_state(s: AppState | None) -> None:
    global _state
    _state = s


def get_state() -> AppState:
    assert _state is not None, "application not started"
    return _state
