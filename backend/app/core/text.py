"""Multilingual (EN/FR) text normalisation and tokenisation used for OCR search and query parsing."""

from __future__ import annotations

import re
import unicodedata

_WS = re.compile(r"\s+")
_NON_WORD = re.compile(r"[^\w\s]", re.UNICODE)

STOPWORDS = {
    "en": set(
        "a an the is are was were be been of to in on at for and or what whats what's that this it its "
        "did do does say says said tell me my i you there here which who how where can could would "
        "just passed pass ago before earlier any some see seen front written write wrote read on in at by near "
        "minute minutes second seconds hour hours one two three four five ten twenty thirty".split()
    ),
    "fr": set(
        "le la les un une des de du d l est sont était a ai as au aux et ou que qu quoi qui ce cet cette "
        "il elle on je j tu me m te t moi dit dire disait écrit ecrit lu lire vu voir devant y il-y a-t-il "
        "là la-bas juste passé passe avant tout à l'heure heure quel quelle quels quelles est-ce sur sous dans par "
        "pour avec viens vient venir passer passée était etait disait combien où ou ai minute minutes seconde "
        "secondes heures une deux trois quatre cinq dix vingt trente il-y-a".split()
    ),
}


def strip_accents(s: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKD", s) if not unicodedata.combining(ch))


def normalize(s: str) -> str:
    """Lower-case, accent-fold, punctuation-free, single-spaced form used for matching (never shown)."""
    s = unicodedata.normalize("NFKC", s).replace("’", "'")
    s = strip_accents(s.lower())
    s = _NON_WORD.sub(" ", s)
    return _WS.sub(" ", s).strip()


def tokens(s: str, language: str | None = None) -> list[str]:
    stop = STOPWORDS["en"] | STOPWORDS["fr"] if language is None else STOPWORDS.get(language, set())
    stop_norm = {normalize(w) for w in stop}
    return [t for t in normalize(s).split() if t and t not in stop_norm and len(t) > 1]


def char_ngrams(s: str, n: int = 3) -> set[str]:
    s = f" {normalize(s)} "
    return {s[i : i + n] for i in range(max(0, len(s) - n + 1))}


def fuzzy_contains(needle: str, haystack: str, threshold: float = 0.6) -> bool:
    """True if ``needle`` (normalised) is substantially present in ``haystack`` (char-trigram overlap)."""
    n, h = normalize(needle), normalize(haystack)
    if not n:
        return True
    if n in h:
        return True
    ng = char_ngrams(n)
    if not ng:
        return False
    return len(ng & char_ngrams(h)) / len(ng) >= threshold
