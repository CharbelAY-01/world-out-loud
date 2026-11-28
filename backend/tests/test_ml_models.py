"""Real-model tests (opt-in: ``pytest -m ml``). Need the ``ml`` extra and downloaded weights
(scripts/download_models.py). Excluded from default CI so CI stays free and deterministic."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

import pytest

from tests.conftest import ROOT, scene_image

pytestmark = pytest.mark.ml


@pytest.fixture(autouse=True)
def _offline_weights(monkeypatch: pytest.MonkeyPatch) -> None:
    """Real-model tests use the already downloaded weights only. Scoped to THIS module's tests: setting it at
    import time leaked into the whole run, so on a fresh machine the YuNet face detector could not download
    and the privacy tests fell back to Haar (CI, 2026-11-26)."""
    monkeypatch.setenv("HF_HUB_OFFLINE", os.environ.get("HF_HUB_OFFLINE", "1"))


@pytest.fixture(scope="module")
def ai():
    from app.core.config import Settings
    from app.services.container import AIServices
    from app.services.embeddings.vector_store import VectorStore

    s = Settings(data_dir=Path(tempfile.mkdtemp()))
    return AIServices(s, VectorStore())  # no DB needed: these tests do not store embeddings


@pytest.mark.parametrize(
    "scene,expected",
    [
        ("exit_sign", "exit"),
        ("sortie_secours", "sortie de secours"),
        ("room_204_door", "room 204"),
        ("toilettes", "toilettes"),
    ],
)
def test_easyocr_reads_signs(ai, scene, expected):
    res, model = ai.run_ocr(scene_image(scene))
    assert expected in " ".join(r.normalized for r in res)
    assert all(0 <= v <= 1 for r in res for v in r.bbox)


def test_detector_finds_door_and_no_person_identity(ai):
    dets, _ = ai.run_detection(scene_image("room_204_door"))
    assert any(d.label == "door" for d in dets)
    assert all(d.label != "face" for d in dets)


def test_text_embeddings_multilingual(ai):
    emb = ai.active_text_embedder()
    assert emb.space.endswith("paraphrase-multilingual-MiniLM-L12-v2")
    v = emb.encode(["text: emergency exit", "text: sortie de secours", "text: toilets"])
    assert v[0] @ v[1] > v[0] @ v[2]  # EN and FR phrases share a space


def test_clip_spaces(ai):
    clip = ai.clip.get()
    img = clip.encode_images([scene_image("room_204_door")])
    txt = clip.encode_texts(["a photo of a door", "a photo of a cat"])
    assert img.shape[1] == txt.shape[1] == 512
    assert (img @ txt.T)[0, 0] > (img @ txt.T)[0, 1]


def test_whisper_transcribes_en_and_fr(ai):
    fx = ROOT / "datasets" / "speech_fixtures"
    if not (fx / "manifest.json").exists():
        pytest.fail("run scripts/make_speech_fixtures.py first (speech fixtures missing)")
    manifest = json.loads((fx / "manifest.json").read_text("utf-8"))
    asr = ai.asr.get()
    for key in ("en_sign_v0.wav", "fr_sign_v0.wav"):
        item = next(m for m in manifest if m["file"] == key)
        tr = asr.transcribe((fx / key).read_bytes(), item["language"])
        assert "panneau" in tr.text.lower() or "sign" in tr.text.lower(), tr.text
