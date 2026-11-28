"""Retention and erasure. Deletes media files, relational rows and embedding vectors consistently.

Order of operations for every deletion:
1. collect frame ids and media paths, count the frames' vectors;
2. delete the frame rows in ONE PostgreSQL transaction - the FK cascade removes their OCR spans, detections,
   evidence links and pgvector embeddings in that same transaction (nothing to reconcile afterwards);
3. after commit, remove the media files from disk.
If step 3 is interrupted, ``cleanup_orphans`` (retention sweep) removes the leftover files.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core.media import MediaStore
from app.models.orm import (
    AppSetting,
    AuditLog,
    EmbeddingRecord,
    Frame,
    ProactiveNotice,
    Query,
    StreamSession,
)

logger = logging.getLogger("wol.retention")


@dataclass(slots=True)
class DeletionReport:
    frames: int = 0
    vectors: int = 0
    files: int = 0
    queries: int = 0
    sessions: int = 0

    def as_dict(self) -> dict[str, int]:
        return {
            "frames": self.frames,
            "vectors": self.vectors,
            "files": self.files,
            "queries": self.queries,
            "sessions": self.sessions,
        }


def get_retention_hours(db: Session, default: float) -> float:
    row = db.get(AppSetting, "retention_hours")
    return float(row.value) if row is not None else default


def set_retention_hours(db: Session, hours: float) -> None:
    row = db.get(AppSetting, "retention_hours")
    if row is None:
        db.add(AppSetting(key="retention_hours", value=hours))
    else:
        row.value = hours


def _stage_frame_delete(db: Session, frame_ids: list[str]) -> tuple[DeletionReport, list[str]]:
    """Delete frame rows inside the caller's open transaction (not committed here). The FK cascade removes
    the frames' OCR spans, detections and pgvector embeddings in the same transaction. Returns the report and
    the media paths to remove once the transaction has committed."""
    rep = DeletionReport()
    if not frame_ids:
        return rep, []
    rows = db.execute(select(Frame.path_original, Frame.path_enhanced).where(Frame.id.in_(frame_ids))).all()
    rep.vectors = int(
        db.scalar(
            select(func.count()).select_from(EmbeddingRecord).where(EmbeddingRecord.frame_id.in_(frame_ids))
        )
        or 0
    )
    db.execute(delete(Frame).where(Frame.id.in_(frame_ids)))
    rep.frames = len(frame_ids)
    paths = [p for po, pe in rows for p in (po, pe) if p]
    rep.files = len(paths)
    return rep, paths


def _remove_files(media: MediaStore, paths: list[str]) -> None:
    for p in paths:
        media.delete(p)


def erase_session(db: Session, session_id: str, media: MediaStore, actor: str) -> DeletionReport:
    """Erase My Session: frames, vectors, Q&A, notices and the session row go in ONE transaction."""
    frame_ids = list(db.scalars(select(Frame.id).where(Frame.session_id == session_id)))
    rep, paths = _stage_frame_delete(db, frame_ids)
    rep.queries = len(list(db.scalars(select(Query.id).where(Query.session_id == session_id))))
    db.execute(delete(StreamSession).where(StreamSession.id == session_id))
    rep.sessions = 1
    db.add(AuditLog(actor=actor, action="erase_session", target=session_id, detail=rep.as_dict()))
    db.commit()
    _remove_files(media, paths)
    media.delete_session(session_id)
    logger.info("erased session", extra={"extra_fields": rep.as_dict()})
    return rep


def delete_frame(db: Session, frame_id: str, media: MediaStore, actor: str) -> DeletionReport:
    rep, paths = _stage_frame_delete(db, [frame_id])
    db.add(AuditLog(actor=actor, action="delete_frame", target=frame_id, detail=rep.as_dict()))
    db.commit()
    _remove_files(media, paths)
    return rep


def purge_expired(
    db: Session, media: MediaStore, hours: float, now: datetime | None = None
) -> DeletionReport:
    """Delete frames (with their vectors), Q&A and notices older than the retention window, and ended empty
    sessions - all in one transaction; media files are removed after the commit."""
    now = now or datetime.now(UTC)
    cutoff = now - timedelta(hours=hours)
    frame_ids = list(db.scalars(select(Frame.id).where(Frame.last_seen_at < cutoff)))
    rep, paths = _stage_frame_delete(db, frame_ids)
    old_q = list(db.scalars(select(Query.id).where(Query.created_at < cutoff)))
    if old_q:
        db.execute(delete(Query).where(Query.id.in_(old_q)))
    db.execute(delete(ProactiveNotice).where(ProactiveNotice.created_at < cutoff))
    stale = list(
        db.scalars(
            select(StreamSession.id).where(
                StreamSession.status.in_(["ended", "interrupted", "created"]),
                StreamSession.started_at < cutoff,
            )
        )
    )
    removed_sessions: list[str] = []
    for sid in stale:
        has = db.scalar(select(Frame.id).where(Frame.session_id == sid).limit(1))
        if has is None:
            db.execute(delete(StreamSession).where(StreamSession.id == sid))
            removed_sessions.append(sid)
    rep.sessions = len(removed_sessions)
    rep.queries = len(old_q)
    if rep.frames or rep.queries or rep.sessions:
        db.add(
            AuditLog(
                actor="retention",
                action="purge_expired",
                target=None,
                detail={**rep.as_dict(), "hours": hours},
            )
        )
    db.commit()
    _remove_files(media, paths)
    for sid in removed_sessions:
        media.delete_session(sid)
    return rep


def cleanup_orphans(db: Session, media: MediaStore) -> dict[str, Any]:
    known: set[str] = set()
    for po, pe in db.execute(select(Frame.path_original, Frame.path_enhanced)).all():
        known.update(p for p in (po, pe) if p)
    orphans = media.orphan_files(known)
    for p in orphans:
        p.unlink(missing_ok=True)
    return {"removed_files": len(orphans)}
