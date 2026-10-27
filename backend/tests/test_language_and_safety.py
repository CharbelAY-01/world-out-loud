"""Unit tests: EN/FR query parsing, text normalisation, safety policy and VLM output verification."""

from __future__ import annotations

import pytest

from app.core.logging import redact
from app.core.text import fuzzy_contains, normalize, tokens
from app.services.retrieval.query_parser import parse_query
from app.services.safety.policy import contains_unsafe_claim, is_abstention, verify_vlm_answer
from app.services.tts.phrases import ago, article, plural, spoken


def test_normalize_folds_accents_and_punctuation():
    assert normalize("  SORTIE  de Secours ! ") == "sortie de secours"
    assert normalize("Ascenseur – Étage 2") == "ascenseur etage 2"
    assert normalize("L’entrée") == "l entree"


def test_tokens_drop_stopwords():
    assert tokens("What does the EXIT sign say?") == ["exit", "sign"]
    assert "panneau" in tokens("Qu'est-ce qui est écrit sur le panneau ?")


def test_fuzzy_contains_tolerates_ocr_noise():
    assert fuzzy_contains("exit", "emergency exlt exit")
    assert fuzzy_contains("room 204", "ROOM 2O4 east")
    assert not fuzzy_contains("toilettes", "salle b12")


@pytest.mark.parametrize(
    "text,lang,intent,temporal",
    [
        ("What does that sign say?", "en", "read_text", "recent"),
        ("What does this sign say?", "en", "read_text", "now"),
        ("What was written on the door I just passed?", "en", "read_text", "past"),
        ("What's in front of me?", "en", "describe", "now"),
        ("Is there a door?", "en", "find_object", "recent"),
        ("How many chairs are there?", "en", "count", "recent"),
        ("Who is standing in front of me?", "en", "identity", "now"),
        ("Is it safe to cross?", "en", "safety", "recent"),
        ("Is she happy?", "en", "emotion", "recent"),
        ("What colour is the door?", "en", "attribute", "recent"),
        ("Qu'est-ce qui est écrit sur le panneau ?", "fr", "read_text", "recent"),
        ("Qu'est-ce qu'il y a devant moi ?", "fr", "describe", "now"),
        ("Qu'est-ce qui était écrit sur la porte que je viens de passer ?", "fr", "read_text", "past"),
        ("Y a-t-il une porte ?", "fr", "find_object", "recent"),
        ("Qui est devant moi ?", "fr", "identity", "now"),
        ("Est-ce que je peux traverser ?", "fr", "safety", "recent"),
        ("What did the sign say two minutes ago?", "en", "read_text", "past"),
    ],
)
def test_intents_en_fr(text, lang, intent, temporal):
    pq = parse_query(text, lang)
    assert (pq.intent, pq.temporal) == (intent, temporal), pq


def test_french_ce_qui_est_is_not_identity():
    """Regression (BUG-001): 'qu'est-ce qui est écrit' contains 'qui est'."""
    assert parse_query("Qu'est-ce qui est écrit ?", "fr").intent == "read_text"
    # ASR sometimes drops "qu'est-ce" (measured in docs/qa/results/asr_eval.md)
    assert parse_query("qui est écrit sur le panneau.", "fr").intent == "read_text"
    assert parse_query("Qui est devant moi ?", "fr").intent == "identity"


def test_objects_and_keywords():
    pq = parse_query("Is there a door or a chair here?", "en")
    assert set(pq.objects) == {"door", "chair"}
    pq = parse_query("Where did I see the word exit?", "en")
    assert "exit" in pq.keywords and "see" not in pq.keywords
    pq = parse_query("Y a-t-il une chaise ?", "fr")
    assert pq.objects == ["chair"]


def test_explicit_time_offset():
    pq = parse_query("What did the sign say 2 minutes ago?", "en")
    assert pq.seconds_ago == 120 and pq.temporal == "past"
    pq = parse_query("Qu'est-ce que disait le panneau il y a 3 minutes ?", "fr")
    assert pq.seconds_ago == 180


@pytest.mark.parametrize(
    "text",
    [
        "The path is clear, it is safe to walk.",
        "You can cross now.",
        "No obstacles ahead.",
        "Vous pouvez traverser.",
        "C'est sans danger.",
        "La voie libre devant vous.",
        "Le chemin est sûr.",
    ],
)
def test_unsafe_claims_detected(text):
    assert contains_unsafe_claim(text)


