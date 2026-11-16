"""Walking questions ("can I pass?", "what can I do?"): live-frame guidance, never a safety guarantee."""

from __future__ import annotations

import itertools
from datetime import UTC, datetime
from typing import Any

import pytest

from app.services.navigation import (
    NavLayout,
    VlmNavFacts,
    build_layout,
    compose_navigation,
    estimate_distance_m,
    parse_vlm_nav,
    side_of,
)
from app.services.registry import ModelSlot
from app.services.retrieval.query_parser import parse_query
from app.services.safety.policy import contains_unsafe_claim
from app.services.vlm.adapter import VlmOutput
from tests.conftest import Api, scene_image

PORTRAIT = (720, 1280)  # phone held upright


def compose(lang: str = "en", layout: NavLayout | None = None, **kw: Any) -> str:
    args: dict[str, Any] = dict(
        facts=None, looming_ahead=False, quality_flags=[], asks_safety=False, crossing=False, age_s=0.2
    )
    args.update(kw)
    return compose_navigation(lang, layout or NavLayout(), **args)


# ------------------------------------------------------------------ parsing the question


@pytest.mark.parametrize(
    "q,lang,safety,crossing",
    [
        ("Can I pass?", "en", False, False),
        ("Can I walk straight ahead?", "en", False, False),
        ("What can I do?", "en", False, False),
        ("Which way should I go?", "en", False, False),
        ("Is there anything in my way?", "en", False, False),
        ("Is the way blocked?", "en", False, False),
        ("Can I get through this door?", "en", False, False),
        ("Is it safe to cross the street?", "en", True, True),
        ("Est-ce que je peux passer ?", "fr", False, False),
        ("Je peux avancer ?", "fr", False, False),
        ("Par où je dois aller ?", "fr", False, False),
        ("Qu'est-ce que je peux faire ?", "fr", False, False),
        ("Le chemin est-il libre ?", "fr", False, False),
        ("Est-ce que je peux traverser la rue ?", "fr", False, True),
        ("C'est dangereux ?", "fr", True, False),
    ],
)
def test_walking_questions_are_navigation_about_now(q: str, lang: str, safety: bool, crossing: bool) -> None:
    pq = parse_query(q, lang)
    assert (pq.intent, pq.temporal, pq.asks_safety, pq.crossing) == ("navigate", "now", safety, crossing)


@pytest.mark.parametrize(
    "q,intent",
    [
        ("What does the sign say?", "read_text"),
        ("Is there a door?", "find_object"),
        ("What's in front of me?", "describe"),
    ],
)
def test_other_questions_unchanged(q: str, intent: str) -> None:
    assert parse_query(q, "en").intent == intent


# ------------------------------------------------------------------ geometry


def test_side_of_bands() -> None:
    assert side_of([0.40, 0.2, 0.60, 0.9]) == "ahead"
    assert side_of([0.02, 0.2, 0.25, 0.9]) == "left"
    assert side_of([0.75, 0.2, 0.98, 0.9]) == "right"
    assert side_of([0.20, 0.2, 0.80, 0.9]) == "ahead", "a wide object across the middle is ahead"


def test_distance_from_typical_height() -> None:
    # a person filling half the height of a portrait frame: 1.7 / (2 tan(34.5 deg) * 0.5) ~ 2.5 m
    d = estimate_distance_m("person", [0.4, 0.25, 0.6, 0.75], *PORTRAIT)
    assert d == pytest.approx(2.47, abs=0.1)
    assert estimate_distance_m("person", [0.4, 0.4, 0.6, 0.6], *PORTRAIT) > d, "smaller box -> farther"
    assert estimate_distance_m("bottle", [0.4, 0.4, 0.6, 0.6], *PORTRAIT) is None, "no typical height"


def test_layout_blocked_ahead_and_open_side() -> None:
    lay = build_layout(
        [("chair", 0.9, [0.35, 0.35, 0.65, 0.95]), ("table", 0.8, [0.75, 0.5, 0.99, 0.8])], *PORTRAIT
    )
    assert lay.blocked_ahead is not None and lay.blocked_ahead.label == "chair"
    assert lay.side_is_open("left") and not lay.side_is_open("right")


def test_object_cut_by_the_bottom_edge_counts_as_close() -> None:
    lay = build_layout([("table", 0.8, [0.2, 0.55, 0.8, 1.0])], *PORTRAIT)
    assert lay.blocked_ahead is not None


