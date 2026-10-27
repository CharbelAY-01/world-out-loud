"""ORM -> DTO conversion helpers (adds signed media URLs)."""

from __future__ import annotations

from app.api.schemas import AnswerOut, EvidenceOut, FrameDetail, FrameOut
from app.auth.security import sign_media
from app.models.orm import Answer, Frame, Query
from app.state import AppState


def media_token(st: AppState, scope: str) -> str:
    return sign_media(st.settings.secret_key, scope, st.settings.media_token_ttl_seconds)


def frame_urls(frame_id: str, token: str, has_orig: bool, has_enh: bool) -> tuple[str | None, str | None]:
    base = f"/api/v1/frames/{frame_id}/image"
    return (
        f"{base}?variant=original&st={token}" if has_orig else None,
        f"{base}?variant=enhanced&st={token}" if has_enh else None,
    )


def frame_out(f: Frame, token: str) -> FrameOut:
    o = FrameOut.model_validate(f)
    o.label_list = sorted({d.label for d in f.detections})
    o.image_url, o.enhanced_url = frame_urls(f.id, token, bool(f.path_original), bool(f.path_enhanced))
    return o


def frame_detail(f: Frame, token: str) -> FrameDetail:
    base = frame_out(f, token).model_dump()
    return FrameDetail(
        **base,
        ocr_spans=[s for s in f.ocr_spans],  # type: ignore[misc]
        detections=[d for d in f.detections],  # type: ignore[misc]
        provenance=f.provenance or {},
    )


def answer_out(q: Query, a: Answer, token: str, feedback: int | None = None) -> AnswerOut:
    ev = []
    for e in a.evidence:
        url = f"/api/v1/frames/{e.frame_id}/image?variant=original&st={token}" if e.frame_id else None
        ev.append(
            EvidenceOut(
                frame_id=e.frame_id,
                rank=e.rank,
                score=e.score,
                breakdown=e.breakdown or {},
                frame_time=e.frame_time,
                used_text=e.used_text,
                image_url=url,
            )
        )
    return AnswerOut(
        id=a.id,
        query_id=q.id,
        session_id=q.session_id,
        question=q.text,
        transcript_original=q.transcript_original,
        input_mode=q.input_mode,
        language=a.language,
        text=a.text,
        spoken_text=a.spoken_text,
        mode=a.mode,
        model=a.model,
        intent=a.intent,
        abstained=a.abstained,
        confidence=a.confidence,
        reasons=a.reasons or [],
        timings=a.timings or {},
        created_at=a.created_at,
        evidence=ev,
        feedback=feedback,
    )
