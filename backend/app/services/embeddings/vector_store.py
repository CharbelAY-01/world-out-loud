"""FAISS vector indices (one per modality + embedding space) with DB-backed rebuild and reconciliation.

Consistency model: the SQLite ``embeddings`` table is the source of truth (it stores the raw vectors).
FAISS files are a derived cache. Every write/delete updates both; on startup, or if a mismatch is
detected, the index is rebuilt from the table.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from pathlib import Path

import faiss
import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.orm import EmbeddingRecord

logger = logging.getLogger("wol.vectors")

# Single-threaded FAISS: indices are small (exact search) and this avoids OpenMP runtime contention
# with torch on Windows (ADR-007).
faiss.omp_set_num_threads(1)


def _slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]+", "_", s)[:100]


class VectorIndex:
    def __init__(self, directory: Path, modality: str, space: str, dim: int) -> None:
        self.modality, self.space, self.dim = modality, space, dim
        self.path = directory / f"{modality}__{_slug(space)}.faiss"
        self.meta_path = self.path.with_suffix(".json")
        self.lock = threading.RLock()
        self.index = self._new()
        self._load()

    def _new(self) -> faiss.IndexIDMap2:
        return faiss.IndexIDMap2(faiss.IndexFlatIP(self.dim))

    def _load(self) -> None:
        if not self.path.exists() or not self.meta_path.exists():
            return
        try:
            meta = json.loads(self.meta_path.read_text("utf-8"))
            if meta.get("space") != self.space or int(meta.get("dim", -1)) != self.dim:
                logger.warning("index %s has a different embedding space; ignoring it", self.path.name)
                return
            data = np.frombuffer(self.path.read_bytes(), dtype=np.uint8)
            self.index = faiss.deserialize_index(data)
        except Exception:
            logger.exception("corrupt index %s; it will be rebuilt", self.path.name)
            self.index = self._new()

    def save(self) -> None:
        with self.lock:
            buf = faiss.serialize_index(self.index)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_bytes(buf.tobytes())
            os.replace(tmp, self.path)
            self.meta_path.write_text(
                json.dumps({"space": self.space, "dim": self.dim, "count": int(self.index.ntotal)}), "utf-8"
            )

    def ids(self) -> set[int]:
        with self.lock:
            if self.index.ntotal == 0:
                return set()
            return set(int(i) for i in faiss.vector_to_array(self.index.id_map))

    def add(self, ids: list[int], vectors: np.ndarray) -> None:
        if not ids:
            return
        vectors = np.ascontiguousarray(vectors, dtype=np.float32)
        if vectors.shape[1] != self.dim:
            raise ValueError(f"vector dim {vectors.shape[1]} != index dim {self.dim} ({self.space})")
        with self.lock:
            self.index.add_with_ids(vectors, np.asarray(ids, dtype=np.int64))

    def remove(self, ids: list[int]) -> int:
        if not ids:
            return 0
        with self.lock:
            return int(self.index.remove_ids(np.asarray(ids, dtype=np.int64)))

    def search(self, query: np.ndarray, k: int) -> list[tuple[int, float]]:
        with self.lock:
            n = int(self.index.ntotal)
            if n == 0:
                return []
            q = np.ascontiguousarray(query.reshape(1, -1), dtype=np.float32)
            scores, ids = self.index.search(q, min(k, n))
        return [(int(i), float(s)) for i, s in zip(ids[0], scores[0], strict=False) if i != -1]

    @property
    def count(self) -> int:
        return int(self.index.ntotal)

    def rebuild(self, db: Session) -> int:
        rows = db.execute(
            select(EmbeddingRecord.vector_id, EmbeddingRecord.vector).where(
                EmbeddingRecord.modality == self.modality, EmbeddingRecord.space == self.space
            )
        ).all()
        with self.lock:
            self.index = self._new()
            if rows:
                vecs = np.stack([np.frombuffer(v, dtype=np.float32) for _, v in rows])
                self.add([int(i) for i, _ in rows], vecs)
            self.save()
        logger.info("rebuilt index %s with %d vectors", self.path.name, len(rows))
        return len(rows)

    def reconcile(self, db: Session) -> dict[str, int | bool]:
        db_ids = set(
            db.scalars(
                select(EmbeddingRecord.vector_id).where(
                    EmbeddingRecord.modality == self.modality, EmbeddingRecord.space == self.space
                )
            )
        )
        idx_ids = self.ids()
        consistent = db_ids == idx_ids
        if not consistent:
            logger.warning(
                "index %s inconsistent (db=%d, index=%d); rebuilding",
                self.path.name,
                len(db_ids),
                len(idx_ids),
            )
            self.rebuild(db)
        return {"db": len(db_ids), "index": len(idx_ids), "was_consistent": consistent}


class VectorStore:
    """Holds the per-space indices."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        directory.mkdir(parents=True, exist_ok=True)
        self.indices: dict[tuple[str, str], VectorIndex] = {}

    def get(self, modality: str, space: str, dim: int) -> VectorIndex:
        key = (modality, space)
        if key not in self.indices:
            self.indices[key] = VectorIndex(self.directory, modality, space, dim)
        idx = self.indices[key]
        if idx.dim != dim:
            raise ValueError(f"dimension mismatch for {key}: {idx.dim} vs {dim}")
        return idx

    def find(self, modality: str, space: str) -> VectorIndex | None:
        return self.indices.get((modality, space))

    def remove_vector_ids(self, rows: list[tuple[int, str, str]]) -> None:
        """rows: (vector_id, modality, space)."""
        by_key: dict[tuple[str, str], list[int]] = {}
        for vid, modality, space in rows:
            by_key.setdefault((modality, space), []).append(vid)
        for key, ids in by_key.items():
            idx = self.indices.get(key)
            if idx is not None:
                idx.remove(ids)
                idx.save()

    def describe(self) -> list[dict[str, object]]:
        return [
            {"modality": m, "space": s, "dim": i.dim, "count": i.count} for (m, s), i in self.indices.items()
        ]
