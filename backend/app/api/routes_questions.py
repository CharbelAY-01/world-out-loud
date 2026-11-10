"""ASK -> ANSWER endpoints: transcription, questions, answer history, feedback."""

from __future__ import annotations

import asyncio
import threading
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.api.convert import answer_out, media_token
from app.api.deps import principal, rate_limit, session_for, state
from app.api.schemas import AnswerOut, FeedbackIn, QuestionIn, TranscriptOut
from app.auth.security import Principal
from app.database.base import db_session, get_db
from app.models.orm import Answer, AnswerEvidence, Feedback, ProcessingJob, StreamSession
from app.models.orm import Query as QueryRow
from app.services.registry import ModelUnavailable
from app.services.retrieval.query_parser import parse_query
from app.services.speech.asr import is_noise_transcript
from app.services.tts.phrases import t
from app.state import AppState
from app.workers.frame_processor import FrameTask

router = APIRouter(prefix="/api/v1", tags=["questions"])

AUDIO_TYPES = (
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "audio/x-wav",
    "audio/aac",
    "video/webm",
    "audio/x-m4a",
)


@router.post(
    "/questions/transcribe", response_model=TranscriptOut, dependencies=[Depends(rate_limit("asr", 60, 60))]
)
async def transcribe(
    audio: UploadFile = File(...),
    language: str = Form("en"),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> TranscriptOut:
    ctype = (audio.content_type or "").split(";")[0]
    if ctype not in AUDIO_TYPES:
        raise HTTPException(415, f"unsupported audio type {ctype!r}")
    data = await audio.read(st.settings.max_audio_bytes + 1)
    if len(data) > st.settings.max_audio_bytes:
        raise HTTPException(413, "audio too large")
    if len(data) < 200:
        raise HTTPException(422, "audio is empty; check that the microphone is not muted")
    try:
        asr = await asyncio.to_thread(st.services.asr.get)
    except ModelUnavailable as exc:
        raise HTTPException(
            503, f"speech recognition unavailable: {exc}. Type your question instead."
        ) from exc
    try:
        tr = await asyncio.wait_for(
            asyncio.to_thread(asr.transcribe, data, language), timeout=st.settings.asr_timeout_s
        )
    except TimeoutError as exc:
        raise HTTPException(
            504, "speech recognition timed out; please try again or type your question"
        ) from exc
    except Exception as exc:
        raise HTTPException(422, f"could not decode audio: {type(exc).__name__}") from exc
    st.services.asr.record(tr.elapsed_ms)
    noise = bool(getattr(tr, "noise_only", False)) or is_noise_transcript(tr.text)
    return TranscriptOut(
        text="" if noise else tr.text,
        noise_only=noise,
        language=tr.language,
        language_probability=tr.language_probability,
        duration_s=tr.duration_s,
        asr_ms=round(tr.elapsed_ms, 1),
        model=tr.model,
    )


def _ensure_current_view(st: AppState, session_id: str, text: str, language: str) -> bool:
    """If the question is about *now* and no stored frame is fresh, analyse the latest live frame."""
    pq = parse_query(text, language)
    if pq.temporal != "now" or pq.intent == "navigate":  # walking questions read the live frame directly
        return False
    latest = st.rtc.latest_frame(session_id) or st.streams.latest_frame(session_id)
    if latest is None:
        return False
    img, ts = latest
    if (datetime.now(UTC) - ts).total_seconds() > 3.0:
        return False
    with db_session() as db:
        from app.workers.frame_processor import latest_frame_time

        last = latest_frame_time(db, session_id)
    if last is not None and (datetime.now(UTC) - last).total_seconds() <= st.settings.current_view_max_age_s:
        return False
    done = threading.Event()
    st.processor.submit(FrameTask(session_id, img, ts, source="on_demand", force_keep=True, done=done))
    return done.wait(timeout=60)


def _answer_sync(st: AppState, body: QuestionIn) -> str:
    with db_session() as db:
        q = QueryRow(
            session_id=body.session_id,
            text=body.text.strip(),
            language=body.language,
            input_mode=body.input_mode,
            transcript_original=body.transcript_original,
            asr_ms=body.asr_ms,
            asr_model=body.asr_model,
        )
        db.add(q)
        db.flush()
        qid = q.id
    st.bus.publish(
        "question", session_id=body.session_id, query_id=qid, text=body.text, language=body.language
    )
    st.bus.publish("answer_stage", session_id=body.session_id, query_id=qid, stage="retrieving")
    on_demand = _ensure_current_view(st, body.session_id, body.text, body.language)
    st.bus.publish("answer_stage", session_id=body.session_id, query_id=qid, stage="answering")
    latest = st.rtc.latest_frame(body.session_id) or st.streams.latest_frame(body.session_id)
    with db_session() as db:
        live = st.streams.get(body.session_id) is not None or latest is not None
        ans, pq, rr, timings = st.answers.answer(
            db,
            body.session_id,
            body.text,
            body.language,
            datetime.now(UTC),
            live=latest,
            looming_ahead=st.rtc.looming_ahead(body.session_id),
        )
        q_row = db.get(QueryRow, qid)
        assert q_row is not None
        if body.asr_ms:
            timings["asr_ms"] = body.asr_ms
        if on_demand:
            ans.reasons.append("on_demand_capture")
        if live and "empty_memory" in ans.reasons:  # the camera is already on: don't tell them to start it
            ans.text = t(body.language, "no_memory_live")
            ans.reasons.append("stream_live")
        a = Answer(
            query_id=qid,
            text=ans.text,
            spoken_text=ans.spoken_text,
            language=body.language,
            mode=ans.mode,
            model=ans.model,
            intent=ans.intent,
            abstained=ans.abstained,
            confidence=ans.confidence,
            reasons=ans.reasons + [f"temporal:{pq.temporal}", f"considered:{rr.considered}"],
            timings={k: round(v, 2) for k, v in timings.items()},
        )
        db.add(a)
        db.flush()
        for i, c in enumerate(ans.evidence):
            db.add(
                AnswerEvidence(
                    answer_id=a.id,
                    frame_id=c.frame.id,
                    rank=i + 1,
                    score=c.score,
                    breakdown=c.breakdown,
                    frame_time=c.frame.last_seen_at,
                    used_text=ans.used_text.get(c.frame.id),
                )
            )
        q_row.status = "answered"
        db.add(
            ProcessingJob(
                kind="answer",
                session_id=body.session_id,
                target_id=qid,
                status="ok",
                duration_ms=timings.get("total_ms"),
            )
        )
        return qid


def _load_answer(db: Session, qid: str) -> tuple[QueryRow, Answer]:
    q = db.scalar(
        select(QueryRow)
        .where(QueryRow.id == qid)
        .options(selectinload(QueryRow.answer).selectinload(Answer.evidence))
    )
    if q is None or q.answer is None:
        raise HTTPException(404, "answer not found")
    return q, q.answer


def _feedback_of(db: Session, answer_id: str) -> int | None:
    return db.scalar(
        select(Feedback.rating)
        .where(Feedback.answer_id == answer_id)
        .order_by(Feedback.created_at.desc())
        .limit(1)
    )


@router.post("/questions", response_model=AnswerOut, dependencies=[Depends(rate_limit("ask", 40, 60))])
async def ask(
    body: QuestionIn,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> AnswerOut:
    sess = session_for(db, p, body.session_id)
    if sess.status == "ended" and not sess.is_demo:
        raise HTTPException(409, "this session has ended; start a new session to ask questions")
    db.close()
    try:
        qid = await asyncio.wait_for(
            asyncio.to_thread(_answer_sync, st, body), timeout=st.settings.answer_timeout_s
        )
    except TimeoutError as exc:
        with db_session() as d2:
            d2.add(ProcessingJob(kind="answer", session_id=body.session_id, status="timeout"))
        raise HTTPException(504, "answering took too long; please try again") from exc
    with db_session() as d3:
        q, a = _load_answer(d3, qid)
        out = answer_out(q, a, media_token(st, f"session:{body.session_id}"))
    st.bus.publish(
        "answer",
        session_id=body.session_id,
        audience="all",
        query_id=qid,
        answer_id=out.id,
        text=out.text,
        mode=out.mode,
        abstained=out.abstained,
        total_ms=out.timings.get("total_ms"),
    )
    return out


@router.get("/questions", response_model=list[AnswerOut])
def history(
    session_id: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> list[AnswerOut]:
    stmt = (
        select(QueryRow)
        .join(StreamSession, StreamSession.id == QueryRow.session_id)
        .options(selectinload(QueryRow.answer).selectinload(Answer.evidence))
        .order_by(QueryRow.created_at.desc())
        .limit(limit)
    )
    if session_id:
        session_for(db, p, session_id)
        stmt = stmt.where(QueryRow.session_id == session_id)
    elif p.role == "device":
        stmt = stmt.where(StreamSession.device_id == p.device_id)
    out = []
    for q in db.scalars(stmt):
        if q.answer is not None:
            out.append(
                answer_out(
                    q, q.answer, media_token(st, f"session:{q.session_id}"), _feedback_of(db, q.answer.id)
                )
            )
    return out


@router.post("/answers/{answer_id}/feedback", status_code=201)
def feedback(
    answer_id: str, body: FeedbackIn, db: Session = Depends(get_db), p: Principal = Depends(principal)
) -> dict[str, Any]:
    a = db.get(Answer, answer_id)
    if a is None:
        raise HTTPException(404, "answer not found")
    q = db.get(QueryRow, a.query_id)
    assert q is not None
    session_for(db, p, q.session_id)
    db.add(Feedback(answer_id=answer_id, rating=body.rating, comment=body.comment))
    db.commit()
    return {"ok": True}
