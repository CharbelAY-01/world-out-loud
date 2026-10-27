"""Check and repair FAISS indices against the SQLite source of truth.

backend\\.venv\\Scripts\\python scripts\\rebuild_vector_index.py            # reconcile (rebuild only if inconsistent)
backend\\.venv\\Scripts\\python scripts\\rebuild_vector_index.py --force    # always rebuild
backend\\.venv\\Scripts\\python scripts\\rebuild_vector_index.py --reembed  # recompute text embeddings for all
                                                                          frames with the active text model
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import numpy as np  # noqa: E402
from sqlalchemy import delete, select  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.database.base import db_session  # noqa: E402
from app.main import build_state  # noqa: E402
from app.models.orm import EmbeddingRecord, Frame  # noqa: E402
from app.services.retrieval.hybrid import frame_document  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--reembed", action="store_true")
    a = ap.parse_args()
    st = build_state(get_settings())
    with db_session() as db:
        if a.reembed:
            emb = st.services.active_text_embedder()
            db.execute(delete(EmbeddingRecord).where(EmbeddingRecord.modality == "text"))
            frames = list(db.scalars(select(Frame)))
            vecs = emb.encode([frame_document(f) for f in frames]) if frames else np.zeros((0, emb.dim))
            for f, v in zip(frames, vecs, strict=True):
                db.add(
                    EmbeddingRecord(
                        frame_id=f.id,
                        modality="text",
                        space=emb.space,
                        dim=emb.dim,
                        vector=v.astype(np.float32).tobytes(),
                    )
                )
            db.commit()
            for idx in list(st.vectors.indices.values()):
                if idx.modality == "text":
                    idx.rebuild(db)
            st.vectors.get("text", emb.space, emb.dim).rebuild(db)
            print(f"re-embedded {len(frames)} frames into {emb.space}")
        for modality, space, dim in db.execute(
            select(EmbeddingRecord.modality, EmbeddingRecord.space, EmbeddingRecord.dim).distinct()
        ).all():
            idx = st.vectors.get(modality, space, dim)
            if a.force:
                print(modality, space, "rebuilt:", idx.rebuild(db))
            else:
                print(modality, space, idx.reconcile(db))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
