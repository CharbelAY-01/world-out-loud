"""Integration tests: pgvector similarity search (ranking, space/dimension isolation, transactional deletes),
migrations, and the real streaming path (synthetic WebM over the ingest WebSocket -> ffmpeg -> HLS + frames)."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, func, inspect, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError, StatementError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from app.database.base import db_session
from app.main import create_app, run_migrations
from app.models.orm import EmbeddingRecord, Frame, StreamSession
from app.services.embeddings.embedders import HashingTextEmbedder
from app.services.embeddings.vector_store import VectorStore
from app.services.retention.service import erase_session, purge_expired
from app.state import get_state
from tests.conftest import (
    ROOT,
    TEST_DB_URL,
    Api,
    ensure_database,
    install_fakes,
    make_settings,
    scene_image,
    wait_for,
)


def test_hashing_embedder_is_deterministic_and_normalised():
    e = HashingTextEmbedder()
    a, b = e.encode(["text: exit"]), e.encode(["text: exit"])
    assert np.allclose(a, b) and abs(np.linalg.norm(a[0]) - 1) < 1e-5
    sims = e.encode(["text: exit door", "text: exit", "text: toilettes"])
    assert sims[0] @ sims[1] > sims[0] @ sims[2]


# ---------------------------------------------------------------- pgvector store
def _frames(db: Session, n: int, session_id: str | None = None, at: datetime | None = None) -> list[str]:
    """Insert n bare frame rows (and a session) directly; returns the frame ids."""
    if session_id is None:
        sess = StreamSession(language="en", status="ended")
        db.add(sess)
        db.flush()
        session_id = sess.id
    ts = at or datetime.now(UTC)
    frames = [
        Frame(
            session_id=session_id,
            captured_at=ts,
            last_seen_at=ts,
            width=64,
            height=48,
            sharpness=100.0,
            brightness=120.0,
            contrast=40.0,
            novelty=1.0,
            phash=f"{i:016x}",
            selection_reason="test",
            analysis_status="done",
        )
        for i in range(n)
    ]
    db.add_all(frames)
    db.flush()
    return [f.id for f in frames]


def _unit(rng: np.random.Generator, n: int, dim: int) -> np.ndarray:
    x = rng.standard_normal((n, dim)).astype(np.float32)
    return x / np.linalg.norm(x, axis=1, keepdims=True)


def _vector_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(EmbeddingRecord)) or 0)


@pytest.fixture
def store(api: Api) -> VectorStore:
    return api.st.vectors


def test_pgvector_ranking_matches_numpy_bruteforce(store: VectorStore):
    rng = np.random.default_rng(0)
    x = _unit(rng, 300, 64)
    with db_session() as db:
        ids = _frames(db, 300)
        for fid, v in zip(ids, x, strict=True):
            store.add(db, fid, "text", "space-a", v)
    for qi in range(5):
        q = x[qi * 7] + 0.3 * _unit(rng, 1, 64)[0]
        q /= np.linalg.norm(q)
        with db_session() as db:
            got = store.search(db, "text", "space-a", 64, q, set(ids), k=10)
        sims = x @ q
        ref = np.argsort(-sims)[:10]
        assert [fid for fid, _ in got] == [ids[i] for i in ref]
        # same score semantics as an inner-product index over L2-normalised vectors
        assert np.allclose([s for _, s in got], sims[ref], atol=1e-5)


def test_candidate_filter_limits_search_to_given_frames(store: VectorStore):
    rng = np.random.default_rng(1)
    x = _unit(rng, 20, 8)
    with db_session() as db:
        ids = _frames(db, 20)
        for fid, v in zip(ids, x, strict=True):
            store.add(db, fid, "text", "s", v)
    subset = set(ids[5:9])
    with db_session() as db:
        got = store.search(db, "text", "s", 8, x[0], subset)
        assert {fid for fid, _ in got} == subset  # x[0]'s own frame is not a candidate
        assert store.search(db, "text", "s", 8, x[0], set()) == []


def test_different_space_or_dim_never_compared(store: VectorStore):
    e4 = np.array([1, 0, 0, 0], np.float32)
    e8 = np.ones(8, np.float32) / np.sqrt(8)
    with db_session() as db:
        a, b, c, d = _frames(db, 4)
        store.add(db, a, "text", "space-a", e4)
        store.add(db, b, "text", "space-b", e4)  # identical vector, other space
        store.add(db, c, "image", "space-a", e4)  # same space name, other modality
        store.add(db, d, "text", "space-a", e8)  # same space, other dimension
    with db_session() as db:
        hits = store.search(db, "text", "space-a", 4, e4)
        assert [fid for fid, _ in hits] == [a] and hits[0][1] == pytest.approx(1.0, abs=1e-6)
        assert [fid for fid, _ in store.search(db, "text", "space-a", 8, e8)] == [d]
        with pytest.raises(ValueError):
            store.search(db, "text", "space-a", 4, e8)
        spaces = {(r["modality"], r["space"], r["dim"]): r["count"] for r in store.describe(db)}
    assert spaces == {
        ("image", "space-a", 4): 1,
        ("text", "space-a", 4): 1,
        ("text", "space-a", 8): 1,
        ("text", "space-b", 4): 1,
    }


def test_invalid_and_zero_vectors(store: VectorStore):
    with db_session() as db:
        (a,) = _frames(db, 1)
        with pytest.raises(ValueError):
            store.add(db, a, "text", "s", np.array([np.nan, 1.0], np.float32))
        store.add(db, a, "text", "s", np.zeros(4, np.float32))
    with db_session() as db:
        # a zero vector has no direction: scored 0, never NaN
        assert store.search(db, "text", "s", 4, np.array([1, 0, 0, 0], np.float32)) == [(a, 0.0)]


def test_one_vector_per_frame_modality_space(store: VectorStore):
    with pytest.raises(IntegrityError), db_session() as db:
        (a,) = _frames(db, 1)
        store.add(db, a, "text", "s", np.ones(4, np.float32))
        store.add(db, a, "text", "s", np.ones(4, np.float32))
        db.flush()


def test_frame_delete_removes_vectors_in_same_transaction(store: VectorStore):
    with db_session() as db:
        ids = _frames(db, 3)
        for fid in ids:
            store.add(db, fid, "text", "s", np.ones(4, np.float32))
    # deleted, then rolled back -> the vector is still there
    with db_session() as db:
        db.execute(delete(Frame).where(Frame.id == ids[0]))
        assert store.count(db, [ids[0]]) == 0  # the cascade already applies inside the transaction
        db.rollback()
    with db_session() as db:
        assert store.count(db, ids) == 3
    # committed -> the vector is gone together with the frame
    with db_session() as db:
        db.execute(delete(Frame).where(Frame.id == ids[0]))
    with db_session() as db:
        assert store.count(db, ids) == 2
        assert {fid for fid, _ in store.search(db, "text", "s", 4, np.ones(4, np.float32))} == set(ids[1:])


def test_vectors_staged_with_a_failed_frame_are_rolled_back(api: Api):
    """index_frame writes vectors into the caller's transaction: no orphan vectors if the frame fails."""
    st = api.st
    with pytest.raises(RuntimeError), db_session() as db:
        (fid,) = _frames(db, 1)
        frame = db.get(Frame, fid)
        assert frame is not None
        written = st.services.index_frame(db, frame, np.zeros((48, 64, 3), np.uint8), "text: exit")
        assert written and _vector_count(db) == 1
        raise RuntimeError("analysis failed after embedding")
    with db_session() as db:
        assert _vector_count(db) == 0 and db.get(Frame, fid) is None