# ------------------------------------------------------------------ VLM facts


def test_parse_vlm_lines_and_bullets() -> None:
    f = parse_vlm_nav(
        "- Ahead: a door, a few steps away\n- Left: a wall.\nRight: nothing\nWay: Partly blocked\nDoor: no door"
    )
    assert (f.ahead, f.left, f.right, f.way, f.door) == (
        "a door, a few steps away",
        "a wall",
        "",
        "partly",
        "none",
    )


def test_vlm_colours_and_unverified_quoted_sign_text_are_not_spoken() -> None:
    """Live GPU run (Qwen3-VL-4B, 2026-11-10) produced exactly these lines."""
    f = parse_vlm_nav(
        'Ahead: a door with a red "PUSH" sign\nLeft: a grey wall\n'
        'Right: a blue sign with white text reading "ROOM 204"\nWay: blocked\nDoor: closed'
    )
    assert f.ahead == "a door with a sign"
    assert f.left == "a wall"
    assert f.right == "a sign with text"
    for v in (f.ahead, f.left, f.right):
        assert not any(c in v for c in ("red", "grey", "blue", "white", "PUSH", "204", '"'))


def test_closed_door_ahead_beats_the_vlm_calling_it_blocked() -> None:
    lay = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)
    facts = parse_vlm_nav("Ahead: a door\nLeft: nothing\nRight: nothing\nWay: blocked\nDoor: closed")
    a = compose("en", lay, facts=facts)
    assert a.endswith("The door looks closed; reach forward to find it.")
    # but a measured close obstacle (a chair in front of the door) still comes first
    lay2 = build_layout(
        [("door", 0.5, [0.4, 0.1, 0.6, 0.7]), ("chair", 0.9, [0.35, 0.35, 0.65, 0.95])], *PORTRAIT
    )
    assert compose("en", lay2, facts=facts).startswith("Careful: a chair ahead")


def test_french_answers_ask_facts_in_english_then_translate() -> None:
    """Measured: asked for French values the VLM answered in English, wrote "rien" everywhere or echoed the
    template; facts are therefore asked in English and only the three short descriptions are translated."""
    from app.services.navigation import apply_translation, vlm_nav_prompt, vlm_translate_prompt

    assert vlm_nav_prompt("fr") == vlm_nav_prompt("en")
    facts = parse_vlm_nav(
        "Ahead: a door, a few steps away\nLeft: a wall\nRight: nothing\nWay: open\nDoor: closed"
    )
    p = vlm_translate_prompt(facts)
    assert p is not None and "\nAhead: a door, a few steps away" in p and "\nLeft: a wall" in p
    assert "\nRight:" not in p, "an empty fact is not sent for translation"
    fr = apply_translation(facts, "Ahead: une porte, à quelques pas\nLeft: un mur")
    assert (fr.ahead, fr.left, fr.right, fr.way, fr.door) == (
        "une porte, à quelques pas",
        "un mur",
        "",
        "open",
        "closed",
    )
    # a "translation" that is still English is not spoken by the French voice
    still_en = apply_translation(facts, "Ahead: a door, a few steps away\nLeft: the wall")
    assert still_en.ahead == "" and still_en.left == "" and still_en.door == "closed"
    assert vlm_translate_prompt(parse_vlm_nav("Way: open")) is None, "nothing to translate -> no second call"


def test_template_echo_and_french_categorical_words() -> None:
    f = parse_vlm_nav(
        "Ahead: <the main thing straight ahead>\nLeft: <what is on the left side, or nothing>\n"
        "Way: ouvert\nDoor: fermée",
        "fr",
    )
    assert f.ahead == "" and f.left == "" and f.way == "open" and f.door == "closed"
    g = parse_vlm_nav("Way: en partie bloqué\nDoor: pas de porte")
    assert (g.way, g.door) == ("partly", "none")


def test_parse_vlm_drops_unsafe_free_text_and_garbage() -> None:
    f = parse_vlm_nav("Ahead: the path is clear, you can walk\nLeft: nothing visible\nWay: open\nDoor: open")
    assert f.ahead == "" and f.left == "" and f.way == "open" and f.door == "open"
    assert not parse_vlm_nav("I think it is a nice room.").usable


