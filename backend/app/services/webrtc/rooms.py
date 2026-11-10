"""WebRTC rooms: one room per session, one phone participant and up to N dashboard operators.

Topology (all media through the Python server, see docs/architecture/DECISIONS.md D-1):

    phone  --(video, call audio)-->  server  --(video relay, call audio)-->  dashboard
    phone  <--(operator voice)------  server  <--(operator mic)-------------  dashboard

* Browsers always make the offer; the server always answers (no glare). A new offer from the same
  participant replaces its peer connection (used for reconnects and ICE restarts).
* Phone video is decoded once; every frame is fanned out to viewers' ``ForwardedVideoTrack`` queues and
  sampled at ``analysis_fps`` into the existing frame-analysis pipeline (OCR/objects/memory).
* Human-call audio is forwarded only while the call is ``active``; the phone's microphone is forwarded only
  after the phone user's own request/accept. Nothing is recorded: audio frames are never stored.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import numpy as np
from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
from aiortc.mediastreams import MediaStreamError
from aiortc.sdp import candidate_from_sdp

from app.services.safety.obstacle import ObstacleDetector
from app.services.webrtc.call import CallError, CallState, Role
from app.services.webrtc.tracks import ForwardedAudioTrack, ForwardedVideoTrack

logger = logging.getLogger("wol.rtc")

Send = Callable[[dict[str, Any]], Awaitable[None]]
MAX_SDP_BYTES = 64 * 1024


class SignalError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(eq=False)
class Participant:
    role: Role
    session_id: str
    send: Send
    close_ws: Callable[[int, str], Awaitable[None]] | None = None
    conn_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    pc: RTCPeerConnection | None = None
    out_audio: ForwardedAudioTrack | None = None
    out_video: ForwardedVideoTrack | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    tasks: set[asyncio.Task[Any]] = field(default_factory=set)
    connection_state: str = "new"
    mic_muted: bool = False
    audio_frames_in: int = 0
    msg_times: list[float] = field(default_factory=list)


@dataclass(eq=False)
class Room:
    session_id: str
    call: CallState
    phone: Participant | None = None
    operators: dict[str, Participant] = field(default_factory=dict)
    latest_frame: tuple[np.ndarray, datetime] | None = None
    last_sample: float = 0.0
    video_frames_in: int = 0
    frames_sampled: int = 0
    first_frame_at: float | None = None
    phone_connected_at: float | None = None
    phone_video_live: bool = False
    # opt-in "possible obstacle close ahead" cue (the phone user switches it on; OFF by default)
    obstacle_enabled: bool = False
    obstacle: ObstacleDetector = field(default_factory=ObstacleDetector)
    last_obstacle_sample: float = 0.0
    obstacle_busy: bool = False

    def participants(self) -> list[Participant]:
        return ([self.phone] if self.phone else []) + list(self.operators.values())


class RtcManager:
    def __init__(
        self,
        *,
        ice_servers: list[str],
        analysis_fps: float,
        max_viewers: int,
        viewer_fps: float,
        ring_timeout_s: float,
        operator_name: str,
        on_frame: Callable[[str, np.ndarray, datetime], None],
        on_phone_state: Callable[[str, bool], None],
        publish: Callable[..., None],
        obstacle_fps: float = 5.0,
    ) -> None:
        self.ice_servers = ice_servers
        self.analysis_interval = 1.0 / max(0.1, analysis_fps)
        self.max_viewers = max_viewers
        self.viewer_fps = viewer_fps
        self.ring_timeout_s = ring_timeout_s
        self.operator_name = operator_name
        self.on_frame = on_frame
        self.on_phone_state = on_phone_state
        self.publish = publish
        self.obstacle_interval = 1.0 / max(0.5, obstacle_fps)
        self.rooms: dict[str, Room] = {}
        self._ticker: asyncio.Task[None] | None = None

    # ------------------------------------------------------------------ lifecycle
    def start(self) -> None:
        if self._ticker is None:
            self._ticker = asyncio.get_running_loop().create_task(self._tick_loop())

    async def stop(self) -> None:
        if self._ticker:
            self._ticker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._ticker
        for sid in list(self.rooms):
            await self.close_room(sid, reason="server_shutdown")

    async def _tick_loop(self) -> None:
        while True:
            await asyncio.sleep(1.0)
            for room in list(self.rooms.values()):
                if room.call.tick():
                    await self._call_changed(room)

    def room(self, session_id: str) -> Room:
        if session_id not in self.rooms:
            self.rooms[session_id] = Room(session_id, CallState(ring_timeout_s=self.ring_timeout_s))
        return self.rooms[session_id]

    # ------------------------------------------------------------------ membership
    async def join(
        self,
        session_id: str,
        role: Role,
        send: Send,
        close_ws: Callable[[int, str], Awaitable[None]] | None = None,
    ) -> Participant:
        room = self.room(session_id)
        p = Participant(role=role, session_id=session_id, send=send, close_ws=close_ws)
        p.out_audio = ForwardedAudioTrack(label=f"to-{role}")
        if role == "phone":
            if room.phone is not None:  # a newer phone connection replaces the old one (reconnect)
                old = room.phone
                room.phone = None
                await self._close_participant(room, old, notify="replaced")
            room.phone = p
        else:
            if len(room.operators) >= self.max_viewers:
                raise SignalError("too_many_viewers", "too many dashboard viewers for this session")
            p.out_video = ForwardedVideoTrack(max_fps=self.viewer_fps)
            room.operators[p.conn_id] = p
        await p.send(
            {
                "type": "ready",
                "role": role,
                "session_id": session_id,
                "conn_id": p.conn_id,
                "ice_servers": [{"urls": u} for u in self.ice_servers],
                "operator_name": self.operator_name,
                "call": room.call.snapshot(),
                "phone": self._phone_summary(room),
            }
        )
        await self._broadcast_presence(room)
        return p

    async def leave(self, p: Participant) -> None:
        room = self.rooms.get(p.session_id)
        if room is None:
            return
        if p.role == "phone" and room.phone is p:
            room.phone = None
            room.obstacle_enabled = False  # the next connection opts in again explicitly
            room.obstacle.reset()
            if room.call.phone_left():
                await self._call_changed(room)
        elif p.role == "operator" and room.operators.pop(p.conn_id, None) is not None:
            if room.call.operator_left(p.conn_id):
                await self._call_changed(room)
        await self._close_participant(room, p, notify=None)
        await self._broadcast_presence(room)
        if not room.participants():
            self.rooms.pop(p.session_id, None)

    async def close_room(self, session_id: str, reason: str) -> None:
        """Session ended/erased: hang up, close every peer connection, forget the room."""
        room = self.rooms.pop(session_id, None)
        if room is None:
            return
        for p in room.participants():
            with contextlib.suppress(Exception):
                await p.send({"type": "closed", "reason": reason})
            await self._close_participant(room, p, notify=None)
        if room.phone_video_live:
            self.on_phone_state(session_id, False)

    async def _close_participant(self, room: Room, p: Participant, notify: str | None) -> None:
        if notify:
            with contextlib.suppress(Exception):
                await p.send({"type": "closed", "reason": notify})
            if p.close_ws is not None:  # e.g. a newer phone connection replaced this one
                with contextlib.suppress(Exception):
                    await p.close_ws(4000, notify)
        for t in list(p.tasks):
            t.cancel()
        if p.pc is not None:
            with contextlib.suppress(Exception):
                await p.pc.close()
            p.pc = None
        if p.role == "phone" and room.phone_video_live and room.phone is None:
            room.phone_video_live = False
            self.on_phone_state(room.session_id, False)
            self.publish(
                "stream_status",
                session_id=room.session_id,
                live=False,
                status="interrupted",
                transport="webrtc",
            )

    # ------------------------------------------------------------------ signaling
    def _check_rate(self, p: Participant) -> None:
        now = time.monotonic()
        p.msg_times = [t for t in p.msg_times if now - t < 10.0]
        if len(p.msg_times) >= 300:
            raise SignalError("rate_limited", "too many signaling messages")
        p.msg_times.append(now)

    async def handle(self, p: Participant, msg: dict[str, Any]) -> None:
        self._check_rate(p)
        kind = msg.get("type")
        room = self.room(p.session_id)
        if kind == "offer":
            await self._negotiate(room, p, msg.get("sdp"))
        elif kind == "candidate":
            await self._add_candidate(p, msg.get("candidate"))
        elif kind in ("call_request", "call_accept", "call_decline", "call_end"):
            await self._call_action(room, p, kind)
        elif kind == "mute":
            p.mic_muted = bool(msg.get("muted"))
            await self._broadcast(room, {"type": "mute", "role": p.role, "muted": p.mic_muted})
        elif kind == "obstacle_cues":
            if p.role != "phone":
                raise SignalError("forbidden", "only the phone user can switch obstacle cues")
            room.obstacle_enabled = bool(msg.get("enabled"))
            room.obstacle.reset()
            await p.send({"type": "obstacle_cues", "enabled": room.obstacle_enabled})
        elif kind == "ping":
            await p.send({"type": "pong", "t": msg.get("t"), "server_ms": time.time() * 1000})
        else:
            raise SignalError("bad_message", f"unknown message type {kind!r}")

    async def _negotiate(self, room: Room, p: Participant, sdp: Any) -> None:
        if not isinstance(sdp, str) or len(sdp.encode()) > MAX_SDP_BYTES or not sdp.startswith("v=0"):
            raise SignalError("bad_sdp", "offer must be an SDP string")
        has_video = "m=video" in sdp
        if p.role == "phone" and not has_video:
            raise SignalError("bad_sdp", "phone offer must contain a video section")
        async with p.lock:
            if p.pc is not None:  # re-offer: fresh connection (reconnect / ICE restart)
                for t in list(p.tasks):
                    t.cancel()
                with contextlib.suppress(Exception):
                    await p.pc.close()
            # fresh outgoing tracks: a closed peer connection may have stopped the previous ones
            p.out_audio = ForwardedAudioTrack(label=f"to-{p.role}")
            if p.role == "operator":
                p.out_video = ForwardedVideoTrack(max_fps=self.viewer_fps)
            config = RTCConfiguration(iceServers=[RTCIceServer(urls=u) for u in self.ice_servers])
            pc = RTCPeerConnection(configuration=config)
            p.pc = pc
            self._wire(room, p, pc)
            try:
                await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type="offer"))
            except Exception as exc:
                raise SignalError("bad_sdp", f"could not apply offer: {type(exc).__name__}") from exc
            assert p.out_audio is not None
            if any(t.kind == "audio" for t in pc.getTransceivers()):
                pc.addTrack(p.out_audio)
            if p.role == "operator" and p.out_video is not None and has_video:
                pc.addTrack(p.out_video)
            answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            await p.send({"type": "answer", "sdp": pc.localDescription.sdp})

    async def _add_candidate(self, p: Participant, cand: Any) -> None:
        if not cand:
            return  # end-of-candidates
        if (
            not isinstance(cand, dict)
            or not isinstance(cand.get("candidate"), str)
            or len(cand["candidate"]) > 1024
        ):
            raise SignalError("bad_candidate", "invalid ICE candidate")
        if p.pc is None:
            return  # valid candidate that arrived before the offer: nothing to attach it to
        line = cand["candidate"].removeprefix("candidate:")
        if not line.strip():
            return
        try:
            c = candidate_from_sdp(line)
        except Exception as exc:
            raise SignalError("bad_candidate", "unparseable ICE candidate") from exc
        c.sdpMid = cand.get("sdpMid")
        c.sdpMLineIndex = cand.get("sdpMLineIndex")
        with contextlib.suppress(Exception):  # e.g. unresolvable mDNS name: ICE continues with others
            await p.pc.addIceCandidate(c)

    def _wire(self, room: Room, p: Participant, pc: RTCPeerConnection) -> None:
        @pc.on("track")
        def on_track(track: Any) -> None:
            if p.role == "phone" and track.kind == "video":
                self._spawn(p, self._pump_phone_video(room, p, track))
            elif p.role == "phone" and track.kind == "audio":
                self._spawn(p, self._pump_phone_audio(room, p, track))
            elif p.role == "operator" and track.kind == "audio":
                self._spawn(p, self._pump_operator_audio(room, p, track))

        @pc.on("connectionstatechange")
        async def on_state() -> None:
            p.connection_state = pc.connectionState
            with contextlib.suppress(Exception):
                await p.send({"type": "connection", "state": pc.connectionState})
            if p.role == "phone":
                if pc.connectionState == "connected":
                    room.phone_connected_at = time.monotonic()
                await self._broadcast_presence(room)

    def _spawn(self, p: Participant, coro: Any) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        p.tasks.add(task)
        task.add_done_callback(p.tasks.discard)

    # ------------------------------------------------------------------ media pumps
    async def _pump_phone_video(self, room: Room, p: Participant, track: Any) -> None:
        try:
            while True:
                frame = await track.recv()
                now = time.monotonic()
                room.video_frames_in += 1
                if not room.phone_video_live:
                    room.phone_video_live = True
                    room.first_frame_at = now
                    self.on_phone_state(room.session_id, True)
                    self.publish(
                        "stream_status",
                        session_id=room.session_id,
                        live=True,
                        status="live",
                        transport="webrtc",
                    )
                    await self._broadcast_presence(room)
                for op in list(room.operators.values()):
                    if op.out_video is not None:
                        op.out_video.push(frame)
                if (
                    room.obstacle_enabled
                    and not room.obstacle_busy
                    and now - room.last_obstacle_sample >= self.obstacle_interval
                ):
                    room.last_obstacle_sample = now
                    room.obstacle_busy = True
                    self._spawn(p, self._check_obstacle(room, p, frame.to_ndarray(format="gray"), now))
                if now - room.last_sample >= self.analysis_interval:
                    room.last_sample = now
                    img = frame.to_ndarray(format="bgr24")
                    ts = datetime.now(UTC)
                    room.latest_frame = (img, ts)
                    room.frames_sampled += 1
                    self.on_frame(room.session_id, img, ts)  # non-blocking, bounded drop-oldest queue
        except (MediaStreamError, asyncio.CancelledError):
            pass
        except Exception:
            logger.exception("phone video pump failed")

    async def _check_obstacle(self, room: Room, p: Participant, grey: np.ndarray, t: float) -> None:
        try:
            cue = await asyncio.to_thread(room.obstacle.update, grey, t)
        finally:
            room.obstacle_busy = False
        if cue is None or not room.obstacle_enabled or room.phone is not p:
            return
        msg = {"type": "obstacle", "position": cue.position, "ttc_s": round(cue.ttc_s, 2)}
        with contextlib.suppress(Exception):
            await p.send(msg)
        self.publish(
            "obstacle_cue",
            session_id=room.session_id,
            audience="admin",
            **{k: v for k, v in msg.items() if k != "type"},
        )

    async def _pump_phone_audio(self, room: Room, p: Participant, track: Any) -> None:
        try:
            while True:
                frame = await track.recv()
                p.audio_frames_in += 1
                if room.call.active and not p.mic_muted:
                    op = room.operators.get(room.call.operator_conn or "")
                    if op is not None and op.out_audio is not None:
                        op.out_audio.push(frame)
        except (MediaStreamError, asyncio.CancelledError):
            pass
        except Exception:
            logger.exception("phone audio pump failed")

    async def _pump_operator_audio(self, room: Room, p: Participant, track: Any) -> None:
        try:
            while True:
                frame = await track.recv()
                p.audio_frames_in += 1
                if room.call.active and room.call.operator_conn == p.conn_id and not p.mic_muted:
                    phone = room.phone
                    if phone is not None and phone.out_audio is not None:
                        phone.out_audio.push(frame)
        except (MediaStreamError, asyncio.CancelledError):
            pass
        except Exception:
            logger.exception("operator audio pump failed")

    # ------------------------------------------------------------------ human call
    async def _call_action(self, room: Room, p: Participant, kind: str) -> None:
        try:
            if kind == "call_request":
                if p.role == "operator" and room.phone is None:
                    raise CallError("the phone is not connected")
                if p.role == "phone" and not room.operators:
                    raise CallError("no helper is online")
                room.call.request(p.role, p.conn_id)
            elif kind == "call_accept":
                room.call.accept(p.role, p.conn_id)
            elif kind == "call_decline":
                room.call.decline(p.role)
            else:
                room.call.end(p.role)
        except CallError as exc:
            await p.send({"type": "error", "code": "call_not_allowed", "message": str(exc)})
            return
        await self._call_changed(room)

    async def _call_changed(self, room: Room) -> None:
        if not room.call.active:
            for part in room.participants():
                if part.out_audio is not None:
                    part.out_audio.clear()
        self.publish("call_state", session_id=room.session_id, audience="admin", **room.call.snapshot())
        await self._broadcast(
            room, {"type": "call_state", **room.call.snapshot(), "operator_name": self.operator_name}
        )

    # ------------------------------------------------------------------ status
    def _phone_summary(self, room: Room) -> dict[str, Any]:
        ph = room.phone
        return {
            "connected": ph is not None,
            "connection": ph.connection_state if ph else None,
            "video_live": room.phone_video_live,
            "mic_muted": ph.mic_muted if ph else None,
        }

    async def _broadcast_presence(self, room: Room) -> None:
        await self._broadcast(
            room, {"type": "presence", "phone": self._phone_summary(room), "operators": len(room.operators)}
        )

    async def _broadcast(self, room: Room, msg: dict[str, Any]) -> None:
        for part in room.participants():
            with contextlib.suppress(Exception):
                await part.send(msg)

    def looming_ahead(self, session_id: str, ttc_s: float = 2.5) -> bool:
        """True if the opt-in looming detector saw something expanding fast AHEAD within the last second."""
        room = self.rooms.get(session_id)
        if room is None or not room.obstacle_enabled:
            return False
        det = room.obstacle
        bands = det.last
        if bands is None or time.monotonic() - det.last_t > 1.0:
            return False
        r = bands.get("ahead")
        return r is not None and r.ttc_s is not None and r.ttc_s < ttc_s

    def latest_frame(self, session_id: str) -> tuple[np.ndarray, datetime] | None:
        room = self.rooms.get(session_id)
        return room.latest_frame if room else None

    def status(self, session_id: str) -> dict[str, Any]:
        room = self.rooms.get(session_id)
        if room is None:
            return {"transport": "webrtc", "phone": None, "operators": 0, "call": None}
        return {
            "transport": "webrtc",
            "phone": self._phone_summary(room),
            "operators": len(room.operators),
            "call": room.call.snapshot(),
            "video_frames_in": room.video_frames_in,
            "frames_sampled": room.frames_sampled,
            "obstacle": {
                "enabled": room.obstacle_enabled,
                "samples": room.obstacle.samples,
                "skipped": room.obstacle.skipped,
                "cues": room.obstacle.cues,
            },
            "startup_s": round(room.first_frame_at - room.phone_connected_at, 2)
            if room.first_frame_at
            and room.phone_connected_at
            and room.first_frame_at >= room.phone_connected_at
            else None,
            "viewer_video": [
                {
                    "forwarded": o.out_video.forwarded_frames,
                    "placeholder": o.out_video.placeholder_frames,
                    "dropped": o.out_video.dropped_frames,
                }
                for o in room.operators.values()
                if o.out_video is not None
            ],
        }
