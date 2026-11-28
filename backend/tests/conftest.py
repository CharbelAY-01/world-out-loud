"""Shared fixtures. Perception models are replaced by deterministic *test doubles* that look up the
ground truth of the synthetic scenes (datasets/synthetic_fixtures) by perceptual similarity. Real-model
tests live in test_ml_models.py (marker ``ml``).

Database: tests run against PostgreSQL + pgvector. ``WOL_TEST_DATABASE_URL`` selects it (default: database
``wol_test`` on the compose db, ``docker compose up -d db``); the database is created if missing and migrated
once per run, and every test that uses the app starts from empty tables (TRUNCATE ... RESTART IDENTITY)."""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))

from generate import MARKER_BOX, SCENES, Scene, marker_bgr, render  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.core.text import normalize  # noqa: E402
from app.main import create_app  # noqa: E402
from app.services.detection.engine import DetectionResult  # noqa: E402
from app.services.ocr.engine import OcrResult  # noqa: E402
from app.services.registry import ModelSlot  # noqa: E402
from app.state import AppState, get_state  # noqa: E402

ADMIN_PW = "test-admin-password"


def _default_test_db_url() -> str:
    """Database ``wol_test`` on the app's PostgreSQL server (the compose db; honours WOL_DB_PASSWORD)."""
    from sqlalchemy.engine import make_url

    return make_url(Settings().db_url).set(database="wol_test").render_as_string(hide_password=False)


TEST_DB_URL = os.environ.get("WOL_TEST_DATABASE_URL") or _default_test_db_url()
SCENE_BY_ID = {s.id: s for s in SCENES}


def scene_image(scene_id: str, seed: int = 0) -> np.ndarray:
    return render(SCENE_BY_ID[scene_id], seed=seed)


class _SceneOracle:
    """Identify which synthetic scene an image shows from its colour-coded floor marker
    (see generate.marker_bgr). Hue is compared, so darkening/compression/small pans don't matter."""

    def __init__(self) -> None:
        import cv2

        self.cv2 = cv2
        self.refs = [(s, self._hue_sat(np.uint8([[marker_bgr(s)]]))) for s in SCENES if s.degrade is None]

    def _hue_sat(self, patch: np.ndarray) -> tuple[float, float]:
        hsv = self.cv2.cvtColor(patch.astype(np.uint8), self.cv2.COLOR_BGR2HSV).reshape(-1, 3).astype(float)
        ang = hsv[:, 0] / 180.0 * 2 * np.pi
        h = (np.degrees(np.arctan2(np.sin(ang).mean(), np.cos(ang).mean())) % 360) / 2.0
        return float(h), float(hsv[:, 1].mean())

    def match(self, img: np.ndarray) -> Scene | None:
        h, w = img.shape[:2]
        x0, y0, x1, y1 = MARKER_BOX
        sx, sy = w / 1280.0, h / 720.0
        cx, cy, hw, hh = (x0 + x1) / 2 * sx, (y0 + y1) / 2 * sy, 20 * sx, 14 * sy  # central part only (pans)
        patch = img[int(cy - hh) : int(cy + hh), int(cx - hw) : int(cx + hw)]
        if patch.size == 0:
            return None
        hue, sat = self._hue_sat(patch)
        if sat < 60:  # no marker visible (e.g. a real photo)
            return None

        def dist(ref: tuple[float, float]) -> float:
            dh = min(abs(hue - ref[0]), 180 - abs(hue - ref[0]))
            return dh + abs(sat - ref[1]) / 20.0

        best = min(self.refs, key=lambda r: dist(r[1]))
        return best[0] if dist(best[1]) < 10 else None


ORACLE: _SceneOracle | None = None


def oracle() -> _SceneOracle:
    global ORACLE
    if ORACLE is None:
        ORACLE = _SceneOracle()
    return ORACLE


class FakeOcr:
    """Test double: returns the scene's ground-truth text (as a real OCR engine would on clean input)."""

    model_id = "fake-ocr(ground-truth)"

    def __init__(self) -> None:
        self.override: list[tuple[str, float]] | None = None  # force output for one call

    def read(self, bgr: np.ndarray) -> list[OcrResult]:
        if self.override is not None:
            items, self.override = self.override, None
            return [
                OcrResult(t, normalize(t), c, [0.3, 0.2 + 0.1 * i, 0.7, 0.28 + 0.1 * i], "en")
                for i, (t, c) in enumerate(items)
            ]
        sc = oracle().match(bgr)
        if sc is None:
            return []
        return [
            OcrResult(t, normalize(t), 0.95, [0.3, 0.2 + 0.1 * i, 0.7, 0.28 + 0.1 * i], sc.language)
            for i, t in enumerate(sc.texts)
        ]


class FakeDetector:
    model_id = "fake-detector(ground-truth)"

    def __init__(self) -> None:
        self.override: list[tuple[str, float, list[float]]] | None = None

    def detect(self, bgr: np.ndarray) -> list[DetectionResult]:
        if self.override is not None:
            items, self.override = self.override, None
            return [DetectionResult(lbl, sc, box, self.model_id) for lbl, sc, box in items]
        sc = oracle().match(bgr)
        if sc is None:
            return []
        out = []
        if sc.door:
            out.append(DetectionResult("door", 0.8, [0.37, 0.3, 0.63, 0.78], self.model_id))
        if sc.texts:
            out.append(DetectionResult("sign", 0.6, [0.3, 0.1, 0.7, 0.35], self.model_id))
        return out


@dataclass
class FakeAsrResult:
    text: str
    language: str
    language_probability: float | None
    duration_s: float
    elapsed_ms: float
    model: str


