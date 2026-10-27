"""Retention and erasure. Deletes media files, relational rows and FAISS vectors consistently.

Order of operations for every deletion:
1. collect frame ids, media paths and vector ids;
2. delete DB rows in one transaction (cascades to OCR/detections/embeddings/evidence links);
3. after commit, remove vectors from FAISS and media files from disk.
If step 3 is interrupted, startup reconciliation (vector index) and ``cleanup_orphans`` repair it.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select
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
from app.services.embeddings.vector_store import VectorStore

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


def _delete_frames(
    db: Session, frame_ids: list[str], media: MediaStore, vectors: VectorStore
) -> DeletionReport:
    rep = DeletionReport()
    if not frame_ids:
        return rep
    rows = db.execute(select(Frame.path_original, Frame.path_enhanced).where(Frame.id.in_(frame_ids))).all()
    vec_rows = [
        (int(v), m, s)
        for v, m, s in db.execute(
            select(EmbeddingRecord.vector_id, EmbeddingRecord.modality, EmbeddingRecord.space).where(
                EmbeddingRecord.frame_id.in_(frame_ids)
            )
        ).all()
    ]
    db.execute(delete(Frame).where(Frame.id.in_(frame_ids)))
    db.commit()
    vectors.remove_vector_ids(vec_rows)
    for po, pe in rows:
        for p in (po, pe):
            if p:
                media.delete(p)
                rep.files += 1
    rep.frames = len(frame_ids)
    rep.vectors = len(vec_rows)
    return rep


def erase_session(
    db: Session, session_id: str, media: MediaStore, vectors: VectorStore, actor: str
) -> DeletionReport:
    frame_ids = list(db.scalars(select(Frame.id).where(Frame.session_id == session_id)))
    rep = _delete_frames(db, frame_ids, media, vectors)
    rep.queries = len(list(db.scalars(select(Query.id).where(Query.session_id == session_id))))
    db.execute(delete(StreamSession).where(StreamSession.id == session_id))
    db.add(AuditLog(actor=actor, action="erase_session", target=session_id, detail=rep.as_dict()))
    db.commit()
    media.delete_session(session_id)
    rep.sessions = 1
    logger.info("erased session", extra={"extra_fields": rep.as_dict()})
    return rep


def delete_frame(
    db: Session, frame_id: str, media: MediaStore, vectors: VectorStore, actor: str
) -> DeletionReport:
    rep = _delete_frames(db, [frame_id], media, vectors)
    db.add(AuditLog(actor=actor, action="delete_frame", target=frame_id, detail=rep.as_dict()))
    db.commit()
    return rep


def purge_expired(
    db: Session, media: MediaStore, vectors: VectorStore, hours: float, now: datetime | None = None
) -> DeletionReport:
    """Delete frames, Q&A and notices older than the retention window; also ended empty sessions."""
    now = now or datetime.now(UTC)
    cutoff = now - timedelta(hours=hours)
    frame_ids = list(db.scalars(select(Frame.id).where(Frame.last_seen_at < cutoff)))
    rep = _delete_frames(db, frame_ids, media, vectors)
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
    for sid in stale:
        has = db.scalar(select(Frame.id).where(Frame.session_id == sid).limit(1))
        if has is None:
            db.execute(delete(StreamSession).where(StreamSession.id == sid))
            media.delete_session(sid)
            rep.sessions += 1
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
    return rep


def cleanup_orphans(db: Session, media: MediaStore) -> dict[str, Any]:
    known: set[str] = set()
    for po, pe in db.execute(select(Frame.path_original, Frame.path_enhanced)).all():
        known.update(p for p in (po, pe) if p)
    orphans = media.orphan_files(known)
    for p in orphans:
        p.unlink(missing_ok=True)
    return {"removed_files": len(orphans)}
