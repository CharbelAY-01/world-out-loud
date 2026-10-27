"""Speech-to-text with faster-whisper (CTranslate2, MIT; Systran/faster-whisper-* weights, MIT), CPU int8."""

from __future__ import annotations

import io
import time
from dataclasses import dataclass
from typing import Any

SUPPORTED_LANGUAGES = ("en", "fr")


@dataclass(slots=True)
class Transcript:
    text: str
    language: str
    language_probability: float | None
    duration_s: float
    elapsed_ms: float
    model: str


class WhisperAsr:
    def __init__(self, size: str, compute_type: str, cpu_threads: int) -> None:
        from faster_whisper import WhisperModel

        self.model: Any = WhisperModel(size, device="cpu", compute_type=compute_type, cpu_threads=cpu_threads)
        self.model_id = f"faster-whisper-{size}({compute_type})"

    def transcribe(self, audio: bytes, language: str | None) -> Transcript:
        t0 = time.perf_counter()
        lang = language if language in SUPPORTED_LANGUAGES else None
        segments, info = self.model.transcribe(
            io.BytesIO(audio),
            language=lang,
            beam_size=1,
            vad_filter=True,
            condition_on_previous_text=False,
            without_timestamps=True,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        return Transcript(
            text=text,
            language=info.language if lang is None else lang,
            language_probability=float(info.language_probability) if lang is None else None,
            duration_s=float(info.duration),
            elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            model=self.model_id,
        )
