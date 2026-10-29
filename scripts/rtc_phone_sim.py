"""Synthetic WebRTC "phone" for automated tests and demos without a physical phone.

A genuine aiortc peer: pairs as a device (or reuses a token), creates a consented session, streams rendered
sign scenes as camera video plus a 440 Hz tone as its (call) microphone over real WebRTC, optionally
auto-accepts the operator's call, and writes what it HEARD from the operator to a JSON status file.
This is a test substitute; it is NOT evidence that a real phone works.

    backend\\.venv\\Scripts\\python scripts\\rtc_phone_sim.py --base https://127.0.0.1:8443 --admin-password ... \\
        --auto-accept --status-file .dev-e2e/phone_sim.json --seconds 120
"""

from __future__ import annotations

import argparse
import asyncio
import fractions
import json
import ssl
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
# after a hang-up, audio already in flight / in the receiver jitter buffer (aiortc audio <= ~0.3 s)
TAIL_S = 0.5
sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))

import av  # noqa: E402
import cv2  # noqa: E402
import httpx  # noqa: E402
import numpy as np  # noqa: E402
import websockets  # noqa: E402
from aiortc import MediaStreamTrack, RTCPeerConnection, RTCSessionDescription  # noqa: E402
from aiortc.mediastreams import MediaStreamError  # noqa: E402
from generate import SCENES, render  # noqa: E402


