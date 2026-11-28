"""Verify the pgvector embeddings, or re-embed frames after changing the text embedding model.

Vectors live in PostgreSQL (``embeddings`` table, pgvector), in the same transactions as the frames, so there is
no separate index file to rebuild or reconcile. This tool:

backend\\.venv\\Scripts\\python scripts\\rebuild_vector_index.py            # verify: counts per embedding space,
                                                                          every vector has its declared dimension
backend\\.venv\\Scripts\\python scripts\\rebuild_vector_index.py --reembed  # recompute the text embeddings of all
                                                                          frames with the active text model (one
                                                                          transaction: old vectors are replaced)

Needs the database running (``docker compose up -d db``).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from sqlalchemy import delete, select  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.database.base import db_session  # noqa: E402
from app.main import build_state  # noqa: E402
from app.models.orm import EmbeddingRecord, Frame  # noqa: E402
from app.services.retrieval.hybrid import frame_document  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reembed", action="store_true", help="recompute text embeddings with the active model")
    a = ap.parse_args()
    st = build_state(get_settings())
    if a.reembed:
        with db_session() as db:  # one transaction: either every frame is re-embedded or nothing changes
            emb = st.services.active_text_embedder()
            db.execute(delete(EmbeddingRecord).where(EmbeddingRecord.modality == "text"))
            frames = list(db.scalars(select(Frame)))
            vecs = list(emb.encode([frame_document(f) for f in frames])) if frames else []
            for f, v in zip(frames, vecs, strict=True):
                st.vectors.add(db, f.id, "text", emb.space, v)
        print(f"re-embedded {len(frames)} frames into {emb.space}")
    ok = True
    with db_session() as db:
        spaces = st.vectors.verify(db)
        for row in spaces:
            ok = ok and bool(row["consistent"])
            state = "ok" if row["consistent"] else "MISMATCH (vector dimension differs from 'dim')"
            print(f"{row['index']}: {row['db']} rows, {row['vectors']} valid vectors -> {state}")
        if not spaces:
            print("no embeddings stored")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