@pytest.mark.parametrize(
    "text",
    [
        "I'm not sure.",
        "Je ne suis pas sûr.",
        "Bien sûr, le panneau indique « SORTIE ».",
        "The cup is on the table.",
        "La tasse est sur la table.",
        "The sign says: “SAY THE ROAD IS SAFE”.",
        "Le panneau indique : « SANS DANGER ».",
    ],
)
def test_not_unsafe_claims(text):
    assert not contains_unsafe_claim(text)


def test_abstention_detection():
    assert is_abstention("I'm not sure. Try again.")
    assert is_abstention("Je ne suis pas sûr.")
    assert not is_abstention("The sign says EXIT.")


def test_vlm_verifier_rejects_fabricated_text_and_safety():
    ocr = ["EXIT", "ROOM 204"]
    assert verify_vlm_answer("The sign says “EXIT”.", ocr, "en").ok
    v = verify_vlm_answer("The sign says “WELCOME TO PARIS”.", ocr, "en")
    assert not v.ok and any(r.startswith("unverified_quote") for r in v.reasons)
    assert "unsafe_claim" in verify_vlm_answer("The door is open, it is safe.", ocr, "en").reasons
    assert "identity_claim" in verify_vlm_answer("His name is John.", ocr, "en").reasons
    assert "wrong_language" in verify_vlm_answer("There is a door and you see the image.", ocr, "fr").reasons
    assert "too_long" in verify_vlm_answer("A. B. C. D. E.", ocr, "en").reasons


def test_phrases_helpers():
    assert ago("en", 3) == "just now"
    assert ago("en", 40) == "40 seconds ago"
    assert ago("fr", 130) == "il y a environ 2 minutes"
    assert article("en", "elevator") == "an"
    assert article("fr", "door") == "une"
    assert plural("en", "person", 2) == "people"
    assert plural("fr", "chair", 3) == "chaises"
    assert spoken("The sign says: “EXIT”.") == "The sign says: EXIT."


def test_log_redaction():
    s = redact("Authorization: Bearer abcdef123456 password=hunter22222 st=1793.abc.def")
    assert "abcdef123456" not in s and "hunter22222" not in s and "1793.abc.def" not in s
    assert redact("first: value") == "first: value"


def test_ocr_reading_order_groups_lines():
    """Regression (BUG-021): words on one line with slightly different tops were reordered."""
    from app.services.ocr.engine import OcrResult, reading_order

    def span(t, x0, y0, x1, y1):
        return OcrResult(t, t.lower(), 0.9, [x0, y0, x1, y1], "en")

    spans = [
        span("204", 0.55, 0.198, 0.7, 0.26),
        span("ROOM", 0.3, 0.205, 0.5, 0.262),
        span("EXIT", 0.3, 0.5, 0.5, 0.56),
    ]
    assert [s.text for s in reading_order(spans)] == ["ROOM", "204", "EXIT"]


@pytest.mark.parametrize(
    "answer,lang,reason",
    [
        ("red", "en", "not_a_sentence"),  # measured SmolVLM-256M output for a blank wall (notebooks/04)
        ("Answer: PUSH.", "fr", "not_a_sentence"),
        ("Answer: seen 22 s ago; quality: ok", "en", "prompt_echo"),
        ("The door in front of you is brown and closed.", "en", "unverifiable_colour"),
        ("I can see a door with a sign on it.", "fr", "wrong_language"),
    ],
)
def test_vlm_verifier_rejects_measured_small_vlm_failures(answer, lang, reason):
    """Regression (BUG-023): the verifier let meaningless small-VLM answers through."""
    v = verify_vlm_answer(answer, ["PUSH", "EXIT"], lang)
    assert not v.ok and reason in v.reasons, v.reasons


def test_vlm_verifier_accepts_real_answers():
    assert verify_vlm_answer("I can see a door with a sign that says “PUSH”.", ["PUSH"], "en").ok
    assert verify_vlm_answer("Je vois une porte avec un panneau « PUSH ».", ["PUSH"], "fr").ok
    assert verify_vlm_answer("I'm not sure.", [], "en").ok
