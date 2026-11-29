"""Parking / driving questions from a blind user (real-phone finding, 2026-11-29: "Should I park here?" was
answered "No, do not park here."). The assistant reads the signs and says what they mean for someone on foot;
it never gives a driving or parking verdict."""

from __future__ import annotations

import pytest

from app.services.answering import ComposedAnswer, for_pedestrian
from app.services.retrieval.query_parser import parse_query
from tests.conftest import Api, scene_image


@pytest.mark.parametrize(
    ("q", "lang"),
    [
        ("Should I park here?", "en"),
        ("Can I park here?", "en"),
        ("Is this a parking area?", "en"),
        ("Can we drive here?", "en"),
        ("Est-ce que je peux me garer ici ?", "fr"),
        ("Le stationnement est autorisé ?", "fr"),
    ],
)
def test_parking_questions_become_sign_reading(q: str, lang: str) -> None:
    pq = parse_query(q, lang)
    assert pq.driving and pq.intent == "read_text"
    assert pq.keywords == []  # read whatever sign is in view, not a sign containing "park"


@pytest.mark.parametrize(
    ("q", "lang"),
    [
        ("Where is the park?", "en"),
        ("What does the sign say?", "en"),
        ("Où est la gare ?", "fr"),
        ("Qu'est-ce qu'il y a devant moi ?", "fr"),
    ],
)
def test_other_questions_are_not_treated_as_driving(q: str, lang: str) -> None:
    assert not parse_query(q, lang).driving


def _ans(text: str, abstained: bool = False) -> ComposedAnswer:
    return ComposedAnswer(text, "evidence", "deterministic-evidence-v1", "read_text", abstained, 0.8, [])


def test_parking_sign_is_read_with_a_pedestrian_note_and_no_verdict() -> None:
    out = for_pedestrian(_ans("The sign says: “ADMIN PARKING ONLY”."), "en")
    assert out.text.startswith("The sign says: “ADMIN PARKING ONLY”.")
    assert "cars may be moving here" in out.text
    low = out.text.lower()
    assert "do not park" not in low and "you can park" not in low
    assert "pedestrian_only" in out.reasons


def test_no_sign_in_view_says_what_the_assistant_can_do() -> None:
    out = for_pedestrian(_ans("I'm not sure. No readable text right now.", abstained=True), "en")
    assert (
        out.text
        == "I describe what the camera sees for someone on foot; I can't advise on driving or parking."
    )


def test_french_note() -> None:
    out = for_pedestrian(_ans("Le panneau indique : « STATIONNEMENT INTERDIT »."), "fr")
    assert "des voitures peuvent circuler ici" in out.text


def test_api_parking_question_reads_the_sign_in_view(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    api.upload(dev, sid, scene_image("exit_sign"))
    a = api.ask(dev, sid, "Should I park here?")
    assert a["text"].startswith("The text says: “EXIT”.")  # what is written, not a verdict
    assert "can't advise on driving or parking" in a["text"]
    assert a["intent"] == "read_text"