class FakeAsr:
    model_id = "fake-asr"

    def __init__(self) -> None:
        self.text = "what does the sign say"

    def transcribe(self, audio: bytes, language: str | None) -> FakeAsrResult:
        return FakeAsrResult(self.text, language or "en", None, 1.0, 5.0, self.model_id)


def make_settings(tmp: Path, **kw: Any) -> Settings:
    base: dict[str, Any] = dict(
        env="test",
        data_dir=tmp,
        admin_password=ADMIN_PW,
        secret_key="test-secret",
        ocr_backend="none",
        detector_backend="none",
        depth_backend="none",
        embedding_backend="hashing",
        asr_backend="none",
        vlm_backend="none",
        retention_sweep_seconds=3600,
        analysis_queue_size=16,
        database_url=TEST_DB_URL,
    )
    base.update(kw)
    return Settings(**base)


def install_fakes(st: AppState) -> dict[str, Any]:
    fakes = {"ocr": FakeOcr(), "detector": FakeDetector(), "asr": FakeAsr()}
    for name, fake in fakes.items():
        slot = ModelSlot(name, fake.model_id, lambda f=fake: f, "test-double")
        st.services.registry.register(slot)
        setattr(st.services, name, slot)
    return fakes


class Api:
    """Small helper around TestClient with admin + device identities."""

    def __init__(self, client: TestClient, fakes: dict[str, Any]) -> None:
        self.c = client
        self.fakes = fakes
        tok = client.post("/api/v1/auth/login", json={"password": ADMIN_PW}).json()["token"]
        self.admin = {"Authorization": f"Bearer {tok}"}

    @property
    def st(self) -> AppState:
        return get_state()

    def pair(self, name: str = "phone") -> tuple[str, dict[str, str]]:
        code = self.c.post("/api/v1/devices/pairing-codes", headers=self.admin).json()["code"]
        r = self.c.post("/api/v1/devices/pair", json={"code": code, "name": name})
        assert r.status_code == 200, r.text
        tok = r.json()["token"]
        return tok, {"Authorization": f"Bearer {tok}"}

    def session(self, dev: dict[str, str], language: str = "en", proactive: bool = False) -> str:
        r = self.c.post(
            "/api/v1/sessions",
            headers=dev,
            json={"language": language, "proactive_enabled": proactive, "consent": True},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    def upload(self, dev: dict[str, str], sid: str, img: np.ndarray) -> dict[str, Any]:
        import cv2

        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        r = self.c.post(
            f"/api/v1/sessions/{sid}/frames",
            headers=dev,
            files={"file": ("f.jpg", buf.tobytes(), "image/jpeg")},
        )
        assert r.status_code == 202, r.text
        return r.json()

    def ask(self, dev: dict[str, str], sid: str, text: str, language: str = "en") -> dict[str, Any]:
        r = self.c.post(
            "/api/v1/questions",
            headers=dev,
            json={"session_id": sid, "text": text, "language": language, "input_mode": "text"},
        )
        assert r.status_code == 200, r.text
        return r.json()

    def age_frames(self, sid: str, seconds: float) -> None:
        """Shift all of a session's frames into the past (simulates walking on)."""
        from datetime import timedelta

        from app.database.base import db_session
        from app.models.orm import Frame

        with db_session() as db:
            for f in db.query(Frame).filter(Frame.session_id == sid):
                f.captured_at = f.captured_at - timedelta(seconds=seconds)
                f.last_seen_at = f.last_seen_at - timedelta(seconds=seconds)


def ensure_database(url: str) -> None:
    """Create the database named in ``url`` if it does not exist (needs CREATEDB, as the compose user has)."""
    from sqlalchemy import create_engine, text
    from sqlalchemy.engine import make_url
    from sqlalchemy.pool import NullPool

    target = make_url(url)
    name = target.database
    assert name, "test database URL needs a database name"
    admin_engine = create_engine(
        target.set(database="postgres"), isolation_level="AUTOCOMMIT", poolclass=NullPool
    )
    try:
        with admin_engine.connect() as c:
            exists = c.scalar(text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": name})
            if not exists:
                c.execute(text(f'CREATE DATABASE "{name}"'))
    finally:
        admin_engine.dispose()


@pytest.fixture(scope="session")
def test_db_engine() -> Iterator[Any]:
    """Create + migrate the test database once per run; yields an engine used only for cleaning."""
    from sqlalchemy import create_engine
    from sqlalchemy.engine import make_url
    from sqlalchemy.pool import NullPool

    from app.main import run_migrations

    # every test TRUNCATEs all tables: never run against a real memory database by accident
    if "test" not in (make_url(TEST_DB_URL).database or ""):
        pytest.exit(
            "WOL_TEST_DATABASE_URL must name a dedicated test database (its name must contain 'test')"
        )
    ensure_database(TEST_DB_URL)
    run_migrations(TEST_DB_URL)
    eng = create_engine(TEST_DB_URL, poolclass=NullPool)
    yield eng
    eng.dispose()


@pytest.fixture
def fresh_db(test_db_engine: Any) -> None:
    """Empty every application table (schema and alembic_version stay) before the test."""
    from sqlalchemy import text

    from app.database.base import Base
    from app.models import orm  # noqa: F401  (registers tables)

    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    with test_db_engine.begin() as c:
        c.execute(text("SET LOCAL lock_timeout = '10s'"))
        c.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))


@pytest.fixture
def api(tmp_path: Path, fresh_db: None) -> Iterator[Api]:
    app = create_app(make_settings(tmp_path))
    with TestClient(app) as client:
        fakes = install_fakes(get_state())
        yield Api(client, fakes)


def wait_for(pred: Any, timeout: float = 10.0, interval: float = 0.1) -> bool:
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(interval)
    return False
