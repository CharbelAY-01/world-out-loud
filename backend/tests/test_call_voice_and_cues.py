"""Voice commands during a helper call, and the named / avoid-side obstacle cue."""

from __future__ import annotations

import numpy as np
import pytest

from app.services.navigation import avoid_side, build_layout, nearest_obstacle, obstacle_text
from app.services.safety.obstacle import BandReading, looming_avoid
from app.services.safety.policy import contains_unsafe_claim
from app.services.webrtc.call_voice import SR, CallUtteranceCutter, parse_call_command

PORTRAIT = (720, 1280)


@pytest.mark.parametrize(
    "text,cmd",
    [
        ("End call.", "end"),
        ("Hang up please", "end"),
        ("Raccroche", "end"),
        ("Termine l'appel", "end"),
        ("Mute", "mute"),
        ("End the call, please.", "end"),
        ("OK, hang up now.", "end"),
        ("Muted.", "mute"),
        ("Mute it", "mute"),
        ("Mute the call, please.", "mute"),
        ("Sourdine", "mute"),
        ("Un-mute.", "unmute"),
        ("Unmuted", "unmute"),
        ("Muted? I can't hear you", None),
        ("Mute my microphone", "mute"),
        ("Coupe mon micro", "mute"),
        ("Unmute", "unmute"),
        ("Réactive le micro", "unmute"),
        ("Can you see the door?", None),  # talking to the helper is never a command
        ("I want to end the call later, not now", None),
    ],
)
def test_call_commands(text: str, cmd: str | None) -> None:
    assert parse_call_command(text) == cmd


def _tone(s: float, amp: int = 9000) -> np.ndarray:
    t = np.arange(int(s * SR)) / SR
    return (amp * np.sin(2 * np.pi * 220 * t)).astype(np.int16)


def test_cutter_finds_a_short_command_and_ignores_long_talk() -> None:
    c = CallUtteranceCutter()
    silence = np.zeros(int(0.8 * SR), np.int16)
    out = c.feed_pcm(np.concatenate([silence, _tone(0.7), silence]))
    assert len(out) == 1 and out[0][:4] == b"RIFF"
    assert c.feed_pcm(np.concatenate([_tone(6.0), silence])) == [], (
        "a long sentence to the helper is not a command"
    )
    assert c.feed_pcm(np.concatenate([_tone(0.1), silence])) == [], "a click is not a command"


def test_named_cue_with_avoid_side_and_stop_level() -> None:
    class S:
        def __init__(self, dets):  # type: ignore[no-untyped-def]
            self.dets = dets

        def run_detection(self, bgr):  # type: ignore[no-untyped-def]
            from app.services.detection.engine import DetectionResult

            return [DetectionResult(lbl, sc, box, "t") for lbl, sc, box in self.dets], "t"

    img = np.zeros((1280, 720, 3), np.uint8)
    near = nearest_obstacle(S([("chair", 0.9, [0.35, 0.3, 0.6, 0.95])]), img)
    assert near is not None and near["label"] == "chair" and near["position"] == "ahead"
    assert near["avoid"] == "right", "chair a little left of centre, both sides free -> step right"
    very = nearest_obstacle(S([("person", 0.9, [0.3, 0.0, 0.7, 1.0])]), img)
    assert very is not None and very["level"] == 2
    assert nearest_obstacle(S([("chair", 0.9, [0.45, 0.6, 0.55, 0.7])]), img) is None, "far away: no cue"
    assert nearest_obstacle(S([("table", 0.9, [0.8, 0.5, 0.99, 0.8])]), img) is None, "a side table is normal"
    blocked_left = build_layout(
        [("chair", 0.9, [0.35, 0.3, 0.6, 0.95]), ("table", 0.9, [0.75, 0.4, 0.99, 0.95])], *PORTRAIT
    )
    assert avoid_side(blocked_left, blocked_left.side("ahead")[0]) == "left"


def test_cue_texts_are_short_and_never_claim_safety() -> None:
    cases = [
        {"level": 1, "position": "ahead", "label": "chair", "distance_m": 1.2, "avoid": "right"},
        {"level": 2, "position": "ahead", "label": "person", "distance_m": 0.6},
        {"level": 1, "position": "left"},
        {"level": 2, "position": "ahead", "avoid": "left"},
    ]
    en = [obstacle_text("en", c) for c in cases]
    assert en[0] == "Careful: a chair ahead, about 1 meter away. Step to your right, slowly."
    assert en[1] == "Stop! A person very close ahead."
    assert en[3] == "Stop! Something seems very close ahead. Step to your left, slowly."
    fr = [obstacle_text("fr", c) for c in cases]
    assert fr[0].startswith("Attention : une chaise devant vous") and "droite" in fr[0]
    for s in en + fr:
        assert not contains_unsafe_claim(s) and len(s) < 120


def test_looming_avoid_picks_the_quiet_side() -> None:
    bands = {
        "left": BandReading(0.05, 20.0),
        "ahead": BandReading(0.9, 1.1),
        "right": BandReading(0.7, 1.4),
    }
    assert looming_avoid(bands, "ahead") == "left"
    assert looming_avoid({**bands, "left": BandReading(None, None)}, "ahead") is None
