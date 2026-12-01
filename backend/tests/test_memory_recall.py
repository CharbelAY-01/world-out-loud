"""Memory recall: "the door I just passed" means the last minute; "did you see ...?" searches the whole memory."""

from __future__ import annotations

from tests.conftest import Api, scene_image


def _seen(api: Api, dev, sid, scene: str, then_wait_s: float) -> None:
    res = api.upload(dev, sid, scene_image(scene))
    assert res["status"] in ("kept", "refreshed"), res
    api.age_frames(sid, then_wait_s)


def test_just_passed_means_the_last_minute(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "room_204_door", 150)  # passed 3 minutes ago
    _seen(api, dev, sid, "salle_b12", 30)  # passed 30 s ago
    _seen(api, dev, sid, "blank_wall", 0)  # in view now
    a = api.ask(dev, sid, "What was written on the door I just passed?")
    assert "SALLE B12" in a["text"] and "ROOM 204" not in a["text"]


def test_just_passed_last_minute_beats_a_clearer_older_sign(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "exit_sign", 120)  # big clear sign, 2.5 minutes ago (no door)
    _seen(api, dev, sid, "salle_b12", 45)  # the door passed 45 s ago
    _seen(api, dev, sid, "blank_wall", 0)
    a = api.ask(dev, sid, "What was written on the door I just passed?")
    assert "SALLE B12" in a["text"] and "EXIT" not in a["text"], a["text"]


def test_just_passed_door_is_a_door_not_a_newer_sign(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "room_204_door", 80)  # the door, 2 minutes ago
    _seen(api, dev, sid, "elevator", 40)  # a sign (no door) 40 s ago
    _seen(api, dev, sid, "blank_wall", 0)
    a = api.ask(dev, sid, "What was written on the door I just passed?")
    assert "ROOM 204" in a["text"] and "ELEVATOR" not in a["text"], a["text"]


def test_just_passed_with_nothing_in_the_last_minute_still_remembers(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "room_204_door", 180)  # 3 minutes ago, nothing since but a wall
    _seen(api, dev, sid, "blank_wall", 0)
    a = api.ask(dev, sid, "What was written on the door I just passed?")
    assert "ROOM 204" in a["text"] and not a["abstained"]
    assert "3 minutes ago" in a["text"], "the user hears it was not a minute ago"


def test_did_you_see_the_door_before(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "room_204_door", 600)  # 10 minutes ago
    _seen(api, dev, sid, "blank_wall", 0)
    for q, lang in [("Did you see the door before?", "en"), ("Have you seen a door?", "en")]:
        a = api.ask(dev, sid, q, lang)
        assert not a["abstained"], a["text"]
        assert "door" in a["text"] and "10 minutes ago" in a["text"], a["text"]
    a = api.ask(dev, sid, "As-tu vu une porte avant ?", "fr")
    assert not a["abstained"] and "porte" in a["text"] and "10 minutes" in a["text"], a["text"]


def test_did_you_see_a_named_door_picks_that_door_not_the_newest(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "room_204_door", 300)  # the one asked about, 5 min ago
    _seen(api, dev, sid, "push_door", 20)  # another door, more recent
    _seen(api, dev, sid, "blank_wall", 0)
    a = api.ask(dev, sid, "Did you see the room 204 door?")
    assert not a["abstained"], a["text"]
    assert "ROOM 204" in a["text"] and "PUSH" not in a["text"], a["text"]


def test_did_you_see_exit_door_finds_the_exit_sign(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "exit_sign", 240)  # EXIT, 4 min ago
    _seen(api, dev, sid, "push_door", 20)  # a door without EXIT, more recent
    _seen(api, dev, sid, "blank_wall", 0)
    a = api.ask(dev, sid, "Did you see exit door?")
    assert not a["abstained"], a["text"]
    assert "EXIT" in a["text"] and "PUSH" not in a["text"], a["text"]


def test_crossing_question_without_a_live_view_is_refused_not_just_no_camera(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "blank_wall", 600)  # nothing current to look at
    for q, lang in [("Is it safe to cross?", "en"), ("Puis-je traverser ?", "fr")]:
        a = api.ask(dev, sid, q, lang)
        assert a["mode"] == "refusal" and a["abstained"], a
        assert "safe" not in a["text"].lower().replace("i can't make that judgement", "")


def test_did_you_see_something_never_seen_says_so(api: Api):
    _, dev = api.pair()
    sid = api.session(dev)
    _seen(api, dev, sid, "push_door", 0)
    a = api.ask(dev, sid, "Did you see an exit door?")
    assert a["abstained"], a["text"]