def test_session_erase_and_retention_purge_remove_vectors(api: Api):
    st = api.st
    old = datetime.now(UTC) - timedelta(days=3)
    with db_session() as db:
        erase_ids = _frames(db, 2)
        first = db.get(Frame, erase_ids[0])
        assert first is not None
        sid = first.session_id
        old_ids = _frames(db, 2, at=old)
        new_ids = _frames(db, 1)
        for fid in erase_ids + old_ids + new_ids:
            st.vectors.add(db, fid, "text", "s", np.ones(4, np.float32))
    with db_session() as db:
        rep = erase_session(db, sid, st.media, "test")
        assert rep.vectors == 2 and _vector_count(db) == 3
        assert db.get(StreamSession, sid) is None
    with db_session() as db:
        rep = purge_expired(db, st.media, 24.0)
        assert rep.frames == 2 and rep.vectors == 2
        assert set(db.scalars(select(EmbeddingRecord.frame_id))) == set(new_ids)


def test_diagnostics_report_vector_counts_per_space(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    for sc in ["exit_sign", "push_door", "sortie_secours"]:
        api.upload(dev, sid, scene_image(sc))
    d = api.c.get("/api/v1/diagnostics", headers=api.admin).json()
    vc = d["vector_consistency"]
    assert len(vc) == 1 and vc[0]["index"] == "text:hashing-trigram-256-v1"
    assert vc[0]["db"] == vc[0]["vectors"] == 3 and vc[0]["consistent"] is True
    assert d["counts"]["embeddings"] == 3
    m = api.c.get("/api/v1/models", headers=api.admin).json()
    assert m["vector_indices"] == [
        {"modality": "text", "space": "hashing-trigram-256-v1", "dim": 256, "count": 3}
    ]


def test_frame_text_filter_full_text_and_fuzzy(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    for sc in ["exit_sign", "room_204_door", "sortie_secours"]:
        api.upload(dev, sid, scene_image(sc))

    def total(**params: str) -> int:
        return int(api.c.get("/api/v1/frames", params=params, headers=api.admin).json()["total"])

    assert total(text="sortie") == 1
    assert total(text="secoura") == 1  # OCR-style misread: trigram word similarity 0.75 >= 0.6
    assert total(text="zzzz") == 0
    assert total(q="secours") == 1  # full-text over OCR text
    assert total(q="door") >= 1  # full-text over object labels
    assert total(q="nothing-like-this") == 0


def test_generated_search_document_tracks_frame_text(store: VectorStore):
    with db_session() as db:
        (a,) = _frames(db, 1)
        f = db.get(Frame, a)
        assert f is not None
        f.text_content, f.labels = "sortie de secours", "door sign"
    with db_session() as db:
        q = func.plainto_tsquery("simple", "secours door")
        assert db.scalar(select(Frame.id).where(Frame.search_tsv.op("@@")(q))) == a


def test_naive_datetimes_rejected_and_times_come_back_utc(api: Api):
    with pytest.raises(StatementError), db_session() as db:
        db.add(StreamSession(language="en", started_at=datetime(2026, 1, 1, 12, 0)))
        db.flush()
    with db_session() as db:
        s = StreamSession(language="en", started_at=datetime(2026, 1, 1, 13, 0, tzinfo=UTC))
        db.add(s)
        db.flush()
        sid = s.id
    with db_session() as db:
        db.execute(text("SET TIME ZONE 'America/New_York'"))  # the session time zone must not leak through
        row = db.get(StreamSession, sid)
        assert row is not None
        got = row.started_at
    assert got.utcoffset() == timedelta(0) and got.hour == 13


def test_migrations_create_schema_and_are_idempotent():
    url = make_url(TEST_DB_URL).set(database="wol_test_migrations").render_as_string(hide_password=False)
    admin = create_engine(
        make_url(url).set(database="postgres"), isolation_level="AUTOCOMMIT", poolclass=NullPool
    )
    with admin.connect() as c:
        c.execute(text('DROP DATABASE IF EXISTS "wol_test_migrations" WITH (FORCE)'))
    ensure_database(url)
    try:
        run_migrations(url)
        run_migrations(url)  # second run is a no-op
        eng = create_engine(url, poolclass=NullPool)
        tables = set(inspect(eng).get_table_names())
        expected = {
            "devices",
            "sessions",
            "frames",
            "ocr_spans",
            "detections",
            "embeddings",
            "queries",
            "answers",
            "answer_evidence",
            "feedback",
            "proactive_notices",
            "processing_jobs",
            "app_settings",
            "audit_log",
            "pairing_codes",
            "admin_tokens",
            "alembic_version",
        }
        assert expected <= tables
        with eng.connect() as c:
            assert {"vector", "pg_trgm"} <= set(c.scalars(text("SELECT extname FROM pg_extension")))
            types = {
                f"{t}.{col}": udt
                for t, col, udt in c.execute(
                    text(
                        "SELECT table_name, column_name, udt_name FROM information_schema.columns "
                        "WHERE table_schema = 'public'"
                    )
                ).all()
            }
            assert types["embeddings.vector"] == "vector"
            assert types["frames.provenance"] == "jsonb"
            assert types["frames.captured_at"] == "timestamptz"
            assert types["frames.search_tsv"] == "tsvector"
            idx = set(c.scalars(text("SELECT indexname FROM pg_indexes WHERE tablename = 'frames'")))
            assert {"ix_frames_search_tsv", "ix_frames_text_trgm", "ix_frames_session_time"} <= idx
        eng.dispose()
    finally:
        with admin.connect() as c:
            c.execute(text('DROP DATABASE IF EXISTS "wol_test_migrations" WITH (FORCE)'))
        admin.dispose()


def test_restart_persists_frames_and_vectors(tmp_path: Path, fresh_db: None):
    app = create_app(make_settings(tmp_path))
    with TestClient(app) as c:
        install_fakes(get_state())
        api = Api(c, {})
        _, dev = api.pair()
        sid = api.session(dev)
        api.upload(dev, sid, scene_image("exit_sign"))
        with db_session() as db:
            n = _vector_count(db)
    assert n == 1
    app2 = create_app(make_settings(tmp_path))
    with TestClient(app2) as c2:
        api2 = Api(c2, {})
        assert c2.get("/api/v1/frames", headers=api2.admin).json()["total"] == 1
        with db_session() as db:
            assert _vector_count(db) == n


# ---------------------------------------------------------------- streaming (real ffmpeg)
@pytest.fixture(scope="module")
def walk_webm(tmp_path_factory: pytest.TempPathFactory) -> bytes:
    import sys

    sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))
    from generate import write_video

    p = tmp_path_factory.mktemp("vid") / "walk.webm"
    write_video(p, ["blank_wall", "exit_sign", "room_204_door"], seconds_per_scene=3.0)
    return p.read_bytes()


