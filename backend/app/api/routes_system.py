"""Health, readiness/diagnostics, model registry, metrics, and live WebSockets (events + stream ingest)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import shutil
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import admin, resolve_token, state
from app.auth.security import Principal
from app.core.events import Subscriber
from app.database.base import SessionLocal, db_session, get_db
from app.models.orm import (
    Answer,
    Device,
    EmbeddingRecord,
    Feedback,
    Frame,
    ProactiveNotice,
    ProcessingJob,
    Query,
    StreamSession,
)
from app.services.streaming.pipeline import container_for
from app.state import AppState, get_state
from app.workers.frame_processor import FrameTask

router = APIRouter(tags=["system"])
logger = logging.getLogger("wol.ws")
VERSION = "0.1.0-poc"


@router.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "version": VERSION, "time": datetime.now(UTC).isoformat()}


@router.get("/api/v1/models")
def models(_: Principal = Depends(admin), st: AppState = Depends(state)) -> dict[str, Any]:
    return {
        "runtime": st.services.runtime(),
        "models": st.services.registry.describe(),
        "vector_indices": st.vectors.describe(),
    }


@router.get("/api/v1/diagnostics")
def diagnostics(
    db: Session = Depends(get_db), _: Principal = Depends(admin), st: AppState = Depends(state)
) -> dict[str, Any]:
    counts = {
        name: db.scalar(select(func.count()).select_from(m))
        for name, m in (
            ("devices", Device),
            ("sessions", StreamSession),
            ("frames", Frame),
            ("queries", Query),
            ("answers", Answer),
            ("embeddings", EmbeddingRecord),
            ("notices", ProactiveNotice),
            ("feedback", Feedback),
        )
    }
    since = datetime.now(UTC) - timedelta(hours=1)
    jobs = db.execute(
        select(ProcessingJob.kind, ProcessingJob.status, func.count())
        .where(ProcessingJob.created_at >= since)
        .group_by(ProcessingJob.kind, ProcessingJob.status)
    ).all()
    errors = [
        {"kind": j.kind, "status": j.status, "error": j.error, "at": j.created_at.isoformat()}
        for j in db.scalars(
            select(ProcessingJob)
            .where(ProcessingJob.status != "ok")
            .order_by(ProcessingJob.created_at.desc())
            .limit(10)
        )
    ]
    consistency = []
    for idx in list(st.vectors.indices.values()):
        n_db = (
            db.scalar(
                select(func.count())
                .select_from(EmbeddingRecord)
                .where(EmbeddingRecord.modality == idx.modality, EmbeddingRecord.space == idx.space)
            )
            or 0
        )
        consistency.append(
            {
                "index": f"{idx.modality}:{idx.space}",
                "db": n_db,
                "faiss": idx.count,
                "consistent": n_db == idx.count,
            }
        )
    disk = shutil.disk_usage(st.settings.data_dir)
    live = {sid: st.streams.status(sid) for sid in list(st.streams.live)}
    return {
        "version": VERSION,
        "uptime_s": round(time.time() - st.started_at, 1),
        "ffmpeg": st.streams.ffmpeg,
        "runtime": st.services.runtime(),
        "counts": counts,
        "analysis": {
            "stage": st.processor.stage,
            "queue_depth": st.processor.queue_depth(),
            "queue_capacity": st.settings.analysis_queue_size,
            "per_session": {k: v.as_dict() for k, v in st.processor.stats.items()},
        },
        "live_streams": live,
        "jobs_last_hour": [{"kind": k, "status": s, "count": c} for k, s, c in jobs],
        "recent_errors": errors,
        "vector_consistency": consistency,
        "disk_free_gb": round(disk.free / 1e9, 1),
        "event_subscribers": len(st.bus.subscribers),
    }


@router.get("/api/v1/metrics")
def metrics(db: Session = Depends(get_db), _: Principal = Depends(admin)) -> dict[str, Any]:
    """Real measurements only: recent per-frame analysis times and per-answer latencies."""
    frames = db.execute(
        select(Frame.captured_at, Frame.analysis_ms, Frame.selection_reason)
        .where(Frame.analysis_ms.is_not(None))
        .order_by(Frame.captured_at.desc())
        .limit(100)
    ).all()
    answers = db.execute(
        select(Answer.created_at, Answer.timings, Answer.mode, Answer.abstained)
        .order_by(Answer.created_at.desc())
        .limit(100)
    ).all()

    def pct(vals: list[float], p: float) -> float | None:
        if not vals:
            return None
        v = sorted(vals)
        return round(v[min(len(v) - 1, int(round(p * (len(v) - 1))))], 1)

    fa = [float(r[1]) for r in frames]
    at = [float((r[1] or {}).get("total_ms", 0.0)) for r in answers]
    ratings = db.execute(select(Feedback.rating, func.count()).group_by(Feedback.rating)).all()
    return {
        "frame_analysis_ms": [
            {"t": r[0].isoformat(), "ms": round(float(r[1]), 1), "reason": r[2]} for r in frames
        ][::-1],
        "answer_latency_ms": [
            {
                "t": r[0].isoformat(),
                "ms": round(float((r[1] or {}).get("total_ms", 0.0)), 1),
                "mode": r[2],
                "abstained": r[3],
            }
            for r in answers
        ][::-1],
        "summary": {
            "frame_analysis_p50": pct(fa, 0.5),
            "frame_analysis_p95": pct(fa, 0.95),
            "frames_n": len(fa),
            "answer_p50": pct(at, 0.5),
            "answer_p95": pct(at, 0.95),
            "answers_n": len(at),
            "abstention_rate": round(sum(1 for r in answers if r[3]) / len(answers), 3) if answers else None,
        },
        "feedback": {str(r): c for r, c in ratings},
    }


async def _auth_ws(ws: WebSocket) -> tuple[Principal | None, dict[str, Any]]:
    """First message must be JSON {token, ...}; tokens are never put in WebSocket URLs (they get logged)."""
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=10)
        hello = json.loads(raw)
    except (TimeoutError, json.JSONDecodeError, WebSocketDisconnect, RuntimeError):
        return None, {}
    token = str(hello.get("token", ""))
    db = SessionLocal()
    try:
        p = resolve_token(db, token) if token else None
    finally:
        db.close()
    return p, hello


@router.websocket("/api/v1/events")
async def events_ws(ws: WebSocket) -> None:
    await ws.accept()
    p, hello = await _auth_ws(ws)
    if p is None:
        await ws.close(code=4401, reason="unauthorized")
        return
    st = get_state()
    sessions: set[str] = set()
    if p.role == "device":
        with db_session() as db:
            sessions = set(db.scalars(select(StreamSession.id).where(StreamSession.device_id == p.device_id)))
    sub = st.bus.subscribe(Subscriber(role=p.role, session_ids=sessions))
    await ws.send_json({"type": "hello", "role": p.role})

    async def pump() -> None:
        while True:
            ev = await sub.queue.get()
            await ws.send_json(ev)

    async def listen() -> None:
        while True:
            msg = await ws.receive_text()
            with contextlib.suppress(json.JSONDecodeError):
                data = json.loads(msg)
                if data.get("type") == "watch" and p.role == "device":
                    sid = str(data.get("session_id", ""))
                    with db_session() as db:
                        s = db.get(StreamSession, sid)
                        if s is not None and s.device_id == p.device_id:
                            sub.session_ids.add(sid)
                elif data.get("type") == "ping":
                    await ws.send_json({"type": "pong", "t": data.get("t"), "server_ms": time.time() * 1000})

    tasks = [asyncio.create_task(pump()), asyncio.create_task(listen())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()
        st.bus.unsubscribe(sub)
        with contextlib.suppress(Exception):
            await ws.close()


@router.websocket("/api/v1/stream/ingest")
async def ingest_ws(ws: WebSocket) -> None:
    """Live camera ingest. Protocol:
    1. client -> {"token","session_id","mime"}            (JSON text)
    2. server -> {"type":"ready","epoch":n} or close 44xx
    3. client -> binary MediaRecorder chunks; JSON {"type":"ping","t":client_ms,"capture_ms":...} heartbeats
    4. server -> {"type":"pong",...} and periodic {"type":"ack","bytes":..,"frames":..}
    """
    await ws.accept()
    st = get_state()
    p, hello = await _auth_ws(ws)
    if p is None or p.role != "device":
        await ws.close(code=4401, reason="device token required")
        return
    sid = str(hello.get("session_id", ""))
    mime = str(hello.get("mime", ""))[:80]
    with db_session() as db:
        s = db.get(StreamSession, sid)
        if s is None or s.device_id != p.device_id:
            await ws.close(code=4404, reason="session not found")
            return
        if s.status == "ended":
            await ws.close(code=4409, reason="session ended")
            return
        if container_for(mime) is None:
            await ws.close(code=4415, reason=f"unsupported stream format {mime}")
            return
        s.stream_epoch += 1
        s.status = "live"
        s.stream_mime = mime
        epoch = s.stream_epoch

    def on_frame(session_id: str, img: Any, ts: datetime) -> None:
        st.processor.submit(FrameTask(session_id, img, ts, source="stream"))

    try:
        ls = await asyncio.to_thread(st.streams.start, sid, p.device_id, mime, epoch, on_frame)
    except Exception as exc:
        logger.exception("could not start ffmpeg")
        await ws.close(code=1011, reason=f"stream pipeline failed: {type(exc).__name__}")
        return
    await ws.send_json({"type": "ready", "epoch": epoch})
    st.bus.publish("stream_status", session_id=sid, live=True, epoch=epoch, status="live", mime=mime)
    last_ack = time.monotonic()
    last_auth = time.monotonic()
    reason = "client_closed"
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if (data := msg.get("bytes")) is not None:
                if len(data) > st.settings.max_chunk_bytes:
                    reason = "chunk_too_large"
                    await ws.close(code=1009, reason="chunk too large")
                    break
                ok = await asyncio.to_thread(ls.pipeline.push, data)
                if not ok:
                    reason = "backpressure"
                    await ws.close(code=1013, reason="server overloaded; reconnect")
                    break
                if not ls.pipeline.alive:
                    reason = "decoder_exited"
                    err = (ls.pipeline.errors() or ["unknown"])[-1][:100]
                    await ws.close(code=4422, reason=f"decoder stopped: {err}")
                    break
            elif (text := msg.get("text")) is not None:
                with contextlib.suppress(json.JSONDecodeError, TypeError, ValueError):
                    d = json.loads(text)
                    if d.get("type") == "ping":
                        now_ms = time.time() * 1000
                        ls.last_heartbeat = time.time()
                        if d.get("t") is not None:
                            await ws.send_json({"type": "pong", "t": d["t"], "server_ms": now_ms})
                        if d.get("offset_ms") is not None:
                            ls.clock_offset_ms = float(d["offset_ms"])
                        if d.get("capture_ms") is not None and ls.clock_offset_ms is not None:
                            ls.ingest_lag_ms = round(
                                now_ms - (float(d["capture_ms"]) + ls.clock_offset_ms), 1
                            )
            if time.monotonic() - last_auth > 10.0:  # revocation takes effect on open streams too
                last_auth = time.monotonic()
                with db_session() as db:
                    d = db.get(Device, p.device_id) if p.device_id else None
                    revoked = d is None or d.revoked
                if revoked:
                    reason = "revoked"
                    await ws.close(code=4401, reason="device revoked")
                    break
            if time.monotonic() - last_ack > 2.0:
                last_ack = time.monotonic()
                stats = ls.pipeline.stats
                await ws.send_json(
                    {
                        "type": "ack",
                        "bytes": stats.bytes_in,
                        "frames": stats.frames_out,
                        "analysis": st.processor._stats(sid).as_dict(),
                    }
                )
    except WebSocketDisconnect:
        reason = "disconnected"
    except RuntimeError:
        reason = "disconnected"
    finally:
        # Runs in a worker thread and is shielded: cleanup must complete even if this handler is cancelled.
        def cleanup() -> None:
            if not st.streams.stop_if_current(sid, ls):
                return  # a newer connection for this session already took over
            with db_session() as db:
                s = db.get(StreamSession, sid)
                if s is not None and s.status == "live":
                    s.status = "interrupted"
            st.bus.publish("stream_status", session_id=sid, live=False, status="interrupted", reason=reason)

        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.shield(asyncio.to_thread(cleanup))
