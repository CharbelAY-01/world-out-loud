"""Vector search with pgvector: the ``embeddings`` table *is* the vector index.

Every frame embedding is a row (frame id, modality, embedding space, dimension, pgvector ``vector``) in the same
PostgreSQL database as the frame metadata. Consequences:

* writes and deletes are transactional with the frame rows (FK ``ON DELETE CASCADE``), so erasing a session or
  purging expired frames removes their vectors in the same transaction - there are no derived index files to
  reconcile after a crash;
* a search is one SQL statement, filtered by modality, embedding space, dimension and the candidate frame ids,
  ordered by cosine distance (``<=>``). Vectors of different spaces/dimensions are never compared.

Scores keep the semantics of the former FAISS inner-product index: vectors are L2-normalised, so
``similarity = 1 - cosine_distance`` equals their inner product. Exact search is used (a few thousand vectors at
most under the retention policy); the scale-up path is an HNSW index per space, see docs/PROJECT_REPORT.md.
"""

from __future__ import annotations

import math
from collections.abc import Iterable

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.orm import EmbeddingRecord, Frame

# upper bound on candidates returned by one similarity search (the retriever passes at most ~2000 frames)
MAX_K = 2000


class VectorStore:
    """Stateless helper around the ``embeddings`` table (kept as an object so callers can be given a store)."""

    def add(
        self, db: Session, frame_id: str, modality: str, space: str, vector: np.ndarray
    ) -> EmbeddingRecord:
        """Stage one vector for a frame in the caller's transaction (committed together with the frame)."""
        v = np.asarray(vector, dtype=np.float32).reshape(-1)
        if v.size == 0 or not np.all(np.isfinite(v)):
            raise ValueError(f"invalid vector for {modality}:{space}")
        rec = EmbeddingRecord(frame_id=frame_id, modality=modality, space=space, dim=int(v.size), vector=v)
        db.add(rec)
        return rec

    def search(
        self,
        db: Session,
        modality: str,
        space: str,
        dim: int,
        query: np.ndarray,
        frame_ids: Iterable[str] | None = None,
        k: int = MAX_K,
    ) -> list[tuple[str, float]]:
        """Nearest frames by cosine distance within ONE embedding space. Returns (frame_id, similarity),
        similarity = 1 - cosine distance (= inner product for L2-normalised vectors), best first."""
        q = np.asarray(query, dtype=np.float32).reshape(-1)
        if q.size != dim:
            raise ValueError(f"query dim {q.size} != {dim} ({space})")
        distance = EmbeddingRecord.vector.cosine_distance(q)
        stmt = select(EmbeddingRecord.frame_id, distance).where(
            EmbeddingRecord.modality == modality,
            EmbeddingRecord.space == space,
            EmbeddingRecord.dim == dim,
        )
        if frame_ids is not None:
            ids = list(frame_ids)
            if not ids:
                return []
            stmt = stmt.where(EmbeddingRecord.frame_id.in_(ids))
        rows = db.execute(stmt.order_by(distance).limit(max(1, min(k, MAX_K)))).all()
        out: list[tuple[str, float]] = []
        for fid, dist in rows:
            d = float(dist) if dist is not None else math.nan
            # a zero vector has no direction (pgvector returns NaN); score it like FAISS would: 0
            out.append((fid, 1.0 - d if math.isfinite(d) else 0.0))
        return out

    def count(self, db: Session, frame_ids: Iterable[str] | None = None) -> int:
        stmt = select(func.count()).select_from(EmbeddingRecord)
        if frame_ids is not None:
            ids = list(frame_ids)
            if not ids:
                return 0
            stmt = stmt.where(EmbeddingRecord.frame_id.in_(ids))
        return int(db.scalar(stmt) or 0)

    def count_for_session(self, db: Session, session_id: str) -> int:
        return int(
            db.scalar(
                select(func.count())
                .select_from(EmbeddingRecord)
                .join(Frame, Frame.id == EmbeddingRecord.frame_id)
                .where(Frame.session_id == session_id)
            )
            or 0
        )

    def describe(self, db: Session) -> list[dict[str, object]]:
        """One entry per (modality, space, dim) with its vector count."""
        rows = db.execute(
            select(EmbeddingRecord.modality, EmbeddingRecord.space, EmbeddingRecord.dim, func.count())
            .group_by(EmbeddingRecord.modality, EmbeddingRecord.space, EmbeddingRecord.dim)
            .order_by(EmbeddingRecord.modality, EmbeddingRecord.space)
        ).all()
        return [{"modality": m, "space": s, "dim": int(d), "count": int(n)} for m, s, d, n in rows]

    def verify(self, db: Session) -> list[dict[str, object]]:
        """Integrity check per space: every row's stored vector must have the declared dimension.
        (``vector_dims`` is computed by PostgreSQL from the stored value.)"""
        valid = func.count().filter(func.vector_dims(EmbeddingRecord.vector) == EmbeddingRecord.dim)
        rows = db.execute(
            select(EmbeddingRecord.modality, EmbeddingRecord.space, func.count(), valid)
            .group_by(EmbeddingRecord.modality, EmbeddingRecord.space)
            .order_by(EmbeddingRecord.modality, EmbeddingRecord.space)
        ).all()
        return [
            {"index": f"{m}:{s}", "db": int(n), "vectors": int(v), "consistent": int(n) == int(v)}
            for m, s, n, v in rows
        ]