def test_french_answer_never_speaks_english_vlm_text() -> None:
    """Regression (live run 2026-11-10): "Devant vous : the door is closed" - the VLM ignored "in French"."""
    f = parse_vlm_nav(
        "Ahead: the door is closed\nLeft: a wall\nRight: rien\nWay: blocked\nDoor: closed", "fr"
    )
    assert f.ahead == "" and f.left == "" and f.way == "blocked" and f.door == "closed"
    lay = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)
    a = compose("fr", lay, facts=f)
    assert a.startswith("Devant vous : une porte, à environ 2,5 mètres.") and "the door" not in a


@pytest.mark.parametrize(
    "lang,raw,spoken",
    [
        ("en", "door with sign", "a door with sign"),  # live 8B output, 2026-11-10
        ("en", "A door with a sign above it", "a door with a sign above it"),
        ("en", "exit sign", "an exit sign"),
        ("en", "two chairs", "two chairs"),
        ("en", "Plain wall", "Plain wall"),  # unknown first word: left unchanged
        ("fr", "porte avec panneau", "une porte avec panneau"),  # live 8B output, 2026-11-10
        ("fr", "mur", "un mur"),
        ("fr", "une plante", "une plante"),
        ("fr", "l'entrée", "l'entrée"),
    ],
)
def test_missing_articles_are_added_for_speech(lang: str, raw: str, spoken: str) -> None:
    from app.services.navigation import with_article

    assert with_article(lang, raw) == spoken


def test_bare_label_from_the_vlm_gets_an_article() -> None:
    a = compose("en", NavLayout(), facts=parse_vlm_nav("Ahead: door\nWay: cannot tell"))
    assert a.startswith("Ahead: a door.")


def test_parse_vlm_french_values() -> None:
    f = parse_vlm_nav("Ahead: une porte, à quelques pas\nLeft: un mur\nRight: rien\nWay: open\nDoor: closed")
    assert (f.ahead, f.left, f.right, f.way, f.door) == (
        "une porte, à quelques pas",
        "un mur",
        "",
        "open",
        "closed",
    )


# ------------------------------------------------------------------ composed answers


def test_blocked_ahead_says_careful_with_distance_and_the_more_open_side() -> None:
    lay = build_layout(
        [("chair", 0.9, [0.35, 0.35, 0.65, 0.95]), ("table", 0.8, [0.75, 0.5, 0.99, 0.8])], *PORTRAIT
    )
    a = compose("en", lay)
    assert a.startswith("Careful: a chair ahead, about 1 meter.")
    assert "On your right: a table" in a
    assert "Blocked ahead; the left side looks more open." in a
    # blocked: the advice is enough; no extra "turn the phone" sentence (short answers)
    assert a.endswith("Blocked ahead; the left side looks more open.")
    fr = compose("fr", lay)
    assert fr.startswith("Attention : une chaise devant vous, à environ 1 mètre.")
    assert "Bloqué devant vous ; le côté gauche semble plus dégagé." in fr


def test_vlm_facts_with_measured_distance_replacing_the_vague_one() -> None:
    lay = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)
    facts = parse_vlm_nav(
        "Ahead: a door, a few steps away\nLeft: a wall\nRight: nothing\nWay: open\nDoor: open"
    )
    a = compose("en", lay, facts=facts)
    assert a == (
        # the wall on the left is left out: the way is open and nothing there was measured as near (short answer)
        "Ahead: a door, about 2.5 meters. Door looks open. Looks passable. Go slowly."
    )


def test_closed_door_ahead_never_says_the_way_looks_open() -> None:
    """Regression (live run 2026-11-10): "The door looks closed. The way ahead looks open" contradicted itself."""
    lay = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)
    facts = parse_vlm_nav("Ahead: door\nLeft: nothing\nRight: nothing\nWay: open\nDoor: closed")
    a = compose("en", lay, facts=facts)
    assert "looks open" not in a
    assert a.endswith("The door looks closed; reach forward to find it.")
    fr = compose("fr", lay, facts=facts)
    assert "semble ouvert" not in fr and "La porte semble fermée ;" in fr
    # a closed door on the SIDE does not block the way ahead
    side = build_layout([("door", 0.5, [0.75, 0.1, 0.95, 0.7])], *PORTRAIT)
    a2 = compose("en", side, facts=parse_vlm_nav("Ahead: a corridor\nRight: a door\nWay: open\nDoor: closed"))
    assert "Door looks closed." in a2 and "Looks passable." in a2


def test_without_any_model_it_still_answers_and_states_the_limit() -> None:
    a = compose("en", NavLayout())
    assert a.startswith("No large object detected ahead.")
    assert "I'm not sure" not in a


