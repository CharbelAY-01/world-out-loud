"""Sessions, stream status/HLS playback, frame timeline/detail/media, search, retention and erasure."""

from __future__ import annotations

import asyncio
import contextlib
import re
import threading
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse, PlainTextResponse, Response
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.api.convert import frame_detail, frame_out, media_token
from app.api.deps import admin, principal, session_for, state
from app.api.schemas import (
    DeletionOut,
    FrameDetail,
    NoticeOut,
    Page,
    RetentionIn,
    RetentionOut,
    SearchHit,
    SearchIn,
    SearchOut,
    SessionCreate,
    SessionOut,
    SessionPatch,
)
from app.auth.security import Principal, verify_media
from app.core.media import decode_image
from app.database.base import get_db
from app.models.orm import AuditLog, Detection, Frame, OcrSpan, ProactiveNotice, StreamSession
from app.models.orm import Query as QueryRow
from app.services.retention.service import (
    delete_frame,
    erase_session,
    get_retention_hours,
    purge_expired,
    set_retention_hours,
)
from app.services.retrieval.hybrid import keyword_search_terms, retrieve
from app.services.retrieval.query_parser import parse_query
from app.state import AppState
from app.workers.frame_processor import FrameTask

router = APIRouter(prefix="/api/v1", tags=["sessions"])


def close_rtc(st: AppState, session_id: str, reason: str) -> None:
    """Hang up and close every WebRTC connection of a session (called from sync endpoints/threads)."""
    loop = st.bus.loop
    if loop is None or loop.is_closed():
        return
    fut = asyncio.run_coroutine_threadsafe(st.rtc.close_room(session_id, reason), loop)
    with contextlib.suppress(Exception):
        fut.result(timeout=10)


def _session_out(db: Session, s: StreamSession) -> SessionOut:
    o = SessionOut.model_validate(s)
    o.frame_count = db.scalar(select(func.count()).select_from(Frame).where(Frame.session_id == s.id)) or 0
    o.question_count = (
        db.scalar(select(func.count()).select_from(QueryRow).where(QueryRow.session_id == s.id)) or 0
    )
    return o


@router.post("/sessions", response_model=SessionOut, status_code=201)
def create_session(
    body: SessionCreate, db: Session = Depends(get_db), p: Principal = Depends(principal)
) -> SessionOut:
    if not body.consent:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "consent is required before a session can start")
    now = datetime.now(UTC)
    s = StreamSession(
        device_id=p.device_id,
        language=body.language,
        proactive_enabled=body.proactive_enabled,
        consent_at=now,
        label=body.label,
        status="created",
    )
    db.add(s)
    db.add(
        AuditLog(
            actor=p.actor,
            action="session_created",
            target=s.id,
            detail={"language": body.language, "proactive": body.proactive_enabled},
        )
    )
    db.commit()
    return _session_out(db, s)


@router.get("/sessions", response_model=list[SessionOut])
def list_sessions(
    db: Session = Depends(get_db), p: Principal = Depends(principal), limit: int = Query(50, ge=1, le=200)
) -> list[SessionOut]:
    stmt = select(StreamSession).order_by(StreamSession.started_at.desc()).limit(limit)
    if p.role == "device":
        stmt = stmt.where(StreamSession.device_id == p.device_id)
    return [_session_out(db, s) for s in db.scalars(stmt)]


@router.get("/sessions/{session_id}", response_model=SessionOut)
def get_session(
    session_id: str, db: Session = Depends(get_db), p: Principal = Depends(principal)
) -> SessionOut:
    return _session_out(db, session_for(db, p, session_id))


