"""Integration tests: FAISS index consistency (add/remove/rebuild/reconcile/mismatch), migrations,
and the real streaming path (synthetic WebM over the ingest WebSocket -> ffmpeg -> HLS + frames)."""

from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect

from app.database.base import db_session
from app.main import create_app, run_migrations
from app.models.orm import EmbeddingRecord
from app.services.embeddings.embedders import HashingTextEmbedder
from app.services.embeddings.vector_store import VectorIndex, VectorStore
from app.state import get_state
from tests.conftest import ROOT, Api, install_fakes, make_settings, wait_for


def test_hashing_embedder_is_deterministic_and_normalised():
    e = HashingTextEmbedder()
    a, b = e.encode(["text: exit"]), e.encode(["text: exit"])
    assert np.allclose(a, b) and abs(np.linalg.norm(a[0]) - 1) < 1e-5
    sims = e.encode(["text: exit door", "text: exit", "text: toilettes"])
    assert sims[0] @ sims[1] > sims[0] @ sims[2]


def test_vector_index_add_search_remove_persist(tmp_path: Path):
    idx = VectorIndex(tmp_path, "text", "space-a", 4)
    v = np.eye(4, dtype=np.float32)
    idx.add([10, 11, 12], v[:3])
    assert idx.search(v[1], 2)[0][0] == 11
    assert idx.remove([11]) == 1 and idx.ids() == {10, 12}
    idx.save()
    again = VectorIndex(tmp_path, "text", "space-a", 4)
    assert again.ids() == {10, 12}
    with pytest.raises(ValueError):
        idx.add([13], np.ones((1, 5), np.float32))


def test_index_with_other_space_is_ignored(tmp_path: Path):
    a = VectorIndex(tmp_path, "text", "space-a", 4)
    a.add([1], np.ones((1, 4), np.float32))
    a.save()
    (tmp_path / "text__space-a.json").write_text(json.dumps({"space": "space-b", "dim": 4}))
    assert VectorIndex(tmp_path, "text", "space-a", 4).count == 0


def test_corrupt_index_file_recovers(tmp_path: Path):
    a = VectorIndex(tmp_path, "text", "s", 4)
    a.add([1], np.ones((1, 4), np.float32))
    a.save()
    a.path.write_bytes(b"garbage")
    assert VectorIndex(tmp_path, "text", "s", 4).count == 0


def test_store_rejects_dimension_mismatch(tmp_path: Path):
    st = VectorStore(tmp_path)
    st.get("text", "s", 4)
    with pytest.raises(ValueError):
        st.get("text", "s", 8)


def test_reconcile_rebuilds_from_db_after_crash(api: Api):
    from tests.conftest import scene_image

    _, dev = api.pair()
    sid = api.session(dev)
    for sc in ["exit_sign", "push_door", "sortie_secours"]:
        api.upload(dev, sid, scene_image(sc))
    st = get_state()
    idx = next(iter(st.vectors.indices.values()))
    idx.remove(list(idx.ids())[:2])  # simulate a crash between DB commit and FAISS write
    with db_session() as db:
        rep = idx.reconcile(db)
        assert rep["was_consistent"] is False
        db_ids = set(db.query(EmbeddingRecord.vector_id).filter(EmbeddingRecord.space == idx.space).all())
    assert idx.count == 3 and {i for (i,) in db_ids} == idx.ids()


def test_faiss_matches_numpy_bruteforce():
    """ADR-007: with torch present on Windows (two OpenMP runtimes), FAISS must stay numerically correct."""
    try:
        import torch

        torch.ones(300, 300) @ torch.ones(300, 300)
    except ImportError:
        pass
    import faiss

    rng = np.random.default_rng(0)
    x = rng.random((2000, 64), dtype=np.float32)
    x /= np.linalg.norm(x, axis=1, keepdims=True)
    index = faiss.IndexIDMap2(faiss.IndexFlatIP(64))
    index.add_with_ids(x, np.arange(2000, dtype=np.int64))
    _, got = index.search(x[:40], 5)
    ref = np.argsort(-(x[:40] @ x.T), axis=1)[:, :5]
    assert (got == ref).all()


def test_migrations_create_schema_and_are_idempotent(tmp_path: Path):
    url = f"sqlite:///{(tmp_path / 'm.sqlite3').as_posix()}"
    run_migrations(url)
    run_migrations(url)  # second run is a no-op
    tables = set(inspect(create_engine(url)).get_table_names())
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


def test_restart_persists_frames_and_vectors(tmp_path: Path):
    from tests.conftest import scene_image

    app = create_app(make_settings(tmp_path))
    with TestClient(app) as c:
        install_fakes(get_state())
        api = Api(c, {})
        _, dev = api.pair()
        sid = api.session(dev)
        api.upload(dev, sid, scene_image("exit_sign"))
        n = next(iter(get_state().vectors.indices.values())).count
    app2 = create_app(make_settings(tmp_path))
    with TestClient(app2) as c2:
        api2 = Api(c2, {})
        assert c2.get("/api/v1/frames", headers=api2.admin).json()["total"] == 1
        idx = next(iter(get_state().vectors.indices.values()))
        assert idx.count == n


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