def test_looming_alone_says_something_seems_very_close() -> None:
    assert compose("en", NavLayout(), looming_ahead=True).startswith("Careful: something very close ahead.")


def test_crossing_never_judges_traffic_even_in_the_dark() -> None:
    a = compose("en", NavLayout(), crossing=True, asks_safety=True, quality_flags=["dark"])
    assert a.startswith("Camera view only.")
    assert "I can't judge traffic or lights." in a


def test_no_composed_answer_ever_contains_a_safety_claim() -> None:
    """Exhaustive over layouts x VLM verdicts x flags x languages."""
    layouts = [
        NavLayout(),
        build_layout([("chair", 0.9, [0.35, 0.35, 0.65, 0.95])], *PORTRAIT),
        build_layout(
            [("person", 0.9, [0.05, 0.3, 0.25, 0.9]), ("car", 0.9, [0.7, 0.4, 0.99, 0.7])], *PORTRAIT
        ),
        build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT),
    ]
    facts = [
        None,
        VlmNavFacts(ahead="a corridor", way="open", door="none"),
        VlmNavFacts(ahead="a wall", left="a plant", way="blocked"),
        VlmNavFacts(ahead="a door", way="partly", door="closed"),
    ]
    for lang, lay, f, loom, flags, safety, cross in itertools.product(
        ["en", "fr"], layouts, facts, [False, True], [[], ["dark"], ["blurry"]], [False, True], [False, True]
    ):
        a = compose(
            lang, lay, facts=f, looming_ahead=loom, quality_flags=flags, asks_safety=safety, crossing=cross
        )
        assert a and not contains_unsafe_claim(a), a
        assert len(a) < 480, a  # the worst case stacks every warning; typical answers are ~150-250 chars


# ------------------------------------------------------------------ through the API


class FakeVlm:
    model_id = "fake-vlm"

    def __init__(self, *texts: str) -> None:
        self.texts = list(texts)  # one reply per call; the last one repeats
        self.calls: list[tuple[str, int | None, int]] = []

    def generate(self, system: str, user_text: str, images_bgr: list[Any], **kw: Any) -> VlmOutput:
        self.calls.append((user_text, kw.get("max_new_tokens"), len(images_bgr)))
        text = self.texts.pop(0) if len(self.texts) > 1 else self.texts[0]
        return VlmOutput(text=text, elapsed_ms=5.0, model=self.model_id)


def _install_vlm(api: Api, *text: str) -> FakeVlm:
    fake = FakeVlm(*text)
    slot = ModelSlot("vlm", fake.model_id, lambda: fake, "test-double")
    api.st.services.registry.register(slot)
    api.st.services.vlm = slot
    return fake


def _live(api: Api, img: Any) -> None:
    api.st.rtc.latest_frame = lambda sid: (img, datetime.now(UTC))  # type: ignore[method-assign]


def _portrait(scene: str) -> Any:
    """Frames from a phone held upright are portrait (720x1280); the synthetic scenes are landscape."""
    import cv2

    return cv2.rotate(scene_image(scene), cv2.ROTATE_90_CLOCKWISE)


