"""WebRTC signaling over an authenticated WebSocket (WSS behind HTTPS). Carries SDP/ICE and call control
only - never media. Media flows over DTLS-SRTP inside the WebRTC peer connections.

Protocol (JSON text frames):
1. client -> {"token", "session_id"}                     (first message; tokens are never put in URLs)
2. server -> {"type":"ready", role, conn_id, ice_servers, operator_name, call, phone}
3. client -> {"type":"offer","sdp"}       server -> {"type":"answer","sdp"}
   client -> {"type":"candidate","candidate":{candidate,sdpMid,sdpMLineIndex}}   (trickle ICE, client->server)
4. client -> {"type":"call_request"|"call_accept"|"call_decline"|"call_end"}
   server -> {"type":"call_state", state, initiator, duration_s, last_end_reason, operator_name}
5. client -> {"type":"mute","muted":bool}, {"type":"ping","t"}
   server -> {"type":"presence"...}, {"type":"connection","state"}, {"type":"error","code","message"},
             {"type":"closed","reason"}
Role is derived from the token: a paired device is the ``phone`` of ITS OWN session only; the dashboard admin
is an ``operator``. Close codes: 4401 unauthorized, 4403 forbidden origin, 4404 session not found/not owned,
4409 session ended, 4429 too many viewers, 1009 message too large.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.api.deps import resolve_token
from app.api.routes_system import _auth_ws
from app.database.base import db_session
from app.models.orm import StreamSession
from app.services.webrtc.call import Role
from app.services.webrtc.nat import advertised_ip
from app.services.webrtc.rooms import Participant, SignalError
from app.state import get_state

router = APIRouter(tags=["webrtc"])
logger = logging.getLogger("wol.rtc")


def _is_loopback_origin(origin: str) -> bool:
    host = origin.split("://", 1)[-1].split("/", 1)[0].rsplit(":", 1)[0]
    return host in ("localhost", "127.0.0.1", "[::1]")


def origin_allowed(ws: WebSocket, allowed: list[str], dev: bool = False) -> bool:
    """Reject cross-site WebSocket hijacking: browsers always send Origin; it must be this server or an
    explicitly allowed dev origin. Non-browser clients (tests, tools) send no Origin and still need a token."""
    origin = ws.headers.get("origin")
    if origin is None:
        return True
    host = ws.headers.get("host", "")
    if origin in allowed or origin.split("://", 1)[-1] == host:
        return True
    # dev servers proxy /api with changeOrigin (Host is rewritten): accept loopback pages in dev/test only
    return dev and _is_loopback_origin(origin)


@router.websocket("/api/v1/rtc/signal")
async def rtc_signal(ws: WebSocket) -> None:
    st = get_state()
    await ws.accept()
    if not origin_allowed(ws, st.settings.cors_origins, dev=st.settings.env in ("dev", "test")):
        await ws.close(code=4403, reason="origin not allowed")
        return
    p_auth, hello = await _auth_ws(ws)
    if p_auth is None:
        await ws.close(code=4401, reason="unauthorized")
        return
    sid = str(hello.get("session_id", ""))[:64]
    with db_session() as db:
        sess = db.get(StreamSession, sid)
        if sess is None or (p_auth.role == "device" and sess.device_id != p_auth.device_id):
            await ws.close(code=4404, reason="session not found")
            return
        if sess.status == "ended" and not sess.is_demo:
            await ws.close(code=4409, reason="session ended")
            return
    role: Role = "phone" if p_auth.role == "device" else "operator"
    send_lock = asyncio.Lock()

    async def send(msg: dict[str, Any]) -> None:
        async with send_lock:
            await ws.send_text(json.dumps(msg))

    try:

        async def close_ws(code: int, reason: str) -> None:
            await ws.close(code=code, reason=reason)

        participant: Participant = await st.rtc.join(sid, role, send, close_ws)
    except SignalError as exc:
        await ws.close(code=4429, reason=str(exc))
        return
    if st.settings.rtc_udp_ports:  # container mode: answer with the laptop address this client reached
        participant.advertise_ip = advertised_ip(ws.headers.get("host"), st.settings.rtc_advertise_ip)
    token = str(hello.get("token", ""))
    # re-authorise on a fixed schedule, NOT only when the socket is idle: a client that keeps sending
    # (heartbeats, candidates) must not escape revocation
    reauth_at = time.monotonic() + st.settings.rtc_reauth_s
    try:
        while True:
            raw: str | None = None
            with contextlib.suppress(TimeoutError):
                raw = await asyncio.wait_for(
                    ws.receive_text(), timeout=max(0.0, reauth_at - time.monotonic())
                )
            if time.monotonic() >= reauth_at:
                with db_session() as db:
                    still_valid = resolve_token(db, token) is not None
                if not still_valid:  # device revoked / admin token expired while connected
                    await ws.close(code=4401, reason="credentials revoked")
                    break
                reauth_at = time.monotonic() + st.settings.rtc_reauth_s
            if raw is None:
                continue
            if len(raw) > st.settings.rtc_max_message_bytes:
                await ws.close(code=1009, reason="message too large")
                break
            try:
                msg = json.loads(raw)
                if not isinstance(msg, dict):
                    raise SignalError("bad_message", "expected a JSON object")
                await st.rtc.handle(participant, msg)
            except json.JSONDecodeError:
                await send({"type": "error", "code": "bad_json", "message": "invalid JSON"})
            except SignalError as exc:
                await send({"type": "error", "code": exc.code, "message": str(exc)})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.shield(st.rtc.leave(participant))