def _stream(
    api: Api,
    dev_token: str,
    sid: str,
    data: bytes,
    mime: str = "video/webm;codecs=vp8",
    chunks: int = 24,
    pace: float = 0.3,
) -> dict:
    with api.c.websocket_connect("/api/v1/stream/ingest") as ws:
        ws.send_text(json.dumps({"token": dev_token, "session_id": sid, "mime": mime}))
        hello = ws.receive_json()
        assert hello["type"] == "ready", hello
        n = max(1, len(data) // chunks)
        for i in range(0, len(data), n):
            ws.send_bytes(data[i : i + n])
            time.sleep(pace)
        ws.send_text(
            json.dumps(
                {
                    "type": "ping",
                    "t": time.time() * 1000,
                    "offset_ms": 0.0,
                    "capture_ms": time.time() * 1000 - 50,
                }
            )
        )
        assert ws.receive_json()["type"] in ("pong", "ack")
        hdr = {"Authorization": f"Bearer {dev_token}"}
        assert wait_for(
            lambda: api.c.get(f"/api/v1/sessions/{sid}/stream", headers=hdr).json().get("playlist_ready"),
            timeout=10,
        )
        status = api.c.get(f"/api/v1/sessions/{sid}/stream", headers=hdr).json()
        assert wait_for(
            lambda: api.c.get(f"/api/v1/sessions/{sid}/stream", headers=hdr).json()["analysis"]["sampled"]
            > 0,
            timeout=10,
        )
        status = api.c.get(f"/api/v1/sessions/{sid}/stream", headers=hdr).json()
        playlist = api.c.get(status["playlist_url"])
        assert playlist.status_code == 200 and "#EXTM3U" in playlist.text
        seg = next(line for line in playlist.text.splitlines() if line and not line.startswith("#"))
        r = api.c.get(f"/api/v1/stream/{sid}/hls/{status['epoch']}/{seg}")
        assert r.status_code == 200 and r.content[:1] == b"\x47"  # MPEG-TS sync byte
        return status


def test_stream_ingest_to_hls_and_frames(api: Api, walk_webm: bytes):
    tok, dev = api.pair()
    sid = api.session(dev)
    status = _stream(api, tok, sid, walk_webm)
    assert status["live"] and status["pipeline"]["frames_out"] > 0
    assert status["pipeline"]["startup_s"] is not None
    # disconnect -> session interrupted, ffmpeg cleaned up, HLS kept until session end
    assert wait_for(
        lambda: api.c.get(f"/api/v1/sessions/{sid}", headers=dev).json()["status"] == "interrupted",
        timeout=15,
    )
    assert sid not in get_state().streams.live
    frames = api.c.get("/api/v1/frames", params={"session_id": sid}, headers=dev).json()
    assert 2 <= frames["total"] <= 5  # 3 scenes: selected, not every sampled frame
    texts = " ".join(f["text_content"] for f in frames["items"])
    assert "exit" in texts and "room 204" in texts
    # reconnect -> new epoch; end -> HLS files removed
    status2 = _stream(api, tok, sid, walk_webm, chunks=12, pace=0.2)
    assert status2["epoch"] == status["epoch"] + 1
    api.c.post(f"/api/v1/sessions/{sid}/end", headers=dev)
    assert not get_state().streams.session_dir(sid).exists()


def test_stream_rejects_bad_auth_mime_and_ended_session(api: Api):
    tok, dev = api.pair()
    sid = api.session(dev)
    from starlette.websockets import WebSocketDisconnect

    def closed_with(hello: dict) -> int:
        with api.c.websocket_connect("/api/v1/stream/ingest") as ws:
            ws.send_text(json.dumps(hello))
            with pytest.raises(WebSocketDisconnect) as ei:
                ws.receive_json()
            return ei.value.code

    assert closed_with({"token": "nope", "session_id": sid, "mime": "video/webm"}) == 4401
    admin_tok = api.admin["Authorization"][7:]
    assert closed_with({"token": admin_tok, "session_id": sid, "mime": "video/webm"}) == 4401
    assert closed_with({"token": tok, "session_id": sid, "mime": "video/avi"}) == 4415
    assert closed_with({"token": tok, "session_id": "0" * 32, "mime": "video/webm"}) == 4404
    api.c.post(f"/api/v1/sessions/{sid}/end", headers=dev)
    assert closed_with({"token": tok, "session_id": sid, "mime": "video/webm"}) == 4409


def test_stream_garbage_bytes_does_not_crash_server(api: Api):
    tok, dev = api.pair()
    sid = api.session(dev)
    with api.c.websocket_connect("/api/v1/stream/ingest") as ws:
        ws.send_text(json.dumps({"token": tok, "session_id": sid, "mime": "video/webm"}))
        assert ws.receive_json()["type"] == "ready"
        for _ in range(5):
            try:
                ws.send_bytes(b"\x00" * 50000)
            except Exception:
                break
            time.sleep(0.2)
    assert api.c.get("/health").status_code == 200
    assert wait_for(lambda: sid not in get_state().streams.live, timeout=15)


def test_events_websocket_auth_and_delivery(api: Api):
    from tests.conftest import scene_image

    tok, dev = api.pair()
    sid = api.session(dev)
    with api.c.websocket_connect("/api/v1/events") as ws:
        ws.send_text(json.dumps({"token": tok}))
        assert ws.receive_json()["type"] == "hello"
        ws.send_text(json.dumps({"type": "watch", "session_id": sid}))
        time.sleep(0.2)
        api.upload(dev, sid, scene_image("exit_sign"))
        ev = ws.receive_json()
        assert ev["type"] == "frame_stored" and ev["session_id"] == sid
    from starlette.websockets import WebSocketDisconnect

    with api.c.websocket_connect("/api/v1/events") as ws:
        ws.send_text(json.dumps({"token": "bad"}))
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_revoked_device_stream_is_closed(api: Api, walk_webm: bytes, monkeypatch: pytest.MonkeyPatch):
    from app.api import routes_system

    real = time.monotonic
    offset = {"v": 0.0}
    monkeypatch.setattr(routes_system.time, "monotonic", lambda: real() + offset["v"])
    tok, dev = api.pair()
    dev_id = api.c.get("/api/v1/auth/me", headers=dev).json()["device_id"]
    sid = api.session(dev)
    from starlette.websockets import WebSocketDisconnect

    with api.c.websocket_connect("/api/v1/stream/ingest") as ws:
        ws.send_text(json.dumps({"token": tok, "session_id": sid, "mime": "video/webm"}))
        assert ws.receive_json()["type"] == "ready"
        ws.send_bytes(walk_webm[:60000])
        api.c.delete(f"/api/v1/devices/{dev_id}", headers=api.admin)
        offset["v"] = 20.0  # pretend 20 s passed -> periodic re-authorisation
        ws.send_bytes(walk_webm[60000:120000])
        with pytest.raises(WebSocketDisconnect) as ei:
            for _ in range(20):
                ws.receive_json()
        assert ei.value.code == 4401