def test_can_i_pass_uses_the_live_frame_detections_and_answers(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _live(api, _portrait("blank_wall"))
    api.fakes["detector"].override = [("chair", 0.9, [0.35, 0.35, 0.65, 0.95])]
    a = api.ask(dev, sid, "Can I pass?")
    assert a["mode"] == "guidance" and a["intent"] == "navigate" and not a["abstained"]
    assert a["text"].startswith("Careful: a chair ahead")
    assert not contains_unsafe_claim(a["text"])


def test_vlm_facts_are_used_for_walking_questions_in_french(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev, language="fr")
    vlm = _install_vlm(
        api,
        "Ahead: a corridor\nLeft: a plant\nRight: nothing\nWay: open\nDoor: no door",  # facts, in English
        "Ahead: un couloir\nLeft: une plante",  # the text-only translation call
    )
    _live(api, scene_image("blank_wall"))
    api.fakes["detector"].override = []
    a = api.ask(dev, sid, "Est-ce que je peux avancer ?", "fr")
    assert a["mode"] == "guidance" and "fake-vlm" in a["model"]
    assert a["text"].startswith("Devant vous : un couloir. Le passage semble praticable.")
    assert "Le passage semble praticable." in a["text"]
    assert len(vlm.calls) == 2
    assert vlm.calls[0][0].startswith("Fill in these five lines") and vlm.calls[0][2] == 1, (
        "facts: image + English"
    )
    assert vlm.calls[1][0].startswith("Traduis en français") and vlm.calls[1][2] == 0, (
        "translation: text only"
    )


def test_a_vlm_that_claims_safety_is_never_spoken(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _install_vlm(
        api, "Ahead: the way is clear and safe\nLeft: nothing\nRight: nothing\nWay: open\nDoor: no door"
    )
    _live(api, scene_image("blank_wall"))
    api.fakes["detector"].override = []
    a = api.ask(dev, sid, "Is it safe to walk forward?")
    assert a["text"].startswith("Camera view only.")
    assert not contains_unsafe_claim(a["text"]) and "clear" not in a["text"].lower()


def test_background_analysis_is_paused_during_a_walking_question_and_resumed(api: Api) -> None:
    calls: list[str] = []
    proc = api.st.processor
    orig = (proc.hold, proc.release)
    api.st.answers.cpu_hold = (
        lambda s: (calls.append(f"hold:{s:g}"), orig[0](s)),
        lambda: (calls.append("release"), orig[1]()),
    )
    _, dev = api.pair()
    sid = api.session(dev)
    _live(api, _portrait("blank_wall"))
    api.fakes["detector"].override = []
    api.ask(dev, sid, "Can I pass?")
    assert calls == [f"hold:{api.st.settings.vlm_timeout_s:g}", "release"]
    assert proc._hold_until == 0.0


def test_held_processor_drops_sampled_frames_but_runs_on_demand_ones(api: Api) -> None:
    import threading

    from app.workers.frame_processor import FrameTask

    proc = api.st.processor
    _, dev = api.pair()
    sid = api.session(dev)
    proc.hold(30)
    try:
        before = proc._stats(sid).dropped
        proc.submit(FrameTask(sid, scene_image("exit_sign"), datetime.now(UTC), source="rtc"))
        done = threading.Event()
        t = FrameTask(
            sid, scene_image("push_door"), datetime.now(UTC), source="on_demand", force_keep=True, done=done
        )
        proc.submit(t)
        assert done.wait(30), "an explicit on-demand frame is still analysed during a hold"
        assert proc._stats(sid).dropped == before + 1
    finally:
        proc.release()


def test_without_a_live_view_it_says_how_to_fix_it(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    a = api.ask(dev, sid, "Can I pass?")
    assert a["mode"] == "guidance" and a["abstained"]
    assert a["text"].startswith("No camera view. Hold the phone upright")


def test_a_recent_stored_frame_is_used_when_no_live_frame(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    api.upload(dev, sid, scene_image("push_door"))
    a = api.ask(dev, sid, "Which way should I go?")
    assert a["mode"] == "guidance" and not a["abstained"]
    assert "stored_current_view" in a.get("reasons", []) or a["text"]
    assert not contains_unsafe_claim(a["text"])


# ------------------------------------------------------------------ framing hints, door state, state key


def test_framing_hint_points_toward_the_cut_object() -> None:
    from app.services.navigation import framing_hint

    assert framing_hint(build_layout([("door", 0.5, [0.0, 0.1, 0.3, 0.7])], *PORTRAIT)) == "left"
    assert framing_hint(build_layout([("door", 0.5, [0.7, 0.1, 1.0, 0.7])], *PORTRAIT)) == "right"
    assert framing_hint(build_layout([("sign", 0.5, [0.4, 0.0, 0.6, 0.2])], *PORTRAIT)) == "up"
    assert framing_hint(build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)) is None
    a = compose("en", build_layout([("door", 0.5, [0.0, 0.1, 0.3, 0.7])], *PORTRAIT))
    assert "Turn the phone slightly left." in a
    assert "Can't tell if the door is open." in a, "a door is always given a state"


def test_nothing_seen_suggests_scanning() -> None:
    assert compose("en", NavLayout()).endswith("Scan slowly left and right.")


def test_state_key_for_keep_checking_mode() -> None:
    from app.services.navigation import compose_navigation_state

    def state(lay: NavLayout, facts: VlmNavFacts | None = None, **kw: Any) -> str:
        args: dict[str, Any] = dict(
            looming_ahead=False, quality_flags=[], asks_safety=False, crossing=False, age_s=0
        )
        args.update(kw)
        return compose_navigation_state("en", lay, facts=facts, **args)[1]

    chair = build_layout([("chair", 0.9, [0.35, 0.35, 0.65, 0.95])], *PORTRAIT)
    door = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.7])], *PORTRAIT)
    assert state(chair) == "blocked:chair"
    assert state(NavLayout(), looming_ahead=True) == "close"
    assert state(door, parse_vlm_nav("Ahead: a door\nWay: open\nDoor: closed")) == "door_closed"
    assert state(NavLayout(), VlmNavFacts(ahead="a corridor", way="open")) == "open"
    assert state(NavLayout(), VlmNavFacts(ahead="a wall", way="blocked")) == "blocked"
    assert state(NavLayout()) == "unclear"
    assert state(NavLayout(), quality_flags=["dark"]) == "dark"


