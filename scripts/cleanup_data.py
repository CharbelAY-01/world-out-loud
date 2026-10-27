"""Data hygiene: purge expired data per retention policy, remove orphan media, or wipe everything.

backend\\.venv\\Scripts\\python scripts\\cleanup_data.py               # purge expired + orphans
backend\\.venv\\Scripts\\python scripts\\cleanup_data.py --hours 1     # purge anything older than 1 h
backend\\.venv\\Scripts\\python scripts\\cleanup_data.py --erase-all   # delete ALL sessions (asks to confirm)
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from sqlalchemy import select  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.database.base import db_session  # noqa: E402
from app.main import build_state  # noqa: E402
from app.models.orm import StreamSession  # noqa: E402
from app.services.retention.service import (  # noqa: E402
    cleanup_orphans,
    erase_session,
    get_retention_hours,
    purge_expired,
)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=float)
    ap.add_argument("--erase-all", action="store_true")
    ap.add_argument("--yes", action="store_true")
    a = ap.parse_args()
    st = build_state(get_settings())
    with db_session() as db:
        if a.erase_all:
            if not a.yes and input("Erase ALL sessions, frames, Q&A and vectors? type 'erase': ") != "erase":
                print("aborted")
                return 1
            for sid in list(db.scalars(select(StreamSession.id))):
                print(sid, erase_session(db, sid, st.media, st.vectors, "cli").as_dict())
        else:
            hours = a.hours if a.hours is not None else get_retention_hours(db, st.settings.retention_hours)
            print(
                "purged:", purge_expired(db, st.media, st.vectors, hours).as_dict(), f"(older than {hours} h)"
            )
        print("orphans:", cleanup_orphans(db, st.media))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
