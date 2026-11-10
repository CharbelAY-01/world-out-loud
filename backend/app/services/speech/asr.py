"""Speech-to-text with faster-whisper (CTranslate2, MIT; Systran/faster-whisper-* weights, MIT), CPU int8."""

from __future__ import annotations

import io
import re
import time
from dataclasses import dataclass
from typing import Any

SUPPORTED_LANGUAGES = ("en", "fr")

# Phrases Whisper is known to "hear" in silence, music or background noise (subtitle credits, sign-offs).
# A hands-free microphone sends many non-speech clips, so these must never become questions.
_HALLUCINATIONS = {
    "thank you",
    "thank you for watching",
    "thanks for watching",
    "thank you very much",
    "you",
    "bye",
    "please subscribe",
    "subscribe",
    "subtitles by the amara.org community",
    "merci",
    "merci beaucoup",
    "merci d'avoir regarde",
    "sous-titres realises par la communaute d'amara.org",
    "sous-titrage st' 501",
    "sous-titres par la communaute d'amara.org",
    "musique",
    "music",
    "applause",
}


def _norm(text: str) -> str:
    import unicodedata

    t = unicodedata.normalize("NFKD", text.lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9' .-]+", " ", t).strip(" .-")


def is_noise_transcript(text: str) -> bool:
    """True when a transcript carries no question: empty, punctuation/sound tags, or a known hallucination."""
    t = re.sub(r"[\[(].*?[\])]", " ", text)  # [Music], (applause)
    n = re.sub(r"\s+", " ", _norm(t)).strip()
    if len(re.sub(r"[^a-z0-9]", "", n)) < 2:
        return True
    return n.rstrip(".!? ") in _HALLUCINATIONS


def keep_segment(no_speech_prob: float, avg_logprob: float) -> bool:
    """Whisper's own rule: a segment that is probably not speech AND decoded with low confidence is dropped."""
    return not (no_speech_prob > 0.6 and avg_logprob < -1.0)


@dataclass(slots=True)
class Transcript:
    text: str
    language: str
    language_probability: float | None
    duration_s: float
    elapsed_ms: float
    model: str
    noise_only: bool = False


class WhisperAsr:
    def __init__(self, size: str, compute_type: str, cpu_threads: int) -> None:
        from faster_whisper import WhisperModel

        self.model: Any = WhisperModel(size, device="cpu", compute_type=compute_type, cpu_threads=cpu_threads)
        self.model_id = f"faster-whisper-{size}({compute_type})"

    def transcribe(self, audio: bytes, language: str | None) -> Transcript:
        """``language`` "en"/"fr", or "auto:<fallback>": Whisper detects the spoken language (the user may switch
        between English and French mid-conversation); anything other than EN/FR falls back to ``fallback``."""
        fallback = None
        detected: tuple[str, float] | None = None
        if language and language.startswith("auto"):
            fallback = language.split(":", 1)[1] if ":" in language else None
            language = None
            _, info0 = self.model.transcribe(io.BytesIO(audio), language=None, beam_size=1, vad_filter=True)
            detected = (info0.language, float(info0.language_probability))
            ok = detected[0] in SUPPORTED_LANGUAGES and detected[1] >= 0.5
            language = detected[0] if ok else (fallback if fallback in SUPPORTED_LANGUAGES else None)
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
        kept = [seg for seg in segments if keep_segment(float(seg.no_speech_prob), float(seg.avg_logprob))]
        text = " ".join(seg.text.strip() for seg in kept).strip()
        noise = is_noise_transcript(text)
        return Transcript(
            text="" if noise else text,
            noise_only=noise,
            language=info.language if lang is None else lang,
            language_probability=detected[1]
            if detected is not None
            else (float(info.language_probability) if lang is None else None),
            duration_s=float(info.duration),
            elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            model=self.model_id,
        )
