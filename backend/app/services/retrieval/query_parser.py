"""Rule-based, transparent parsing of spoken questions (English + French) into an intent, target objects
and a temporal scope. Deterministic so it can be unit-tested and explained to users."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

from app.core.text import normalize, tokens

Intent = Literal[
    "read_text",
    "find_object",
    "count",
    "describe",
    "identity",
    "navigate",
    "emotion",
    "attribute",
    "general",
    "chat",
]
Temporal = Literal["now", "past", "recent"]

# canonical label -> spoken synonyms (normalised, EN + FR). Canonical labels match detector outputs.
OBJECT_SYNONYMS: dict[str, list[str]] = {
    "door": ["door", "doors", "doorway", "porte", "portes"],
    "sign": ["sign", "signs", "signage", "panneau", "panneaux", "pancarte", "affiche", "plaque", "exit sign"],
    "stairs": ["stairs", "staircase", "steps", "stairway", "escalier", "escaliers", "marches"],
    "elevator": ["elevator", "lift", "ascenseur"],
    "window": ["window", "windows", "fenetre", "fenetres"],
    "chair": ["chair", "chairs", "seat", "chaise", "chaises", "siege"],
    "table": ["table", "tables", "desk", "bureau"],
    "person": [
        "person",
        "people",
        "someone",
        "somebody",
        "anyone",
        "man",
        "woman",
        "personne",
        "personnes",
        "quelqu un",
        "gens",
        "homme",
        "femme",
    ],
    "car": ["car", "cars", "voiture", "voitures"],
    "bicycle": ["bicycle", "bike", "velo"],
    "bus": ["bus", "autobus"],
    "truck": ["truck", "camion"],
    "traffic light": ["traffic light", "feu", "feu rouge", "feux"],
    "stop sign": ["stop sign", "panneau stop"],
    "bench": ["bench", "banc"],
    "bottle": ["bottle", "bouteille"],
    "cup": ["cup", "mug", "tasse", "gobelet"],
    "laptop": ["laptop", "computer", "ordinateur", "pc portable"],
    "phone": ["phone", "telephone", "portable", "smartphone"],
    "screen": ["screen", "tv", "television", "monitor", "ecran"],
    "keyboard": ["keyboard", "clavier"],
    "book": ["book", "books", "livre", "livres"],
    "backpack": ["backpack", "bag", "sac", "sac a dos"],
    "plant": ["plant", "plante"],
    "couch": ["couch", "sofa", "canape"],
    "bed": ["bed", "lit"],
    "toilet": ["toilet", "toilets", "wc", "toilettes"],
    "clock": ["clock", "horloge", "pendule"],
    "dog": ["dog", "chien"],
    "cat": ["cat", "chat"],
    "refrigerator": ["fridge", "refrigerator", "frigo", "refrigerateur"],
    "sink": ["sink", "evier", "lavabo"],
}

LABEL_FR = {
    "door": "porte",
    "sign": "panneau",
    "stairs": "escalier",
    "elevator": "ascenseur",
    "window": "fenêtre",
    "chair": "chaise",
    "table": "table",
    "person": "personne",
    "car": "voiture",
    "bicycle": "vélo",
    "bus": "bus",
    "truck": "camion",
    "traffic light": "feu de circulation",
    "stop sign": "panneau stop",
    "bench": "banc",
    "bottle": "bouteille",
    "cup": "tasse",
    "laptop": "ordinateur portable",
    "phone": "téléphone",
    "screen": "écran",
    "keyboard": "clavier",
    "book": "livre",
    "backpack": "sac à dos",
    "plant": "plante",
    "couch": "canapé",
    "bed": "lit",
    "toilet": "toilettes",
    "clock": "horloge",
    "dog": "chien",
    "cat": "chat",
    "refrigerator": "réfrigérateur",
    "sink": "évier",
    "exit sign": "panneau de sortie",
    "mouse": "souris",
    "remote": "télécommande",
    "handbag": "sac à main",
    "umbrella": "parapluie",
    "suitcase": "valise",
    "motorcycle": "moto",
    "oven": "four",
    "microwave": "micro-ondes",
}

# feminine nouns in French (for articles une/la)
FR_FEMININE = {
    "porte",
    "fenêtre",
    "chaise",
    "table",
    "personne",
    "voiture",
    "bouteille",
    "tasse",
    "plante",
    "horloge",
    "télécommande",
    "valise",
    "moto",
    "toilettes",
}

_PATTERNS: list[tuple[Intent, re.Pattern[str]]] = [
    (
        # talking TO the assistant (not about the scene): answered conversationally, never "I'm not sure"
        "chat",
        re.compile(
            r"^(hi|hello|hey|good (morning|afternoon|evening|night)|bonjour|bonsoir|salut|coucou)( there| you)?$|"
            r"\b(how are you|how s it going|how are things|how do you do|are you (ok|okay|there|listening)|"
            r"thank you|thanks|who are you|what are you|what is your name|what s your name|whats your name|"
            r"what can you do|what do you do|tell me a joke|i love you|good job|well done|nice to meet you|"
            r"what time is it|what s the time|whats the time|what day is it|what is the date|what s the date|"
            r"comment (ca|vas|allez) ?(va|vous|tu)?|ca va|tu vas bien|vous allez bien|merci|qui es tu|"
            r"qui etes vous|tu es qui|comment tu t appelles|comment vous appelez vous|que sais tu faire|"
            r"qu est ce que tu (sais|peux) faire|raconte moi une blague|quelle heure est il|il est quelle heure|"
            r"quel jour (sommes nous|on est|est on)|quelle est la date|remercie|bye|goodbye|good bye|see you|"
            r"see you next time|talk to you later|au revoir|a bientot|a plus tard|bonne nuit|bonne journee)\b"
        ),
    ),
    (
        "identity",
        re.compile(
            # "qu'est-ce qui est écrit" is not an identity question -> exclude "ce qui est"
            r"\b(who is|who s|whos|who are|recogni[sz]e|identify|identifie|(?<!ce )qui est(?! ecrit| marque| indique| inscrit)|(?<!ce )qui sont|"
            r"c est qui|reconnai|visage|face of|name of the (man|woman|person)|son nom)\b"
        ),
    ),
    (
        # walking questions: answered from the LIVE frame with a careful description, never a yes/no guarantee
        "navigate",
        re.compile(
            r"\b(safe|safely|unsafe|danger|dangerous|"
            r"can i (cross|walk|go|move|continue|proceed|pass|get through|get past|get by|keep going|go on|go through|"
            r"go straight|go forward|walk forward|walk straight)|"
            r"(can|could|may) i pass|is it clear|clear to|(is|are) (it|this|that|the way|the path|the road|the street|"
            r"the corridor|the hallway|the passage|the door|the doorway|the stairs)( ahead)? (clear|free|open|blocked|"
            r"closed|shut|locked)|(is|are) (the |this |that )?doors? (open|closed|shut)|"
            r"(la |cette )?portes? (est |sont )?(elle |il )?(ouverte|fermee|ouvertes|fermees|ouvert|ferme)|"
            r"est ce que (la |cette )?porte est (ouverte|fermee)|"
            # mis-heard variants seen live ("la porte est tout est-il ouverte"): door + open/closed anywhere
            r"portes?\b.{0,30}\b(ouvert|ouverte|ferme|fermee)|doors?\b.{0,30}\b(open|closed|shut)|"
            r"(path|way|road|street|route|corridor|hallway|passage) (is |ahead is )?(clear|free|open|blocked)|"
            r"(anything|something) in (my|the) way|in my way|obstacles?|will i (hit|bump|walk into|trip)|"
            # live test 2026-11-10: "Can I now move or I will hit something?", "can I open this door? follow up"
            r"can i (now |still |just |safely )?(move|go|walk|pass|step|advance)|"
            r"i (will|would|might|could|m going to|am going to|gonna) (hit|bump|trip|walk into|crash|fall)|"
            r"hit (something|anything)|bump into|walk into|can i open (this|the|that) door|"
            r"follow (up )?(with )?me|stay with me|keep (watching|checking|guiding)|"
            r"est ce que je peux bouger|je peux bouger|je vais (taper|cogner|heurter|toucher) quelque chose|"
            r"je risque de (taper|cogner|heurter|tomber)|reste avec moi|suis moi|"
            r"am i going to (hit|bump|walk into|trip)|should i (go|walk|cross|turn|stop)|which way|"
            r"where (should|can|do|could) i (go|walk|turn|pass)|what (should|can|could) i do|what do i do|"
            r"how (do|can|could) i (get|go) (to|past|through|around|out)|guide me|help me (walk|get|go|pass|cross|move)|"
            r"is there (a way|room|space) to (pass|get|go)|"
            r"sans danger|dangereu\w*|securi\w*|c est sur|est ce sur|"
            r"(est ce que je peux|je peux|puis je|peut on|on peut|est ce qu on peut) (traverser|passer|avancer|marcher|"
            r"continuer|aller tout droit|y aller|aller devant|avancer tout droit)|"
            r"(chemin|voie|route|passage|couloir|rue) (est )?(il |elle )?(libre|degage|bloque|ouvert)|"
            r"quelque chose (devant moi|sur mon chemin|qui bloque)|sur mon chemin|par ou|"
            r"ou (est ce que je dois|est ce que je peux|dois je|je dois|je peux|puis je) (aller|passer|tourner|marcher)|"
            r"qu est ce que je (peux|dois) faire|que (puis|dois) je faire|je fais quoi|"
            r"comment (je peux |puis je |est ce que je peux )?(passer|sortir|aller|avancer)|guide moi|"
            r"aide moi a (passer|traverser|marcher|avancer)|dois je (traverser|avancer|tourner))\b"
        ),
    ),
    (
        "emotion",
        re.compile(
            # about ANOTHER person's feelings only ("I can feel it" is touch, not an emotion question)
            r"\b(is|are|does|do|looks?|seems?) (he|she|they|the (man|woman|person|people|child)|this (man|woman|person)|"
            r"that (man|woman|person)|someone|anyone)( \w+)? (happy|sad|angry|upset|smiling|feel|feeling|in a (good|bad) "
            r"mood)|\b(happy|sad|angry|smiling|mood) (is|are) (he|she|they)|"
            r"\b(il|elle|ils|elles|la personne|l homme|la femme) (est |sont |a l air |semble )?(heureux|heureuse|triste|"
            r"en colere|de bonne humeur|de mauvaise humeur|sourit|souriante?)\b"
        ),
    ),
    (
        "read_text",
        re.compile(
            r"\b(sign|signs|say|says|said|written|writing|write|read|text|label|labels|"
            r"panneau|pancarte|affiche|ecrit|ecrite|inscription|dit|disait|lire|lis|texte|"
            r"etiquette|plaque|marque)\b"
        ),
    ),
    ("count", re.compile(r"\b(how many|combien)\b")),
    ("attribute", re.compile(r"\b(colou?r|couleur|what time is|quelle heure|brand|marque de|size|taille)\b")),
    (
        "describe",
        re.compile(
            r"\b(in front|ahead|around me|what do you see|what can you see|describe|"
            r"what s there|whats there|what is there|what s this|whats this|what is this|"
            r"devant moi|devant|autour de moi|que vois tu|qu est ce que tu vois|decris|"
            r"qu y a t il|qu est ce que c est|c est quoi)\b"
        ),
    ),
    (
        "find_object",
        re.compile(
            r"\b(is there|are there|do you see|can you see|where is|where s|wheres|"
            r"any|y a t il|y a t il|est ce qu il y a|vois tu|voyez vous|ou est|ou se trouve|"
            r"il y a)\b"
        ),
    ),
]

_PAST = re.compile(
    r"\b(just passed|passed|i passed|went by|walked by|earlier|before|ago|previous|"
    r"previously|last|a moment ago|a minute ago|viens de passer|que j ai passe|tout a l heure|"
    # bare "il y a" means "there is"; "il y a 3 minutes" (ago) is handled by _N_MIN/_N_SEC
    r"avant|precedent|precedente|dernier|derniere|plus tot|a l instant)\b"
)
_NOW = re.compile(
    r"\b(in front|right now|now|currently|this|these|ahead|devant|maintenant|actuellement|ici|cette|ces)\b"
    r"|(?<!est )\bce\b"  # "ce panneau" = this sign, but "qu'est-ce" is not a demonstrative
)
# words that describe the *kind* of question, not its content (excluded from keyword matching)
_INTENT_WORDS = {
    "sign",
    "signs",
    "say",
    "says",
    "written",
    "writing",
    "read",
    "text",
    "label",
    "labels",
    "panneau",
    "panneaux",
    "pancarte",
    "affiche",
    "ecrit",
    "ecrite",
    "inscription",
    "lire",
    "texte",
    "etiquette",
    "plaque",
    "door",
    "porte",
    "what",
    "quoi",
    "there",
    "see",
    "voir",
    "vois",
    "visible",
    "show",
    "montre",
    # memory questions ("did you see / have you seen ... before?") - the verbs are not content to search for
    "seen",
    "saw",
    "have",
    "has",
    "before",
    "earlier",
    "vu",
    "vue",
    "avez",
    "vous",
    "avant",
    "deja",
}
_N_MIN = re.compile(r"\b(\d+|one|two|three|five|ten|une|un|deux|trois|cinq|dix)\s*(minutes?|mins?|min)\b")
_N_SEC = re.compile(r"\b(\d+|thirty|ten|twenty|trente|dix|vingt)\s*(seconds?|secs?|secondes?)\b")
_WORDNUM = {
    "one": 1,
    "un": 1,
    "une": 1,
    "two": 2,
    "deux": 2,
    "three": 3,
    "trois": 3,
    "five": 5,
    "cinq": 5,
    "ten": 10,
    "dix": 10,
    "twenty": 20,
    "vingt": 20,
    "thirty": 30,
    "trente": 30,
}


@dataclass(slots=True)
class ParsedQuery:
    text: str
    language: str
    intent: Intent
    temporal: Temporal
    objects: list[str] = field(default_factory=list)
    keywords: list[str] = field(default_factory=list)
    seconds_ago: float | None = None  # explicit "N minutes ago"
    just_passed: bool = False
    asks_safety: bool = (
        False  # "is it safe ...?" - the answer says it can only describe what the camera shows
    )
    crossing: bool = False  # street/road crossing: traffic and lights are never judged
    # "can I park here?": the user is blind and on foot - read the signs, never give driving/parking verdicts
    driving: bool = False


_DRIVING = re.compile(
    r"\b((can|could|may|should|shall|do|must) (i|we) (park|drive|leave the car)|park (here|there|the car)|"
    r"drive (here|there)|parking|car park|garer|stationner|stationnement|conduire)\b"
)  # not "gare" (station) nor "park" alone (a public park)
_ASKS_SAFETY = re.compile(
    r"\b(safe|safely|unsafe|danger|dangerous|dangereu\w*|securi\w*|sans danger|c est sur|est ce sur)\b"
)
_CROSSING = re.compile(
    r"\b(cross|crossing|crosswalk|zebra|traffic light|traverser|traversee|passage pieton|passage cloute|feu rouge|"
    r"feu vert|feux)\b"
)


def _is_object_word(word: str) -> bool:
    return any(word in syns for syns in OBJECT_SYNONYMS.values())


def _num(s: str) -> int:
    return int(s) if s.isdigit() else _WORDNUM.get(s, 1)


def find_objects(norm: str) -> list[str]:
    found: list[str] = []
    padded = f" {norm} "
    for label, syns in OBJECT_SYNONYMS.items():
        if any(f" {s} " in padded for s in syns):
            found.append(label)
    # "stop sign" / "exit sign" also contain "sign"; keep the specific one first
    if "stop sign" in found and "sign" in found:
        found.remove("sign")
    return found


GENERIC_PLACE_WORDS = {"door", "porte", "wall", "mur", "room", "salle", "floor", "etage"}


def named_content(pq: ParsedQuery) -> list[str]:
    """Words the user said that must appear as TEXT ("the EXIT door", "the room 204 door"): keywords that are
    neither object names (chair, chaise, door...) nor generic place words."""
    return [k for k in pq.keywords if k not in GENERIC_PLACE_WORDS and not find_objects(k)]


def parse_query(text: str, language: str) -> ParsedQuery:
    norm = normalize(text)
    intent: Intent = "general"
    for name, pat in _PATTERNS:
        if pat.search(norm):
            intent = name
            break
    objects = find_objects(norm)
    # "read the sign" -> read_text even though "sign" is an object; "is there a door" -> find_object
    if intent == "describe" and objects:  # "is there a door in front of me?"
        intent = "find_object"
    if intent == "general" and objects:
        intent = "find_object"

    just_passed = bool(
        re.search(r"\b(just passed|passed|went by|walked by|viens de passer|que j ai passe)\b", norm)
    )
    seconds_ago: float | None = None
    if m := _N_MIN.search(norm):
        seconds_ago = 60.0 * _num(m.group(1))
    elif m := _N_SEC.search(norm):
        seconds_ago = float(_num(m.group(1)))
    elif re.search(r"\b(a minute ago|une minute|il y a une minute)\b", norm):
        seconds_ago = 60.0

    # a parking/driving question becomes "what do the signs here say?" (answered for someone walking)
    driving = intent in ("general", "describe", "find_object", "read_text", "attribute") and bool(
        _DRIVING.search(norm)
    )
    if driving:
        intent = "read_text"

    temporal: Temporal
    if intent == "navigate":
        temporal = "now"  # walking questions are always about the live view, never about memory
    elif just_passed or seconds_ago is not None or _PAST.search(norm):
        temporal = "past"
    elif intent == "describe" or _NOW.search(norm):
        temporal = "now"
    else:
        temporal = "recent"
    return ParsedQuery(
        text=text,
        language=language,
        intent=intent,
        temporal=temporal,
        objects=objects,
        keywords=[] if driving else [k for k in tokens(text) if k not in _INTENT_WORDS],
        seconds_ago=seconds_ago,
        just_passed=just_passed,
        asks_safety=bool(_ASKS_SAFETY.search(norm)),
        crossing=intent == "navigate" and bool(_CROSSING.search(norm)),
        driving=driving,
    )
