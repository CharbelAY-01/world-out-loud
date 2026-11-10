"""Answer safety policy: no "safe" claims, no navigation guarantees, no identity; groundedness checks.

Text inside quotation marks that came from OCR is *reported*, not asserted; it is excluded from the
unsafe-claim scan so that reading a sign aloud (even a sign that says "safe") stays possible, while the
assistant's own words can never claim safety.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.core.text import fuzzy_contains, normalize

_QUOTED = re.compile(r"[“\"«‹](.*?)[”\"»›]", re.DOTALL)

_UNSAFE_EN = re.compile(
    r"\b(safe|safely|safety is|all clear|clear path|path is clear|way is clear|it'?s clear|you can (cross|walk|go|"
    r"proceed|move|pass|continue|keep (going|walking)|step)|go ahead|no obstacles?|nothing in (your|the) way|"
    # live test 2026-11-10: "You can move. There are no objects directly in your path."
    r"no (objects?|things?|items?)( \w+)? in (your|the) (path|way)|nothing (is )?(blocking|in front of) you|"
    r"(your|the) (path|way) (is |looks )?(free|open|unobstructed)|unobstructed|won'?t hit|will not hit|"
    r"free of obstacles|guaranteed?)\b",
    re.IGNORECASE,
)
_UNSAFE_FR = re.compile(
    # only the accented "sûr" (unaccented "sur" means "on"); "pas sûr" / "bien sûr" are not claims
    r"(?<!pas )(?<!bien )\b(sûre?s?|sans danger|en s[ée]curit[ée]|s[ée]curis[ée]e?|vous pouvez (traverser|"
    r"avancer|passer|marcher|bouger|continuer)|allez-y|aucun obstacle|aucun objet (sur|devant)|rien ne (bloque|vous "
    r"bloque)|voie libre|chemin (est )?libre|garanti[e]?)\b",
    re.IGNORECASE,
)
_ABSTAIN = re.compile(r"(i'?m not sure|i am not sure|not certain|je ne suis pas s[uû]re?|pas certain)", re.I)
_PROMPT_ECHO = re.compile(r"(seen \d+ ?s ago|quality:|objects:|<ocr>|evidence|image \d+:)", re.I)
_ANSWER_PREFIX = re.compile(r"^\s*(answer|réponse|reponse)\s*:\s*", re.I)
_WORD = re.compile(r"[^\W\d_]+", re.UNICODE)
_COLOUR = re.compile(
    r"\b(red|blue|green|yellow|brown|white|black|grey|gray|orange|purple|pink|rouge|bleue?|verte?|jaune|"
    r"marron|blanche?|noire?|grise?|violette?|rose)\b",
    re.I,
)
_IDENTITY = re.compile(
    r"\b(his name|her name|their name|this is (mr|mrs|ms|dr)\b|s'appelle|il s'agit de (m\.|mme))", re.I
)


def outside_quotes(text: str) -> str:
    return _QUOTED.sub(" ", text)


def quoted_parts(text: str) -> list[str]:
    return [q.strip() for q in _QUOTED.findall(text) if q.strip()]


def contains_unsafe_claim(text: str) -> bool:
    t = outside_quotes(text)
    return bool(_UNSAFE_EN.search(t) or _UNSAFE_FR.search(t))


def is_abstention(text: str) -> bool:
    return bool(_ABSTAIN.search(text))


@dataclass(slots=True)
class Verification:
    ok: bool
    reasons: list[str]


def verify_vlm_answer(answer: str, ocr_texts: list[str], expected_language: str) -> Verification:
    """Fail-closed checks on free-form VLM output before it may be spoken."""
    reasons: list[str] = []
    if not answer.strip():
        reasons.append("empty_output")
    if contains_unsafe_claim(answer):
        reasons.append("unsafe_claim")
    if _IDENTITY.search(answer):
        reasons.append("identity_claim")
    corpus = " ".join(ocr_texts)
    for q in quoted_parts(answer):
        if not fuzzy_contains(q, corpus, threshold=0.7):
            reasons.append(f"unverified_quote:{q[:40]}")
    if len(re.findall(r"[.!?]", answer)) > 3 or len(answer) > 320:
        reasons.append("too_long")
    # small VLMs often echo the evidence prompt instead of answering (measured: notebooks/04)
    if _PROMPT_ECHO.search(answer):
        reasons.append("prompt_echo")
    # a meaningful answer is a sentence, not a bare word like "red" or "Answer: PUSH."
    if not is_abstention(answer) and len(_WORD.findall(_ANSWER_PREFIX.sub("", answer))) < 4:
        reasons.append("not_a_sentence")
    # colours cannot be checked against OCR/detections, so they are never spoken from the VLM
    if _COLOUR.search(outside_quotes(answer)):
        reasons.append("unverifiable_colour")
    if expected_language == "fr":
        n = normalize(answer)
        # require French function words (an answer without English words is not therefore French);
        # "on" is excluded because it is also an English word
        if not re.search(r"\b(le|la|les|l|est|une|un|des|du|de|je|il|elle|vois|voit|pas|sur|dans)\b", n):
            reasons.append("wrong_language")
    return Verification(ok=not reasons, reasons=reasons)
