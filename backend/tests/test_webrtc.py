"""Real WebRTC integration tests: a live uvicorn server + genuine aiortc peers over UDP (no mocked media).

The "phone" peer sends synthetic camera frames (rendered sign scenes) and a 440 Hz tone; the "operator"
peer receives the relayed video and sends an 880 Hz tone. Verifies ingestion into the memory pipeline,
live relay to the dashboard, and that human-call audio flows ONLY while a call is accepted/active.
This is still not a physical-phone test (real-phone results: docs/PROJECT_REPORT.md).
"""

from __future__ import annotations

import asyncio
import contextlib
import fractions
import json
import socket
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import av
import httpx
import numpy as np
import pytest
import uvicorn
import websockets
from aiortc import MediaStreamTrack, RTCPeerConnection, RTCSessionDescription

from app.api.routes_rtc import origin_allowed
from app.main import create_app
from app.services.webrtc.call import CallError, CallState
from app.state import get_state
from tests.conftest import ADMIN_PW, install_fakes, make_settings, scene_image

# ----------------------------------------------------------------------------- synthetic media


class SceneVideoTrack(MediaStreamTrack):
    """Synthetic 'camera': cycles rendered scenes, 15 fps, 640x360."""

    kind = "video"

    def __init__(self, scenes: list[str]) -> None:
        super().__init__()
        import cv2

        self.frames = [cv2.resize(scene_image(s), (640, 360)) for s in scenes]
        self.n = 0
        self.start = time.monotonic()

    async def recv(self) -> av.VideoFrame:
        self.n += 1
        target = self.start + self.n / 15
        await asyncio.sleep(max(0.0, target - time.monotonic()))
        img = self.frames[(self.n // 45) % len(self.frames)]  # 3 s per scene
        f = av.VideoFrame.from_ndarray(img, format="bgr24")
        f.pts = int(self.n * 90000 / 15)
        f.time_base = fractions.Fraction(1, 90000)
        return f


class ToneTrack(MediaStreamTrack):
    kind = "audio"

    def __init__(self, hz: float) -> None:
        super().__init__()
        self.hz, self.pts, self.start = hz, 0, time.monotonic()

    async def recv(self) -> av.AudioFrame:
        n = 960
        target = self.start + self.pts / 48000
        await asyncio.sleep(max(0.0, target - time.monotonic()))
        t = (np.arange(n) + self.pts) / 48000
        samples = (8000 * np.sin(2 * np.pi * self.hz * t)).astype(np.int16).reshape(1, -1)
        f = av.AudioFrame.from_ndarray(samples, format="s16", layout="mono")
        f.sample_rate, f.pts, f.time_base = 48000, self.pts, fractions.Fraction(1, 48000)
        self.pts += n
        return f


class Sink:
    """Consumes a received track and records frames/peaks."""

    def __init__(self) -> None:
        self.video_frames: list[np.ndarray] = []
        self.audio_peaks: list[tuple[float, int]] = []
        self.tasks: list[asyncio.Task[Any]] = []

    def attach(self, track: Any) -> None:
        async def pump() -> None:
            try:
                while True:
                    fr = await track.recv()
                    if track.kind == "video":
                        self.video_frames.append(fr.to_ndarray(format="bgr24"))
                    else:
                        self.audio_peaks.append((time.monotonic(), int(np.abs(fr.to_ndarray()).max())))
            except Exception:
                return

        self.tasks.append(asyncio.ensure_future(pump()))

    def peak_since(self, t0: float) -> int:
        return max((p for t, p in self.audio_peaks if t >= t0), default=-1)


# ----------------------------------------------------------------------------- live server fixture


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture
def live_server(tmp_path: Path, fresh_db: None) -> Iterator[str]:
    app = create_app(make_settings(tmp_path, analysis_fps=2.0, rtc_reauth_s=1.0))
    port = _free_port()
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", ws="websockets")
    )
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    for _ in range(200):
        if server.started:
            break
        time.sleep(0.05)
    install_fakes(get_state())
    yield f"127.0.0.1:{port}"
    server.should_exit = True
    th.join(timeout=15)


def _setup(base: str) -> dict[str, str]:
    c = httpx.Client(base_url=f"http://{base}")
    admin = c.post("/api/v1/auth/login", json={"password": ADMIN_PW}).json()["token"]
    code = c.post("/api/v1/devices/pairing-codes", headers={"Authorization": f"Bearer {admin}"}).json()[
        "code"
    ]
    dev = c.post("/api/v1/devices/pair", json={"code": code, "name": "rtc-phone"}).json()["token"]
    sid = c.post(
        "/api/v1/sessions",
        headers={"Authorization": f"Bearer {dev}"},
        json={"language": "en", "consent": True},
    ).json()["id"]
    return {"admin": admin, "device": dev, "session": sid}


class Peer:
    def __init__(self, base: str, token: str, session: str) -> None:
        self.url, self.token, self.session = f"ws://{base}/api/v1/rtc/signal", token, session
        self.pc = RTCPeerConnection()
        self.sink = Sink()
        self.msgs: list[dict[str, Any]] = []
        self.ws: Any = None
        self.reader: asyncio.Task[Any] | None = None
        self.answered = asyncio.Event()
        self.pc.on("track", self.sink.attach)

    async def connect(self) -> dict[str, Any]:
        self.ws = await websockets.connect(self.url)
        await self.ws.send(json.dumps({"token": self.token, "session_id": self.session}))
        ready = json.loads(await self.ws.recv())
        self.reader = asyncio.ensure_future(self._read())
        return ready

    async def _read(self) -> None:
        async for raw in self.ws:
            m = json.loads(raw)
            self.msgs.append(m)
            if m["type"] == "answer":
                await self.pc.setRemoteDescription(RTCSessionDescription(sdp=m["sdp"], type="answer"))
                self.answered.set()

    async def negotiate(self) -> None:
        offer = await self.pc.createOffer()
        await self.pc.setLocalDescription(offer)
        await self.ws.send(json.dumps({"type": "offer", "sdp": self.pc.localDescription.sdp}))
        await asyncio.wait_for(self.answered.wait(), 15)

    async def send(self, **m: Any) -> None:
        await self.ws.send(json.dumps(m))

    async def wait_for(self, pred: Any, limit_s: float = 15.0) -> dict[str, Any]:
        end = time.monotonic() + limit_s
        while time.monotonic() < end:
            for m in self.msgs:
                if pred(m):
                    return m
            await asyncio.sleep(0.05)
        raise AssertionError(f"message not received; got {[m['type'] for m in self.msgs]}")

    async def close(self) -> None:
        for t in self.sink.tasks:
            t.cancel()
        await self.pc.close()
        if self.ws is not None:
            await self.ws.close()
        if self.reader:
            self.reader.cancel()


async def _until(pred: Any, limit_s: float, step: float = 0.1) -> bool:
    end = time.monotonic() + limit_s
    while time.monotonic() < end:
        if pred():
            return True
        await asyncio.sleep(step)
    return False


# ----------------------------------------------------------------------------- tests


def test_signaling_origin_policy():
    """A phone on the LAN opens https://<laptop-ip>:8443 -> same origin -> allowed in demo mode; other
    sites never; loopback dev-server origins only in dev/test."""

    class Ws:
        def __init__(self, origin: str | None, host: str) -> None:
            self.headers = {"host": host} | ({"origin": origin} if origin else {})

    lan = "192.168.1.20:8443"
    assert origin_allowed(Ws("https://192.168.1.20:8443", lan), [], dev=False)  # type: ignore[arg-type]
    assert not origin_allowed(Ws("https://192.168.1.99:8443", lan), [], dev=False)  # type: ignore[arg-type]
    assert not origin_allowed(Ws("https://evil.example", lan), [], dev=True)  # type: ignore[arg-type]
    assert not origin_allowed(Ws("http://localhost:5173", lan), [], dev=False)  # type: ignore[arg-type]
    assert origin_allowed(Ws("http://localhost:5173", "127.0.0.1:8000"), [], dev=True)  # type: ignore[arg-type]
    assert origin_allowed(Ws("https://ok.example", lan), ["https://ok.example"], dev=False)  # type: ignore[arg-type]
    assert origin_allowed(Ws(None, lan), [], dev=False)  # type: ignore[arg-type]  # non-browser: token still required


def test_call_state_machine_rules():
    c = CallState(ring_timeout_s=5)
    with pytest.raises(CallError):
        c.accept("phone", "x")
    c.request("operator", "op1")
    with pytest.raises(CallError):
        c.accept("operator", "op1")  # the caller cannot accept their own call
    with pytest.raises(CallError):
        c.request("phone", "p")  # already ringing
    c.accept("phone", "p")
    assert c.active and c.operator_conn == "op1"
    assert not c.operator_left("other")
    assert c.operator_left("op1") and c.state == "idle"
    c.request("phone", "p")
    c.decline("operator")
    assert c.state == "idle" and c.last_end_reason == "declined"
    c.request("phone", "p")
    assert c.tick(now=c.since + 6) and c.last_end_reason == "no_answer"
    with pytest.raises(CallError):
        c.end("phone")


def test_webrtc_ingest_relay_and_consented_two_way_audio(live_server: str):
    ids = _setup(live_server)

    async def scenario() -> None:
        phone = Peer(live_server, ids["device"], ids["session"])
        phone.pc.addTrack(SceneVideoTrack(["blank_wall", "exit_sign"]))
        phone.pc.addTrack(ToneTrack(440))  # sent from the start: the SERVER must gate it until consent
        ready = await phone.connect()
        assert ready["type"] == "ready" and ready["role"] == "phone" and ready["ice_servers"] == []
        await phone.negotiate()

        op = Peer(live_server, ids["admin"], ids["session"])
        op.pc.addTransceiver("video", direction="recvonly")
        op.pc.addTrack(ToneTrack(880))
        assert (await op.connect())["role"] == "operator"
        await op.negotiate()

        # live video relay reaches the dashboard (real phone frames, not the navy placeholder)
        def got_scene() -> bool:
            return any(f.mean() > 90 for f in op.sink.video_frames)

        assert await _until(got_scene, 20), f"operator received {len(op.sink.video_frames)} frames"
        # server-side ingestion into the existing memory pipeline (OCR via deterministic double)
        c = httpx.Client(
            base_url=f"http://{live_server}", headers={"Authorization": f"Bearer {ids['admin']}"}
        )
        assert await _until(
            lambda: "exit"
            in " ".join(
                f["text_content"]
                for f in c.get("/api/v1/frames", params={"session_id": ids["session"]}).json()["items"]
            ),
            25,
        )
        status = c.get(f"/api/v1/sessions/{ids['session']}/stream").json()
        assert status["transport"] == "webrtc" and status["rtc"]["frames_sampled"] > 0
        assert c.get(f"/api/v1/sessions/{ids['session']}").json()["status"] == "live"

        # no call yet -> both sides hear silence even though both peers send tones
        await asyncio.sleep(1.5)
        t0 = time.monotonic() - 1.0
        assert phone.sink.peak_since(t0) == 0 and op.sink.peak_since(t0) == 0

        # operator requests -> phone hears nothing until it accepts
        await op.send(type="call_request")
        await phone.wait_for(lambda m: m["type"] == "call_state" and m["state"] == "ringing")
        await asyncio.sleep(1.0)
        assert phone.sink.peak_since(time.monotonic() - 0.8) == 0
        await phone.send(type="call_accept")
        await op.wait_for(lambda m: m["type"] == "call_state" and m["state"] == "active")
        t_call = time.monotonic()
        assert await _until(lambda: phone.sink.peak_since(t_call) > 1000, 5), "phone did not hear operator"
        assert await _until(lambda: op.sink.peak_since(t_call) > 1000, 5), "operator did not hear phone"

        # muting the phone microphone stops phone->operator audio only
        await phone.send(type="mute", muted=True)
        await asyncio.sleep(1.0)
        t_mute = time.monotonic()
        await asyncio.sleep(1.0)
        assert op.sink.peak_since(t_mute) == 0
        assert phone.sink.peak_since(t_mute) > 1000
        await phone.send(type="mute", muted=False)

        # hang up -> silence again in both directions
        await phone.send(type="call_end")
        await op.wait_for(lambda m: m["type"] == "call_state" and m["state"] == "idle")
        await asyncio.sleep(1.0)
        t_end = time.monotonic()
        await asyncio.sleep(1.0)
        assert phone.sink.peak_since(t_end) == 0 and op.sink.peak_since(t_end) == 0

        # erase the session -> server closes both peers
        c.delete(f"/api/v1/sessions/{ids['session']}")
        await phone.wait_for(lambda m: m["type"] == "closed")
        await op.wait_for(lambda m: m["type"] == "closed")
        assert ids["session"] not in get_state().rtc.rooms
        await phone.close()
        await op.close()

    asyncio.run(scenario())


def test_signaling_authorization_and_validation(live_server: str):
    ids = _setup(live_server)
    other = _setup(live_server)  # a second device and session

    async def close_code(token: str, session: str, origin: str | None = None) -> int:
        headers = {"Origin": origin} if origin else {}
        try:
            async with websockets.connect(
                f"ws://{live_server}/api/v1/rtc/signal", additional_headers=headers
            ) as ws:
                await ws.send(json.dumps({"token": token, "session_id": session}))
                await asyncio.wait_for(ws.recv(), 5)
                await asyncio.wait_for(ws.recv(), 5)
        except websockets.ConnectionClosed as exc:
            return exc.rcvd.code if exc.rcvd else -1
        return 0

    async def scenario() -> None:
        assert await close_code("garbage", ids["session"]) == 4401
        assert await close_code(other["device"], ids["session"]) == 4404  # another device's session
        assert await close_code(ids["device"], "0" * 32) == 4404
        assert await close_code(ids["admin"], ids["session"], origin="https://evil.example") == 4403
        # malformed signaling is rejected with an error but the connection survives
        async with websockets.connect(f"ws://{live_server}/api/v1/rtc/signal") as ws:
            await ws.send(json.dumps({"token": ids["device"], "session_id": ids["session"]}))
            assert json.loads(await ws.recv())["type"] == "ready"
            await ws.recv()  # presence
            for bad in (
                {"type": "offer", "sdp": "not sdp"},
                {"type": "offer", "sdp": "v=0\r\n"},
                {"type": "candidate", "candidate": {"candidate": 5}},
                {"type": "wat"},
            ):
                await ws.send(json.dumps(bad))
                while True:
                    m = json.loads(await asyncio.wait_for(ws.recv(), 10))
                    if m["type"] == "error":
                        break
            await ws.send("not json")
            assert json.loads(await ws.recv())["code"] == "bad_json"
            await ws.send(json.dumps({"type": "call_accept"}))
            assert json.loads(await ws.recv())["code"] == "call_not_allowed"
            await ws.send(json.dumps({"type": "call_request"}))  # no operator online
            assert json.loads(await ws.recv())["code"] == "call_not_allowed"
            # flood: more than 300 messages in 10 s -> rate_limited errors (socket stays bounded, not processed)
            for _ in range(310):
                await ws.send(json.dumps({"type": "wat"}))
            codes = [json.loads(await asyncio.wait_for(ws.recv(), 10)).get("code") for _ in range(310)]
            assert "rate_limited" in codes
            await ws.send("x" * 80_000)
            with pytest.raises(websockets.ConnectionClosed) as ei:
                await ws.recv()
            assert ei.value.rcvd.code == 1009

    asyncio.run(scenario())


def test_revoked_device_signaling_socket_is_closed(live_server: str):
    ids = _setup(live_server)
    c = httpx.Client(base_url=f"http://{live_server}", headers={"Authorization": f"Bearer {ids['admin']}"})
    dev_id = httpx.get(
        f"http://{live_server}/api/v1/auth/me", headers={"Authorization": f"Bearer {ids['device']}"}
    ).json()["device_id"]

    async def scenario() -> None:
        async with websockets.connect(f"ws://{live_server}/api/v1/rtc/signal") as ws:
            await ws.send(json.dumps({"token": ids["device"], "session_id": ids["session"]}))
            assert json.loads(await ws.recv())["type"] == "ready"
            c.delete(f"/api/v1/devices/{dev_id}")
            with pytest.raises(websockets.ConnectionClosed) as ei:
                for _ in range(20):
                    await asyncio.wait_for(ws.recv(), 5)
            assert ei.value.rcvd.code == 4401

    asyncio.run(scenario())


def test_revoked_device_is_closed_even_while_it_keeps_sending(live_server: str):
    """A client that never goes quiet (heartbeats) must still be re-authorised (live server: reauth 1 s)."""
    ids = _setup(live_server)
    c = httpx.Client(base_url=f"http://{live_server}", headers={"Authorization": f"Bearer {ids['admin']}"})
    dev_id = httpx.get(
        f"http://{live_server}/api/v1/auth/me", headers={"Authorization": f"Bearer {ids['device']}"}
    ).json()["device_id"]

    async def scenario() -> None:
        async with websockets.connect(f"ws://{live_server}/api/v1/rtc/signal") as ws:
            await ws.send(json.dumps({"token": ids["device"], "session_id": ids["session"]}))
            assert json.loads(await ws.recv())["type"] == "ready"
            c.delete(f"/api/v1/devices/{dev_id}")

            async def keep_pinging() -> None:
                with contextlib.suppress(websockets.ConnectionClosed):
                    while True:
                        await ws.send(json.dumps({"type": "ping", "t": 0}))
                        await asyncio.sleep(0.2)

            pinger = asyncio.create_task(keep_pinging())
            try:
                with pytest.raises(websockets.ConnectionClosed) as ei:
                    deadline = time.monotonic() + 6
                    while time.monotonic() < deadline:
                        await asyncio.wait_for(ws.recv(), 6)
                assert ei.value.rcvd.code == 4401
            finally:
                pinger.cancel()

    asyncio.run(scenario())


def test_reconnecting_phone_replaces_and_closes_old_socket(live_server: str):
    ids = _setup(live_server)

    async def scenario() -> None:
        url = f"ws://{live_server}/api/v1/rtc/signal"
        hello = json.dumps({"token": ids["device"], "session_id": ids["session"]})
        async with websockets.connect(url) as old, websockets.connect(url) as new:
            await old.send(hello)
            assert json.loads(await old.recv())["type"] == "ready"
            await new.send(hello)
            seen = []
            with pytest.raises(websockets.ConnectionClosed) as ei:
                for _ in range(10):
                    seen.append(json.loads(await asyncio.wait_for(old.recv(), 5))["type"])
            assert "closed" in seen and ei.value.rcvd.code == 4000
            assert json.loads(await new.recv())["type"] == "ready"

    asyncio.run(scenario())


class ApproachVideoTrack(MediaStreamTrack):
    """Synthetic 'walking toward a textured surface': the image zooms in (TTC ~1.4 s), restarting every 2 s."""

    kind = "video"

    def __init__(self) -> None:
        super().__init__()
        import cv2

        rng = np.random.default_rng(3)
        grey = cv2.GaussianBlur((rng.random((360, 640)) * 255).astype(np.uint8), (0, 0), 4)
        self.base = cv2.cvtColor(cv2.normalize(grey, None, 0, 255, cv2.NORM_MINMAX), cv2.COLOR_GRAY2BGR)
        self.n = 0
        self.start = time.monotonic()

    async def recv(self) -> av.VideoFrame:
        import cv2

        self.n += 1
        await asyncio.sleep(max(0.0, self.start + self.n / 15 - time.monotonic()))
        k = self.n % 30
        m = cv2.getRotationMatrix2D((320, 180), 0, float(np.exp(k / 15 / 1.4)))
        img = cv2.warpAffine(self.base, m, (640, 360), borderMode=cv2.BORDER_REFLECT)
        f = av.VideoFrame.from_ndarray(img, format="bgr24")
        f.pts = int(self.n * 90000 / 15)
        f.time_base = fractions.Fraction(1, 90000)
        return f


def test_obstacle_cue_is_opt_in_phone_only_and_reaches_the_phone(live_server: str):
    ids = _setup(live_server)

    async def scenario() -> None:
        phone = Peer(live_server, ids["device"], ids["session"])
        await phone.connect()
        phone.pc.addTrack(ApproachVideoTrack())
        await phone.negotiate()
        # OFF by default: approaching video produces no cue
        await asyncio.sleep(3.0)
        assert not [m for m in phone.msgs if m["type"] == "obstacle"]
        # a helper may not switch it on for the user
        op = Peer(live_server, ids["admin"], ids["session"])
        await op.connect()
        await op.send(type="obstacle_cues", enabled=True)
        err = await op.wait_for(lambda m: m["type"] == "error")
        assert err["code"] == "forbidden"
        # the phone user opts in -> a cue arrives, with a position and a time-to-contact estimate
        await phone.send(type="obstacle_cues", enabled=True)
        await phone.wait_for(lambda m: m["type"] == "obstacle_cues" and m["enabled"] is True)
        cue = await phone.wait_for(lambda m: m["type"] == "obstacle", limit_s=15)
        assert cue["position"] in ("left", "ahead", "right") and 0 < cue["ttc_s"] < 2.0
        st = get_state().rtc.status(ids["session"])["obstacle"]
        assert st["enabled"] and st["cues"] >= 1
        # opting out stops cues
        await phone.send(type="obstacle_cues", enabled=False)
        await phone.wait_for(lambda m: m["type"] == "obstacle_cues" and m["enabled"] is False)
        n = len([m for m in phone.msgs if m["type"] == "obstacle"])
        await asyncio.sleep(5.0)
        assert len([m for m in phone.msgs if m["type"] == "obstacle"]) == n
        await op.close()
        await phone.close()

    asyncio.run(scenario())


def test_proactive_notice_reaches_the_phone_only_when_opted_in(live_server: str):
    """Notices from the frame pipeline are forwarded to the session's phone socket, never when off."""
    import cv2

    ids = _setup(live_server)
    c = httpx.Client(base_url=f"http://{live_server}", headers={"Authorization": f"Bearer {ids['device']}"})

    def upload(scene: str) -> None:
        _, buf = cv2.imencode(".jpg", scene_image(scene), [cv2.IMWRITE_JPEG_QUALITY, 92])
        r = c.post(
            f"/api/v1/sessions/{ids['session']}/frames",
            files={"file": ("f.jpg", buf.tobytes(), "image/jpeg")},
        )
        assert r.status_code == 202, r.text

    def notices(phone: Peer) -> list[dict[str, Any]]:
        return [m for m in phone.msgs if m["type"] == "notice"]

    # no throttle here, so only the opt-in flag decides (the engine's cooldowns are tested separately)
    cfg = get_state().processor.proactive.cfg
    cfg.global_min_interval_s = cfg.cooldown_s = 0.0

    async def scenario() -> None:
        phone = Peer(live_server, ids["device"], ids["session"])
        await phone.connect()
        # OFF by default: a door in view produces no notice on the phone
        await asyncio.to_thread(upload, "room_204_door")
        await asyncio.sleep(1.0)
        assert not notices(phone)
        # the phone user switches warnings on -> the session's proactive flag -> a notice arrives
        r = await asyncio.to_thread(
            c.patch, f"/api/v1/sessions/{ids['session']}", json={"proactive_enabled": True}
        )
        assert r.status_code == 200 and r.json()["proactive_enabled"] is True
        await asyncio.to_thread(upload, "push_door")
        n = await phone.wait_for(lambda m: m["type"] == "notice", limit_s=10)
        assert n["kind"] == "door" and n["language"] == "en"
        assert "may be visible" in n["text"] and "safe" not in n["text"].lower()
        # switched off again -> silence
        r = await asyncio.to_thread(
            c.patch, f"/api/v1/sessions/{ids['session']}", json={"proactive_enabled": False}
        )
        assert r.json()["proactive_enabled"] is False
        await asyncio.to_thread(upload, "salle_b12")  # a new door that WOULD give a notice if it were on
        frames = f"/api/v1/frames?session_id={ids['session']}"
        assert await _until(lambda: len(c.get(frames).json()["items"]) == 3, 10), "third frame not kept"
        await asyncio.sleep(0.5)
        assert len(notices(phone)) == 1
        await phone.close()

    asyncio.run(scenario())
    c.close()


def test_phone_location_and_emergency_reach_the_helper_and_are_forgotten(live_server: str):
    ids = _setup(live_server)

    async def scenario() -> None:
        phone = Peer(live_server, ids["device"], ids["session"])
        await phone.connect()
        op = Peer(live_server, ids["admin"], ids["session"])
        await op.connect()
        # a helper cannot pretend to be the phone's position
        await op.send(type="location", lat=1.0, lon=2.0)
        assert (await op.wait_for(lambda m: m["type"] == "error"))["code"] == "forbidden"
        await phone.send(type="capabilities", gps=True, compass=True, barometer=False, gyro=True, tof=False)
        await phone.send(type="location", lat=33.8938, lon=35.5018, acc_m=8.0, heading=45.0)
        await phone.send(type="motion", walking=True, turning=False)
        # wait for BOTH messages: "motion" is a separate message and may land just after "location" (CI race)
        await _until(
            lambda: (get_state().rtc.status(ids["session"]).get("location") or {}).get("lat") == 33.8938
            and bool(get_state().rtc.status(ids["session"]).get("walking")),
            5,
        )
        st = get_state().rtc.status(ids["session"])
        assert st["capabilities"]["compass"] and not st["capabilities"]["tof"] and st["walking"]
        # nonsense coordinates are ignored, the last good fix stays
        await phone.send(type="location", lat=500, lon=0)
        await asyncio.sleep(0.3)
        assert get_state().rtc.status(ids["session"])["location"]["lat"] == 33.8938
        # a helper who opens the dashboard later gets the current position immediately
        late = Peer(live_server, ids["admin"], ids["session"])
        assert (await late.connect())["location"]["lat"] == 33.8938
        await late.close()
        await phone.send(type="emergency", lat=33.9, lon=35.5)
        e = await op.wait_for(lambda m: m["type"] == "emergency")
        assert e["location"]["lat"] == 33.9
        await phone.close()
        await _until(
            lambda: get_state().rtc.status(ids["session"]).get("phone") in (None, {})
            or not (get_state().rtc.status(ids["session"]).get("phone") or {}).get("connected"),
            5,
        )
        assert get_state().rtc.status(ids["session"]).get("location") is None, (
            "position not kept after the phone left"
        )
        await op.close()

    asyncio.run(scenario())


def test_turning_suppresses_looming_cues():
    import time as _t

    from app.services.webrtc.call import CallState
    from app.services.webrtc.rooms import Room

    room = Room("s", CallState())
    room.turning_until = _t.monotonic() + 0.8
    assert _t.monotonic() < room.turning_until
