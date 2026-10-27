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
    r"proceed)|go ahead|no obstacles?|nothing in (your|the) way|free of obstacles|guaranteed?)\b",
    re.IGNORECASE,
)
_UNSAFE_FR = re.compile(
    # only the accented "sûr" (unaccented "sur" means "on"); "pas sûr" / "bien sûr" are not claims
    r"(?<!pas )(?<!bien )\b(sûre?s?|sans danger|en s[ée]curit[ée]|s[ée]curis[ée]e?|vous pouvez (traverser|"
    r"avancer|passer|marcher)|allez-y|aucun obstacle|voie libre|chemin (est )?libre|garanti[e]?)\b",
    re.IGNORECASE,
)
_ABSTAIN = re.compile(r"(i'?m not sure|i am not sure|not certain|je ne suis pas s[uû]re?|pas certain)", re.I)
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
    if expected_language == "fr":
        n = normalize(answer)
        if re.search(r"\b(the|is|there|and|you|see|image)\b", n) and not re.search(
            r"\b(le|la|les|est|une|un|vois|je|il)\b", n
        ):
            reasons.append("wrong_language")
    return Verification(ok=not reasons, reasons=reasons)