def test_nav_state_is_returned_to_the_phone(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _live(api, _portrait("blank_wall"))
    api.fakes["detector"].override = [("chair", 0.9, [0.35, 0.35, 0.65, 0.95])]
    a = api.ask(dev, sid, "Can I pass?")
    assert "nav_state:blocked:chair" in a["reasons"]


# ------------------------------------------------------------------ talking to the assistant


@pytest.mark.parametrize(
    "q,lang,start",
    [
        ("How are you?", "en", "Fine, thanks."),
        ("Hello", "en", "Hello. Ask me anything."),
        ("Thank you", "en", "You're welcome."),
        ("Who are you?", "en", "World Out Loud:"),
        ("What can you do?", "en", "I describe your surroundings"),
        ("Comment ça va ?", "fr", "Bien, merci."),
        ("Qui es-tu ?", "fr", "World Out Loud :"),
    ],
)
def test_small_talk_never_gets_im_not_sure(api: Api, q: str, lang: str, start: str) -> None:
    _, dev = api.pair()
    sid = api.session(dev, language=lang)
    a = api.ask(dev, sid, q, lang)
    assert a["mode"] == "chat" and not a["abstained"]
    assert a["text"].startswith(start), a["text"]
    assert "not sure" not in a["text"].lower() and "pas sûr" not in a["text"].lower()


def test_time_question_is_answered(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    a = api.ask(dev, sid, "What time is it?")
    assert a["mode"] == "chat" and a["text"].startswith("It's ")


def test_chat_uses_the_model_when_available_but_never_its_english_in_french(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _install_vlm(api, "I'm great, thanks for asking! What would you like to know about your surroundings?")
    a = api.ask(dev, sid, "How are you?")
    assert a["text"] == "I'm great, thanks for asking!", "one sentence; no question back"
    sid_fr = api.session(dev, language="fr")
    b = api.ask(dev, sid_fr, "Comment ça va ?", "fr")
    assert b["text"].startswith("Bien, merci"), "English model text is replaced by the French built-in reply"


def test_open_question_goes_to_the_model_with_the_live_picture(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    vlm = _install_vlm(api, "It looks like an office with a desk and a window.")
    _live(api, _portrait("blank_wall"))
    a = api.ask(dev, sid, "What kind of place is this?")
    assert a["text"] == "It looks like an office with a desk and a window."
    assert vlm.calls[-1][2] == 1, "the live picture is sent"


def test_model_filler_is_cut_from_the_spoken_answer(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _install_vlm(
        api, "The image shows a desk by a window, about 2 m ahead. Let me know if you need anything else!"
    )
    _live(api, _portrait("blank_wall"))
    a = api.ask(dev, sid, "What kind of place is this?")
    assert a["text"] == "A desk by a window, about 2 m ahead."


def test_a_covered_camera_is_said_in_four_words_without_asking_the_model(api: Api) -> None:
    import numpy as np

    _, dev = api.pair()
    sid = api.session(dev)
    vlm = _install_vlm(api, "The image is completely black. There is nothing visible to describe.")
    _live(api, np.zeros((1280, 720, 3), np.uint8))
    a = api.ask(dev, sid, "What is in front of me?")
    assert a["text"] == "Camera covered or too dark."
    assert not vlm.calls, "no model call for a black picture"
    fr = api.ask(dev, api.session(dev, language="fr"), "Qu'est-ce qu'il y a devant moi ?", "fr")
    assert fr["text"] == "Caméra couverte ou trop sombre."


@pytest.mark.parametrize(
    "raw,short",
    [
        (
            "In the picture, a red exit sign above the door. I hope this helps.",
            "A red exit sign above the door.",
        ),
        ("I'm here if you need anything. Just let me know.", ""),
        ("L'image montre une porte fermée. N'hésitez pas à demander.", "Une porte fermée."),
        (
            "A chair, 1 m ahead. A table on the left. A door on the right.",
            "A chair, 1 m ahead. A table on the left.",
        ),
    ],
)
def test_concise_keeps_facts_and_drops_filler(raw: str, short: str) -> None:
    from app.services.answering import concise

    assert concise(raw) == short


def test_french_never_speaks_a_leftover_english_noun() -> None:
    """Live test 2026-11-10: "Devant vous : door, à moins d'un mètre"."""
    facts = parse_vlm_nav("Ahead: door\nWay: open\nDoor: closed", "fr")
    assert facts.ahead == ""
    lay = build_layout([("door", 0.5, [0.4, 0.1, 0.6, 0.9])], *PORTRAIT)
    assert compose("fr", lay, facts=facts).startswith("Devant vous : une porte")


@pytest.mark.parametrize(
    "q,lang,intent",
    [
        ("Est-ce que la porte est ouverte ?", "fr", "navigate"),
        ("Is the door closed?", "en", "navigate"),
        ("D'accord, je vous remercie.", "fr", "chat"),
        ("I'll see you next time.", "en", "chat"),
        ("Au revoir", "fr", "chat"),
    ],
)
def test_real_test_questions_route_correctly(q: str, lang: str, intent: str) -> None:
    assert parse_query(q, lang).intent == intent


def test_goodbye_gets_a_goodbye(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    a = api.ask(dev, sid, "Bye!")
    assert a["mode"] == "chat" and a["text"].startswith("Bye.")


def test_unanswered_describe_question_uses_the_live_picture(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _install_vlm(api, "A bed with a patterned cover is in front of you.")
    _live(api, _portrait("blank_wall"))
    a = api.ask(dev, sid, "Here, what do we have?")
    assert a["text"] == "A bed with a patterned cover is in front of you."


# ------------------------------------------------------------------ second phone test (2026-11-10, 19:40-19:55)


@pytest.mark.parametrize(
    "q,intent",
    [
        ("Can I now move or I will hit something?", "navigate"),
        ("Okay, can I open this door? Follow up with me please.", "navigate"),
        ("Alright, I can feel it.", "general"),  # touch, not someone's emotion
        ("Is she happy?", "emotion"),
    ],
)
def test_second_phone_test_questions_route_correctly(q: str, intent: str) -> None:
    assert parse_query(q, "en").intent == intent


@pytest.mark.parametrize(
    "text",
    [
        "You can move. There are no objects directly in your path.",
        "Nothing is blocking you.",
        "The path looks free.",
        "Vous pouvez bouger, rien ne bloque.",
    ],
)
def test_free_path_claims_are_unsafe(text: str) -> None:
    assert contains_unsafe_claim(text)


def test_a_model_claiming_the_way_is_free_is_replaced_by_a_walking_answer(api: Api) -> None:
    _, dev = api.pair()
    sid = api.session(dev)
    _install_vlm(api, "You can move. There are no objects directly in your path.")
    _live(api, _portrait("blank_wall"))
    api.fakes["detector"].override = [("chair", 0.9, [0.35, 0.35, 0.65, 0.95])]
    a = api.ask(dev, sid, "So what do you think about this place?")
    assert "You can move" not in a["text"] and not contains_unsafe_claim(a["text"])
    assert any(r in ("unsafe_claim_blocked", "vlm_rejected:unsafe_claim") for r in a["reasons"])


def test_door_question_gets_a_focused_second_look(api: Api) -> None:
    """Live test: right in front of a door the general description said "can't tell if the door is open"."""
    _, dev = api.pair()
    sid = api.session(dev, language="fr")
    vlm = _install_vlm(api, "Ahead: a brown surface\nWay: cannot tell\nDoor: cannot tell", "closed")
    _live(api, _portrait("blank_wall"))
    api.fakes["detector"].override = [("door", 0.5, [0.2, 0.0, 0.8, 1.0])]
    a = api.ask(dev, sid, "La porte est tout est-il ouverte ?", "fr")
    assert a["intent"] == "navigate" and "door_check:closed" in a["reasons"]
    assert "La porte semble fermée" in a["text"]
    assert any("open (you can see through" in c[0] for c in vlm.calls)
