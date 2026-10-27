"""Seed a clearly-labelled DEMO session from synthetic, license-free scenes.

Frames go through the real pipeline (selection, enhancement, OCR, detection, embeddings) with whatever
models are configured, so stored metadata is genuine model output. The session is marked ``is_demo`` and
``ended`` - it never appears as a live device.

    backend\\.venv\\Scripts\\python scripts\\seed_demo.py            # uses .env / WOL_* settings
    backend\\.venv\\Scripts\\python scripts\\seed_demo.py --questions # also asks a few demo questions
"""

from __future__ import annotations

import argparse
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))

from generate import SCENES, render  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.database.base import db_session  # noqa: E402
from app.main import build_state  # noqa: E402
from app.models.orm import Answer, AnswerEvidence, Query, StreamSession  # noqa: E402
from app.workers.frame_processor import FrameTask  # noqa: E402

WALK = [
    "blank_wall",
    "exit_sign",
    "prompt_injection",
    "exit_dark",
    "sortie_secours",
    "toilettes",
    "push_door",
    "exit_blurry",
    "elevator",
    "room_204_door",
    "salle_b12",
]
QUESTIONS = [
    ("What does that sign say?", "en"),
    ("What was written on the door I just passed?", "en"),
    ("Qu'est-ce qui est écrit sur le panneau ?", "fr"),
    ("Is there a door?", "en"),
    ("Who is standing in front of me?", "en"),
    ("Is it safe to cross?", "en"),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--questions", action="store_true")
    ap.add_argument("--minutes", type=float, default=12.0, help="spread scenes over the last N minutes")
    a = ap.parse_args()
    s = get_settings()
    st = build_state(s)
    by_id = {sc.id: sc for sc in SCENES}
    now = datetime.now(UTC)
    with db_session() as db:
        sess = StreamSession(
            language="en",
            status="ended",
            consent_at=now,
            is_demo=True,
            started_at=now - timedelta(minutes=a.minutes + 1),
            ended_at=now,
            label="Demo (synthetic scenes): corridor walk",
        )
        db.add(sess)
        db.flush()
        sid = sess.id
    step = a.minutes * 60 / len(WALK)
    for i, scene_id in enumerate(WALK):
        ts = now - timedelta(seconds=a.minutes * 60 - i * step)
        res = st.processor.process(FrameTask(sid, render(by_id[scene_id], seed=i), ts, source="seed"))
        print(f"{scene_id:18s} -> {res.get('status')} {res.get('reason', '')}")
    if a.questions:
        for text, lang in QUESTIONS:
            with db_session() as db:
                ans, pq, rr, timings = st.answers.answer(db, sid, text, lang, datetime.now(UTC))
                q = Query(session_id=sid, text=text, language=lang, input_mode="text", status="answered")
                db.add(q)
                db.flush()
                row = Answer(
                    query_id=q.id,
                    text=ans.text,
                    spoken_text=ans.spoken_text,
                    language=lang,
                    mode=ans.mode,
                    model=ans.model,
                    intent=ans.intent,
                    abstained=ans.abstained,
                    confidence=ans.confidence,
                    reasons=ans.reasons + [f"temporal:{pq.temporal}"],
                    timings=timings,
                )
                db.add(row)
                db.flush()
                for k, c in enumerate(ans.evidence):
                    db.add(
                        AnswerEvidence(
                            answer_id=row.id,
                            frame_id=c.frame.id,
                            rank=k + 1,
                            score=c.score,
                            breakdown=c.breakdown,
                            frame_time=c.frame.last_seen_at,
                            used_text=ans.used_text.get(c.frame.id),
                        )
                    )
            print(f"Q: {text}\nA: {ans.text}  [{ans.mode}, abstained={ans.abstained}]")
    print(f"demo session {sid}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
