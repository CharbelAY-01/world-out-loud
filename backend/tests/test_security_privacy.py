"""Integration tests: authentication, pairing, session isolation, media tokens, input validation,
retention/erasure consistency (files + rows + vectors), proactive notices."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta

import numpy as np
from sqlalchemy import func, select

from app.auth.security import hash_password, sign_media, verify_media, verify_password
from app.database.base import db_session
from app.models.orm import EmbeddingRecord, Frame, OcrSpan, Query
from app.services.retention.service import purge_expired
from app.services.safety.proactive import ProactiveConfig, ProactiveEngine
from tests.conftest import Api, scene_image


def test_password_hash_roundtrip():
    h = hash_password("s3cret")
    assert verify_password("s3cret", h) and not verify_password("nope", h)
    assert "s3cret" not in h


def test_media_token_scope_and_expiry():
    tok = sign_media("k", "session:abc", 60)
    assert verify_media("k", tok) == "session:abc"
    assert verify_media("other-key", tok) is None
    assert verify_media("k", tok, now=time.time() + 120) is None
    tampered = tok.replace(tok.split(".")[2], "c2Vzc2lvbjp4eXo")  # scope -> session:xyz
    assert verify_media("k", tampered) is None


def test_login_and_protected_routes(api: Api):
    assert api.c.post("/api/v1/auth/login", json={"password": "wrong"}).status_code == 401
    assert api.c.get("/api/v1/sessions").status_code == 401
    assert api.c.get("/api/v1/diagnostics", headers={"Authorization": "Bearer garbage"}).status_code == 401
    assert api.c.get("/api/v1/diagnostics", headers=api.admin).status_code == 200
    assert api.c.get("/health").status_code == 200


def test_login_rate_limited(api: Api):
    codes = [api.c.post("/api/v1/auth/login", json={"password": "x"}).status_code for _ in range(10)]
    assert 429 in codes


def test_pairing_code_is_one_time_and_device_is_not_admin(api: Api):
    code = api.c.post("/api/v1/devices/pairing-codes", headers=api.admin).json()["code"]
    assert api.c.post("/api/v1/devices/pair", json={"code": code, "name": "a"}).status_code == 200
    assert api.c.post("/api/v1/devices/pair", json={"code": code, "name": "b"}).status_code == 400
    assert api.c.post("/api/v1/devices/pair", json={"code": "12ab56", "name": "b"}).status_code == 422
    _, dev = api.pair()
    assert api.c.get("/api/v1/diagnostics", headers=dev).status_code == 403
    assert api.c.post("/api/v1/devices/pairing-codes", headers=dev).status_code == 403


def test_revoked_device_loses_access(api: Api):
    _, dev = api.pair()
    dev_id = api.c.get("/api/v1/auth/me", headers=dev).json()["device_id"]
    assert api.c.delete(f"/api/v1/devices/{dev_id}", headers=api.admin).status_code == 204
    assert api.c.get("/api/v1/sessions", headers=dev).status_code == 401


def test_consent_required(api: Api):
    _, dev = api.pair()
    r = api.c.post("/api/v1/sessions", headers=dev, json={"language": "en", "consent": False})
    assert r.status_code == 400


def test_session_isolation_between_devices(api: Api):
    _, dev_a = api.pair("a")
    _, dev_b = api.pair("b")
    sid_a = api.session(dev_a)
    api.upload(dev_a, sid_a, scene_image("exit_sign"))
    assert api.c.get(f"/api/v1/sessions/{sid_a}", headers=dev_b).status_code == 404
    assert api.c.get("/api/v1/frames", headers=dev_b).json()["total"] == 0
    assert api.c.delete(f"/api/v1/sessions/{sid_a}", headers=dev_b).status_code == 404
    r = api.c.post(
        "/api/v1/questions", headers=dev_b, json={"session_id": sid_a, "text": "sign?", "language": "en"}
    )
    assert r.status_code == 404
    fid = api.c.get("/api/v1/frames", headers=dev_a).json()["items"][0]["id"]
    assert api.c.get(f"/api/v1/frames/{fid}", headers=dev_b).status_code == 404
    assert api.c.get("/api/v1/sessions", headers=dev_b).json() == []


def test_media_requires_valid_scoped_token(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    sid2 = api.session(dev)
    api.upload(dev, sid, scene_image("exit_sign"))
    f = api.c.get("/api/v1/frames", params={"session_id": sid}, headers=dev).json()["items"][0]
    assert api.c.get(f["image_url"]).status_code == 200
    assert api.c.get(f"/api/v1/frames/{f['id']}/image").status_code == 403
    other = sign_media("test-secret", f"session:{sid2}", 60)
    assert api.c.get(f"/api/v1/frames/{f['id']}/image?st={other}").status_code == 403
    assert api.c.get(f"/api/v1/stream/{sid}/hls/1/index.m3u8").status_code == 403
    good = sign_media("test-secret", f"session:{sid}", 60)
    # path traversal from the HLS epoch dir (data/hls/<sid>/e1/) towards a real secret in the data dir
    secret = api.st.settings.data_dir / "SECRET_KEY.txt"
    assert secret.is_file()
    r = api.c.get(f"/api/v1/stream/{sid}/hls/1/..%2F..%2F..%2FSECRET_KEY.txt?st={good}")
    assert r.status_code == 404 and secret.read_text("utf-8").strip() not in r.text
    assert api.c.get(f"/api/v1/stream/{sid}/hls/1/evil.sh?st={good}").status_code == 404


def test_upload_validation(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    r = api.c.post(
        f"/api/v1/sessions/{sid}/frames", headers=dev, files={"file": ("x.jpg", b"notanimage", "image/jpeg")}
    )
    assert r.status_code == 422
    r = api.c.post(
        f"/api/v1/sessions/{sid}/frames", headers=dev, files={"file": ("x.gif", b"GIF89a", "image/gif")}
    )
    assert r.status_code == 415
    big = b"\xff\xd8" + b"0" * (9 * 1024 * 1024)
    r = api.c.post(
        f"/api/v1/sessions/{sid}/frames", headers=dev, files={"file": ("x.jpg", big, "image/jpeg")}
    )
    assert r.status_code == 413


def test_frames_listing_requires_tz_and_paginates(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    for sc in ["exit_sign", "push_door", "sortie_secours"]:
        api.age_frames(sid, 10)
        api.upload(dev, sid, scene_image(sc))
    r = api.c.get("/api/v1/frames", params={"start": "2026-01-01T00:00:00"}, headers=api.admin)
    assert r.status_code == 422
    p1 = api.c.get("/api/v1/frames", params={"session_id": sid, "limit": 2}, headers=api.admin).json()
    assert len(p1["items"]) == 2 and p1["next_cursor"] and p1["total"] == 3
    p2 = api.c.get(
        "/api/v1/frames",
        params={"session_id": sid, "limit": 2, "cursor": p1["next_cursor"]},
        headers=api.admin,
    ).json()
    assert len(p2["items"]) == 1 and p2["next_cursor"] is None
    ids = {i["id"] for i in p1["items"]} | {i["id"] for i in p2["items"]}
    assert len(ids) == 3


def _counts(sid: str) -> tuple[int, int, int]:
    with db_session() as db:
        frames = db.scalar(select(func.count()).select_from(Frame).where(Frame.session_id == sid))
        vecs = db.scalar(
            select(func.count()).select_from(EmbeddingRecord).join(Frame).where(Frame.session_id == sid)
        )
        qs = db.scalar(select(func.count()).select_from(Query).where(Query.session_id == sid))
    return frames or 0, vecs or 0, qs or 0


def _all_vector_frame_ids() -> set[str]:
    with db_session() as db:
        return set(db.scalars(select(EmbeddingRecord.frame_id)))


def test_erase_session_removes_media_rows_and_vectors(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    keep = api.session(dev)
    for sc in ["exit_sign", "push_door"]:
        api.upload(dev, sid, scene_image(sc))
    api.upload(dev, keep, scene_image("sortie_secours"))
    api.ask(dev, sid, "What does the sign say?")
    st = api.st
    with db_session() as db:
        before_total = db.scalar(select(func.count()).select_from(EmbeddingRecord)) or 0
        keep_frames = set(db.scalars(select(Frame.id).where(Frame.session_id == keep)))
    files = list((st.settings.media_dir / sid).glob("*.jpg"))
    assert files and _counts(sid)[0] == 2
    rep = api.c.delete(f"/api/v1/sessions/{sid}", headers=dev).json()
    assert rep["frames"] == 2 and rep["vectors"] >= 2 and rep["queries"] == 1
    assert _counts(sid) == (0, 0, 0)
    assert not (st.settings.media_dir / sid).exists()
    with db_session() as db:
        after_total = db.scalar(select(func.count()).select_from(EmbeddingRecord)) or 0
        assert after_total == before_total - rep["vectors"]  # only this session's vectors removed
        assert db.scalar(select(func.count()).select_from(OcrSpan)) == 1  # the other session's span
    assert _all_vector_frame_ids() == keep_frames
    # erased memory can no longer be retrieved
    assert api.c.get(f"/api/v1/sessions/{sid}", headers=dev).status_code == 404
    hits = api.c.post("/api/v1/search", headers=api.admin, json={"query": "push", "language": "en"}).json()[
        "hits"
    ]
    assert all(h["frame"]["session_id"] != sid for h in hits)


def test_delete_single_frame(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    api.upload(dev, sid, scene_image("exit_sign"))
    fid = api.c.get("/api/v1/frames", headers=dev).json()["items"][0]["id"]
    rep = api.c.delete(f"/api/v1/frames/{fid}", headers=dev).json()
    assert rep["frames"] == 1 and rep["files"] >= 1
    assert api.c.get(f"/api/v1/frames/{fid}", headers=dev).status_code == 404


def test_retention_purge_expired(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    api.upload(dev, sid, scene_image("exit_sign"))
    api.age_frames(sid, 3 * 3600)
    api.upload(dev, sid, scene_image("push_door"))
    r = api.c.put("/api/v1/settings/retention", headers=api.admin, json={"retention_hours": 1})
    assert r.status_code == 200 and r.json()["retention_hours"] == 1
    assert (
        api.c.put("/api/v1/settings/retention", headers=api.admin, json={"retention_hours": 0}).status_code
        == 422
    )
    assert (
        api.c.put("/api/v1/settings/retention", headers=dev, json={"retention_hours": 5}).status_code == 403
    )
    with db_session() as db:
        old_frame = db.scalars(
            select(Frame.id).where(Frame.session_id == sid).order_by(Frame.captured_at)
        ).first()
    assert old_frame in _all_vector_frame_ids()
    rep = api.c.post("/api/v1/retention/purge", headers=api.admin).json()
    assert rep["frames"] == 1 and rep["vectors"] >= 1
    frames, vecs, _ = _counts(sid)
    assert frames == 1 and vecs >= 1
    assert old_frame not in _all_vector_frame_ids()  # the expired frame's vectors went with it


def test_purge_is_idempotent_and_handles_empty(api: Api):
    st = api.st
    with db_session() as db:
        r1 = purge_expired(db, st.media, 1.0, now=datetime.now(UTC) + timedelta(days=2))
        r2 = purge_expired(db, st.media, 1.0, now=datetime.now(UTC) + timedelta(days=2))
    assert r1.frames == 0 and r2.frames == 0


# ---------------------------------------------------------------- proactive bonus
def test_proactive_engine_threshold_cooldown_dedup():
    eng = ProactiveEngine(ProactiveConfig(cooldown_s=45, global_min_interval_s=12, door_threshold=0.25))
    door = [("door", 0.8, [0.3, 0.2, 0.7, 0.9])]
    n = eng.evaluate("s", "en", 0.0, door, [], [])
    assert n and n.kind == "door"
    assert "may be visible" in n.text and "can't tell if it is open or closed" in n.text
    assert "safe" not in n.text.lower()
    assert eng.evaluate("s", "en", 5.0, door, [], []) is None  # global interval
    assert eng.evaluate("s", "en", 20.0, door, [], []) is None  # per-key cooldown
    assert eng.evaluate("s", "en", 50.0, door, [], []) is not None
    assert eng.evaluate("t", "en", 0.0, [("door", 0.1, [0.3, 0.2, 0.7, 0.9])], [], []) is None  # low score
    assert eng.evaluate("u", "en", 0.0, [("door", 0.9, [0.5, 0.5, 0.55, 0.55])], [], []) is None  # tiny box
    t1 = eng.evaluate("v", "en", 0.0, [], [("EXIT", 0.9)], [])
    assert t1 and t1.text == "New readable text appeared: “EXIT”."
    assert eng.evaluate("v", "en", 100.0, [], [("EXIT", 0.9)], []) is None  # same text not repeated
    assert eng.evaluate("w", "en", 0.0, [], [("EXIT", 0.3)], []) is None  # low OCR confidence
    assert eng.evaluate("x", "en", 0.0, [], [("EXIT", 0.9)], ["blurry"]) is None
    fr = eng.evaluate("y", "fr", 0.0, door, [], [])
    assert fr and "porte" in fr.text and "ouverte ou fermée" in fr.text


def test_proactive_off_by_default_and_on_when_opted_in(api: Api):
    _, dev = api.pair()
    off = api.session(dev)
    api.upload(dev, off, scene_image("room_204_door"))
    on = api.session(dev, proactive=True)
    api.upload(dev, on, scene_image("room_204_door"))
    diag = api.c.get("/api/v1/diagnostics", headers=api.admin).json()
    assert diag["counts"]["notices"] == 1
    from app.models.orm import ProactiveNotice

    with db_session() as db:
        n = db.scalars(select(ProactiveNotice)).one()
        assert n.session_id == on and n.kind == "door"
    # turning it off stops notices
    api.c.patch(f"/api/v1/sessions/{on}", headers=dev, json={"proactive_enabled": False})
    api.upload(dev, on, scene_image("push_door"))
    assert api.c.get("/api/v1/diagnostics", headers=api.admin).json()["counts"]["notices"] == 1


def test_corrupt_numpy_input_never_crashes_selector():
    from app.services.frame_selection.selector import FrameSelector

    sel = FrameSelector()
    for img in (np.zeros((20, 20, 3), np.uint8), np.full((720, 1280, 3), 255, np.uint8)):
        assert sel.evaluate(img).action in ("keep", "reject", "refresh")


def test_notices_endpoint_and_label_list(api: Api):
    _, dev = api.pair()
    sid = api.session(dev, proactive=True)
    api.upload(dev, sid, scene_image("room_204_door"))
    notes = api.c.get(f"/api/v1/sessions/{sid}/notices", headers=dev).json()
    assert len(notes) == 1 and notes[0]["kind"] == "door"
    _, other = api.pair("other")
    assert api.c.get(f"/api/v1/sessions/{sid}/notices", headers=other).status_code == 404
    f = api.c.get("/api/v1/frames", params={"session_id": sid}, headers=dev).json()["items"][0]
    assert f["label_list"] == ["door", "sign"]


def test_device_can_unpair_itself(api: Api):
    _, dev = api.pair()
    assert api.c.delete("/api/v1/devices/me", headers=api.admin).status_code == 403
    assert api.c.delete("/api/v1/devices/me", headers=dev).status_code == 204
    assert api.c.get("/api/v1/sessions", headers=dev).status_code == 401