@router.patch("/sessions/{session_id}", response_model=SessionOut)
def patch_session(
    session_id: str,
    body: SessionPatch,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> SessionOut:
    s = session_for(db, p, session_id)
    if body.language is not None:
        s.language = body.language
    if body.proactive_enabled is not None:
        s.proactive_enabled = body.proactive_enabled
        if not body.proactive_enabled:
            st.processor.proactive.reset(session_id)
    if body.label is not None:
        s.label = body.label
    db.commit()
    st.bus.publish(
        "session_updated", session_id=s.id, language=s.language, proactive_enabled=s.proactive_enabled
    )
    return _session_out(db, s)


@router.post("/sessions/{session_id}/end", response_model=SessionOut)
def end_session(
    session_id: str,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> SessionOut:
    s = session_for(db, p, session_id)
    st.streams.stop(session_id, remove_files=True)
    close_rtc(st, session_id, "session_ended")
    s.status = "ended"
    s.ended_at = datetime.now(UTC)
    db.add(AuditLog(actor=p.actor, action="session_ended", target=session_id))
    db.commit()
    st.bus.publish("stream_status", session_id=session_id, live=False, status="ended")
    return _session_out(db, s)


@router.delete("/sessions/{session_id}", response_model=DeletionOut)
def erase(
    session_id: str,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> DeletionOut:
    """Erase My Session: stops streaming and deletes media, metadata, Q&A and vectors."""
    session_for(db, p, session_id)
    st.streams.stop(session_id, remove_files=True)
    close_rtc(st, session_id, "session_erased")
    st.processor.forget_session(session_id)
    rep = erase_session(db, session_id, st.media, p.actor)
    st.bus.publish("session_erased", session_id=session_id, audience="admin", **rep.as_dict())
    return DeletionOut(**rep.as_dict())


# ------------------------------------------------------------------ streaming status / HLS
@router.get("/sessions/{session_id}/stream")
def stream_status(
    session_id: str,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> dict[str, Any]:
    s = session_for(db, p, session_id)
    info = st.streams.status(session_id)
    info["rtc"] = st.rtc.status(session_id)
    rtc_phone = info["rtc"].get("phone") or {}
    if rtc_phone.get("video_live"):
        info["live"] = True
        info["transport"] = "webrtc"
    elif info.get("live"):
        info["transport"] = "hls-fallback"
    tok = media_token(st, f"session:{session_id}")
    info["session_status"] = s.status
    info["analysis"] = st.processor._stats(session_id).as_dict()
    info["analysis_stage"] = st.processor.stage
    info["analysis_queue"] = st.processor.queue_depth()
    if info.get("epoch") is not None:  # HLS fallback stream present
        info["playlist_url"] = f"/api/v1/stream/{session_id}/hls/{info['epoch']}/index.m3u8?st={tok}"
    return info


_HLS_FILE = re.compile(r"^(index\.m3u8|seg_\d{5}\.ts)$")


def _check_media_scope(st: AppState, token: str | None, session_id: str) -> None:
    scope = verify_media(st.settings.secret_key, token or "")
    if scope not in ("admin", f"session:{session_id}"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "invalid or expired media token")


@router.get("/stream/{session_id}/hls/{epoch}/{filename}")
def hls_file(
    session_id: str,
    epoch: int,
    filename: str,
    st_token: str | None = Query(None, alias="st"),
    st: AppState = Depends(state),
) -> Response:
    _check_media_scope(st, st_token, session_id)
    if not _HLS_FILE.match(filename):
        raise HTTPException(404, "not found")
    path = st.streams.epoch_dir(session_id, epoch) / filename
    if not path.exists():
        raise HTTPException(404, "not found")
    if filename.endswith(".m3u8"):
        # propagate the media token to segment URIs so native HLS players (Safari) work too
        lines = []
        for line in path.read_text("utf-8").splitlines():
            lines.append(f"{line}?st={st_token}" if line and not line.startswith("#") else line)
        return PlainTextResponse(
            "\n".join(lines) + "\n",
            media_type="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-store"},
        )
    return FileResponse(path, media_type="video/mp2t", headers={"Cache-Control": "no-store"})


@router.get("/media-token")
def get_media_token(
    session_id: str | None = None,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> dict[str, Any]:
    if p.role == "admin" and session_id is None:
        scope = "admin"
    elif session_id is not None:
        session_for(db, p, session_id)
        scope = f"session:{session_id}"
    else:
        raise HTTPException(400, "session_id required")
    return {"token": media_token(st, scope), "expires_in": st.settings.media_token_ttl_seconds}


# ------------------------------------------------------------------ frames
@router.post("/sessions/{session_id}/frames", status_code=202)
async def upload_frame(
    session_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> dict[str, Any]:
    """Still-image ingest (used by seeding, tests and the dashboard 'analyse image' tool). This is NOT
    the live video path; live video arrives via the /stream/ingest WebSocket."""
    session_for(db, p, session_id)
    if file.content_type not in ("image/jpeg", "image/png", "image/webp"):
        raise HTTPException(415, "only JPEG, PNG or WebP images are accepted")
    data = await file.read(st.settings.max_upload_bytes + 1)
    if len(data) > st.settings.max_upload_bytes:
        raise HTTPException(413, "image too large")
    img = decode_image(data)
    if img is None:
        raise HTTPException(422, "corrupt or unsupported image")
    done = threading.Event()
    task = FrameTask(session_id, img, datetime.now(UTC), source="upload", done=done)
    if not st.processor.submit(task):
        raise HTTPException(503, "analysis queue full; retry shortly")
    finished = await asyncio.to_thread(done.wait, st.settings.answer_timeout_s)
    if not finished:
        return {"status": "queued"}
    return task.result


def _frame_query(
    p: Principal,
    session_id: str | None,
    start: datetime | None,
    end: datetime | None,
    label: str | None,
    text: str | None,
    min_sharpness: float | None,
    q: str | None = None,
) -> Any:
    from app.core.text import normalize

    stmt = select(Frame).join(StreamSession, StreamSession.id == Frame.session_id)
    if p.role == "device":
        stmt = stmt.where(StreamSession.device_id == p.device_id)
    if session_id:
        stmt = stmt.where(Frame.session_id == session_id)
    if start:
        stmt = stmt.where(Frame.captured_at >= start)
    if end:
        stmt = stmt.where(Frame.captured_at <= end)
    if label:
        terms = keyword_search_terms(label)
        stmt = stmt.where(Frame.id.in_(select(Detection.frame_id).where(Detection.label.in_(terms))))
    if text:
        n = normalize(text)
        if n:
            stmt = stmt.where(
                or_(
                    Frame.text_content.contains(n),  # substring (GIN trigram index accelerates the LIKE)
                    # fuzzy OCR match: a word of the frame text is trigram-similar to the term (pg_trgm "%>",
                    # word_similarity >= 0.6), e.g. "secoura" finds "secours"
                    Frame.text_content.op("%>")(n),
                    Frame.id.in_(select(OcrSpan.frame_id).where(OcrSpan.normalized.contains(n))),
                )
            )
    if q:
        n = normalize(q)
        if n:
            # free text over OCR text + object labels: PostgreSQL full-text search on the generated tsvector
            # ('simple' config: EN+FR words are not stemmed) or a fuzzy trigram match on the OCR text
            stmt = stmt.where(
                or_(
                    Frame.search_tsv.op("@@")(func.websearch_to_tsquery("simple", n)),
                    Frame.text_content.op("%>")(n),
                )
            )
    if min_sharpness is not None:
        stmt = stmt.where(Frame.sharpness >= min_sharpness)
    return stmt


@router.get("/frames", response_model=Page)
def list_frames(
    session_id: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
    label: str | None = Query(None, max_length=60),
    text: str | None = Query(None, max_length=120),
    q: str | None = Query(
        None, max_length=120, description="Free text over OCR text and object labels (full-text + fuzzy)"
    ),
    min_sharpness: float | None = None,
    cursor: str | None = Query(None, description="ISO timestamp of the last item from the previous page"),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> Page:
    for v in (start, end):
        if v is not None and v.tzinfo is None:
            raise HTTPException(422, "timestamps must include a timezone (UTC recommended)")
    stmt = _frame_query(p, session_id, start, end, label, text, min_sharpness, q)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    if cursor:
        # composite cursor "<iso captured_at>|<frame id>" so frames sharing a timestamp are never skipped
        ts_s, _, last_id = cursor.partition("|")
        try:
            cur = datetime.fromisoformat(ts_s)
        except ValueError as exc:
            raise HTTPException(422, "invalid cursor") from exc
        stmt = stmt.where(or_(Frame.captured_at < cur, and_(Frame.captured_at == cur, Frame.id < last_id)))
    rows = list(
        db.scalars(
            stmt.options(selectinload(Frame.detections))
            .order_by(Frame.captured_at.desc(), Frame.id.desc())
            .limit(limit + 1)
        )
    )
    tok = media_token(st, "admin") if p.role == "admin" else None
    items = [frame_out(f, tok or media_token(st, f"session:{f.session_id}")) for f in rows[:limit]]
    last = rows[limit - 1] if len(rows) > limit else None
    nxt = f"{last.captured_at.isoformat()}|{last.id}" if last else None
    return Page(items=items, next_cursor=nxt, total=total)


def _load_frame(db: Session, p: Principal, frame_id: str) -> Frame:
    f = db.scalar(
        select(Frame)
        .where(Frame.id == frame_id)
        .options(selectinload(Frame.ocr_spans), selectinload(Frame.detections))
    )
    if f is None:
        raise HTTPException(404, "frame not found")
    session_for(db, p, f.session_id)
    return f


@router.get("/frames/{frame_id}", response_model=FrameDetail)
def get_frame(
    frame_id: str,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> FrameDetail:
    f = _load_frame(db, p, frame_id)
    return frame_detail(f, media_token(st, f"session:{f.session_id}"))


@router.get("/frames/{frame_id}/image")
def frame_image(
    frame_id: str,
    variant: str = Query("original", pattern="^(original|enhanced)$"),
    st_token: str | None = Query(None, alias="st"),
    db: Session = Depends(get_db),
    st: AppState = Depends(state),
) -> FileResponse:
    f = db.get(Frame, frame_id)
    if f is None:
        raise HTTPException(404, "frame not found")
    _check_media_scope(st, st_token, f.session_id)
    rel = f.path_enhanced if variant == "enhanced" else f.path_original
    if not rel:
        raise HTTPException(404, f"no {variant} image stored for this frame")
    path = st.media.resolve(rel)
    if not path.exists():
        raise HTTPException(404, "image file missing")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=300"})


@router.delete("/frames/{frame_id}", response_model=DeletionOut)
def remove_frame(
    frame_id: str,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> DeletionOut:
    f = _load_frame(db, p, frame_id)
    sid = f.session_id
    rep = delete_frame(db, frame_id, st.media, p.actor)
    st.processor.forget_frames(sid, {frame_id})
    st.bus.publish("frame_deleted", session_id=sid, frame_id=frame_id, audience="admin")
    return DeletionOut(**rep.as_dict())


@router.get("/sessions/{session_id}/notices", response_model=list[NoticeOut])
def list_notices(
    session_id: str,
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
) -> list[NoticeOut]:
    """Past proactive notices (bonus feature) for a session, newest first."""
    session_for(db, p, session_id)
    rows = db.scalars(
        select(ProactiveNotice)
        .where(ProactiveNotice.session_id == session_id)
        .order_by(ProactiveNotice.created_at.desc())
        .limit(limit)
    )
    return [NoticeOut.model_validate(r) for r in rows]


# ------------------------------------------------------------------ search
@router.post("/search", response_model=SearchOut)
def search(
    body: SearchIn,
    db: Session = Depends(get_db),
    p: Principal = Depends(principal),
    st: AppState = Depends(state),
) -> SearchOut:
    if body.session_id:
        session_for(db, p, body.session_id)
    elif p.role != "admin":
        raise HTTPException(400, "session_id required")
    pq = parse_query(body.query, body.language)
    if pq.intent in ("describe", "identity", "navigate", "emotion"):
        pq.intent = "general"
    if pq.temporal == "now":
        pq.temporal = "recent"
    rr = retrieve(
        db,
        st.services,
        body.session_id,
        pq,
        datetime.now(UTC),
        k=body.limit,
        lookback_s=get_retention_hours(db, st.settings.retention_hours) * 3600.0,
        blur_threshold=st.settings.blur_threshold,
        limit_frames=2000,
    )
    tok = media_token(st, "admin") if p.role == "admin" else media_token(st, f"session:{body.session_id}")
    hits = [
        SearchHit(
            frame=frame_out(c.frame, tok), score=c.score, breakdown=c.breakdown, age_s=round(c.age_s, 1)
        )
        for c in rr.candidates
        if c.score > 0.05
    ]
    return SearchOut(
        intent=pq.intent,
        temporal=pq.temporal,
        objects=pq.objects,
        keywords=pq.keywords,
        hits=hits,
        timings={k: round(v, 2) for k, v in rr.timings.items()},
    )


# ------------------------------------------------------------------ retention
@router.get("/settings/retention", response_model=RetentionOut)
def get_retention(
    db: Session = Depends(get_db), _: Principal = Depends(principal), st: AppState = Depends(state)
) -> RetentionOut:
    hours = get_retention_hours(db, st.settings.retention_hours)
    oldest = db.scalar(select(func.min(Frame.last_seen_at)))
    return RetentionOut(
        retention_hours=hours,
        sweep_interval_s=st.settings.retention_sweep_seconds,
        blur_faces_in_stored_frames=st.settings.blur_faces_in_stored_frames,
        keep_original_frames=st.settings.keep_original_frames,
        oldest_frame_at=oldest,
        next_purge_estimate=(oldest + timedelta(hours=hours)) if oldest else None,
    )


@router.put("/settings/retention", response_model=RetentionOut)
def put_retention(
    body: RetentionIn,
    db: Session = Depends(get_db),
    p: Principal = Depends(admin),
    st: AppState = Depends(state),
) -> RetentionOut:
    set_retention_hours(db, body.retention_hours)
    db.add(AuditLog(actor=p.actor, action="retention_changed", detail={"hours": body.retention_hours}))
    db.commit()
    return get_retention(db, p, st)


@router.post("/retention/purge", response_model=DeletionOut)
def purge_now(
    db: Session = Depends(get_db), _: Principal = Depends(admin), st: AppState = Depends(state)
) -> DeletionOut:
    rep = purge_expired(db, st.media, get_retention_hours(db, st.settings.retention_hours))
    return DeletionOut(**rep.as_dict())