class SceneVideo(MediaStreamTrack):
    kind = "video"

    def __init__(self, scenes: list[str], seconds_per_scene: float) -> None:
        super().__init__()
        by_id = {s.id: s for s in SCENES}
        self.frames = [cv2.resize(render(by_id[s], seed=i), (640, 360)) for i, s in enumerate(scenes)]
        self.per = max(1, int(15 * seconds_per_scene))
        self.n, self.start = 0, time.monotonic()

    async def recv(self) -> av.VideoFrame:
        self.n += 1
        await asyncio.sleep(max(0.0, self.start + self.n / 15 - time.monotonic()))
        f = av.VideoFrame.from_ndarray(self.frames[(self.n // self.per) % len(self.frames)], format="bgr24")
        f.pts, f.time_base = int(self.n * 6000), fractions.Fraction(1, 90000)
        return f


class Tone(MediaStreamTrack):
    kind = "audio"

    def __init__(self, hz: float) -> None:
        super().__init__()
        self.hz, self.pts, self.start = hz, 0, time.monotonic()

    async def recv(self) -> av.AudioFrame:
        await asyncio.sleep(max(0.0, self.start + self.pts / 48000 - time.monotonic()))
        t = (np.arange(960) + self.pts) / 48000
        f = av.AudioFrame.from_ndarray(
            (8000 * np.sin(2 * np.pi * self.hz * t)).astype(np.int16).reshape(1, -1),
            format="s16",
            layout="mono",
        )
        f.sample_rate, f.pts, f.time_base = 48000, self.pts, fractions.Fraction(1, 48000)
        self.pts += 960
        return f


async def run(a: argparse.Namespace) -> None:
    verify: Any = False if a.insecure else (a.ca or True)
    http = httpx.Client(base_url=a.base, verify=verify, timeout=20)
    admin = http.post("/api/v1/auth/login", json={"password": a.admin_password}).json()["token"]
    code = http.post("/api/v1/devices/pairing-codes", headers={"Authorization": f"Bearer {admin}"}).json()[
        "code"
    ]
    dev = http.post("/api/v1/devices/pair", json={"code": code, "name": "Synthetic test phone"}).json()[
        "token"
    ]
    sid = http.post(
        "/api/v1/sessions",
        headers={"Authorization": f"Bearer {dev}"},
        json={"language": a.language, "consent": True, "label": "Synthetic WebRTC phone"},
    ).json()["id"]
    status: dict[str, Any] = {
        "session_id": sid,
        "device_token_prefix": dev[:4],
        "call_states": [],
        "heard_peak_during_call": 0,
        "heard_peak_outside_call": 0,  # before any call, or more than TAIL_S after a call ended
        "heard_peak_hangup_tail": 0,  # first TAIL_S after a call ended: packets already in flight / jitter buffer
    }

    def save() -> None:
        if a.status_file:
            Path(a.status_file).write_text(json.dumps(status, indent=2), "utf-8")

    save()
    ws_url = a.base.replace("http", "ws", 1) + "/api/v1/rtc/signal"
    ssl_ctx: Any = None
    if ws_url.startswith("wss"):
        ssl_ctx = ssl.create_default_context(cafile=a.ca) if a.ca else ssl.create_default_context()
        if a.insecure:
            ssl_ctx.check_hostname, ssl_ctx.verify_mode = False, ssl.CERT_NONE
    pc = RTCPeerConnection()
    pc.addTrack(SceneVideo(a.scenes.split(","), a.seconds_per_scene))
    mic = pc.addTrack(Tone(440))
    call_state: dict[str, Any] = {"state": "idle", "left_active_at": None}

    @pc.on("track")
    def on_track(track: Any) -> None:
        async def pump() -> None:
            while True:
                try:
                    fr = await track.recv()
                except MediaStreamError:
                    return
                if track.kind != "audio":
                    continue
                peak = int(np.abs(fr.to_ndarray()).max())
                left = call_state["left_active_at"]
                if call_state["state"] == "active":
                    key = "heard_peak_during_call"
                elif left is not None and time.monotonic() - left < TAIL_S:
                    key = "heard_peak_hangup_tail"
                else:
                    key = "heard_peak_outside_call"
                status[key] = max(status[key], peak)

        asyncio.ensure_future(pump())

    async with websockets.connect(ws_url, ssl=ssl_ctx) as ws:
        await ws.send(json.dumps({"token": dev, "session_id": sid}))
        offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        await ws.send(json.dumps({"type": "offer", "sdp": pc.localDescription.sdp}))
        print(json.dumps({"session_id": sid, "device_token": dev}), flush=True)
        requested = False
        end = time.monotonic() + a.seconds
        while time.monotonic() < end:
            try:
                raw = await asyncio.wait_for(ws.recv(), 1.0)
            except TimeoutError:
                save()
                continue
            m = json.loads(raw)
            if m["type"] == "presence" and a.request_call and not requested and m.get("operators", 0) > 0:
                requested = True
                await asyncio.sleep(a.request_delay)
                await ws.send(json.dumps({"type": "call_request"}))
                status["requested_call"] = True
            if m["type"] == "answer":
                await pc.setRemoteDescription(RTCSessionDescription(sdp=m["sdp"], type="answer"))
            elif m["type"] == "call_state":
                if call_state["state"] == "active" and m["state"] != "active":
                    call_state["left_active_at"] = time.monotonic()
                call_state["state"] = m["state"]
                status["call_states"].append(m["state"])
                if m["state"] == "ringing" and m.get("initiator") == "operator" and a.auto_accept:
                    await ws.send(json.dumps({"type": "call_accept"}))
            elif m["type"] == "closed":
                status["closed"] = m.get("reason")
                break
            save()
    del mic
    await pc.close()
    save()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--admin-password", required=True)
    ap.add_argument("--ca", help="CA certificate to verify the server (from scripts/https_local_ca.py)")
    ap.add_argument("--insecure", action="store_true", help="skip TLS verification (tests only)")
    ap.add_argument("--language", default="en")
    ap.add_argument("--scenes", default="blank_wall,exit_sign,room_204_door")
    ap.add_argument("--seconds-per-scene", type=float, default=4.0)
    ap.add_argument("--seconds", type=float, default=90.0)
    ap.add_argument("--auto-accept", action="store_true")
    ap.add_argument("--request-call", action="store_true", help="ask for a person once an operator is online")
    ap.add_argument("--request-delay", type=float, default=2.0)
    ap.add_argument("--status-file")
    asyncio.run(run(ap.parse_args()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
