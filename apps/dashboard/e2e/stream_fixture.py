"""Synthetic phone for dashboard E2E tests: pairs a device, creates a consented session and streams a WebM file
over the real /api/v1/stream/ingest WebSocket at real-time pace (no physical phone involved).

    backend/.venv/Scripts/python.exe apps/dashboard/e2e/stream_fixture.py --base http://127.0.0.1:8011 \
        --password devpass --video .dev-dash/walk.webm --seconds 60

Prints one JSON line {"session_id": ...} once the server answered "ready", then keeps streaming.
This proves the server/dashboard half of the pipeline only; it is NOT evidence that a real phone works.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
import urllib.request

import websockets


def post(base: str, path: str, body: dict, token: str | None = None) -> dict:
    req = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST")
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read() or b"{}")


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8011")
    ap.add_argument("--password", default="devpass")
    ap.add_argument("--token", help="existing admin token (avoids the login rate limit)")
    ap.add_argument("--video", required=True)
    ap.add_argument("--seconds", type=float, default=60.0, help="duration of the video, used for pacing")
    ap.add_argument("--label", default="E2E synthetic stream")
    a = ap.parse_args()

    admin = a.token or post(a.base, "/api/v1/auth/login", {"password": a.password})["token"]
    code = post(a.base, "/api/v1/devices/pairing-codes", {}, admin)["code"]
    dev = post(a.base, "/api/v1/devices/pair", {"code": code, "name": "Synthetic test phone"})["token"]
    sess = post(a.base, "/api/v1/sessions", {"language": "en", "proactive_enabled": True, "consent": True, "label": a.label}, dev)
    data = open(a.video, "rb").read()
    chunk = 64 * 1024
    n = max(1, len(data) // chunk + 1)
    delay = a.seconds / n

    ws_url = a.base.replace("http", "ws", 1) + "/api/v1/stream/ingest"
    async with websockets.connect(ws_url, max_size=None) as ws:
        await ws.send(json.dumps({"token": dev, "session_id": sess["id"], "mime": "video/webm;codecs=vp8"}))
        ready = json.loads(await ws.recv())
        if ready.get("type") != "ready":
            print(json.dumps({"error": ready}), flush=True)
            return 1
        print(json.dumps({"session_id": sess["id"], "epoch": ready.get("epoch")}), flush=True)

        async def drain() -> None:
            try:
                async for _ in ws:
                    pass
            except websockets.ConnectionClosed:
                pass

        drainer = asyncio.create_task(drain())
        for i in range(0, len(data), chunk):
            await ws.send(data[i : i + chunk])
            now = time.time() * 1000
            # heartbeat only: no capture timestamp is sent, so the server reports ingest lag as unknown (honest)
            await ws.send(json.dumps({"type": "ping", "t": now}))
            await asyncio.sleep(delay)
        await asyncio.sleep(2)
        drainer.cancel()
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
