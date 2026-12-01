"""FastAPI application factory for World Out Loud."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from app.api import routes_auth, routes_questions, routes_rtc, routes_sessions, routes_system
from app.auth.security import RateLimiter, hash_password
from app.core.config import REPO_ROOT, Settings, get_settings
from app.core.events import EventBus
from app.core.logging import configure_logging
from app.core.media import MediaStore
from app.database.base import db_session, init_engine
from app.models.orm import StreamSession
from app.services.answering import AnswerService
from app.services.container import AIServices
from app.services.embeddings.vector_store import VectorStore
from app.services.navigation import nearest_obstacle, obstacle_text
from app.services.retention.service import cleanup_orphans, get_retention_hours, purge_expired
from app.services.safety.proactive import ProactiveConfig, ProactiveEngine
from app.services.streaming.manager import StreamManager
from app.services.webrtc.nat import install_port_range, parse_port_range
from app.services.webrtc.rooms import RtcManager
from app.state import AppState, set_state
from app.workers.frame_processor import FrameProcessor, FrameTask

logger = logging.getLogger("wol")


def run_migrations(db_url: str) -> None:
    from alembic import command
    from alembic.config import Config

    backend = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend / "alembic"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "head")


def _admin_hash(s: Settings) -> str:
    if s.admin_password:
        return hash_password(s.admin_password)
    pw_file = s.data_dir / "ADMIN_PASSWORD.txt"
    if pw_file.exists():
        pw = pw_file.read_text("utf-8").strip()
    else:
        pw = secrets.token_urlsafe(12)
        pw_file.write_text(pw + "\n", "utf-8")
    logger.warning("WOL_ADMIN_PASSWORD not set; using generated password stored in %s", pw_file)
    return hash_password(pw)


def _secret_key(s: Settings) -> None:
    """Persist a generated media-signing key so signed URLs survive restarts (never committed)."""
    import os

    if os.environ.get("WOL_SECRET_KEY"):
        return
    f = s.data_dir / "SECRET_KEY.txt"
    if f.exists():
        s.secret_key = f.read_text("utf-8").strip()
    else:
        f.write_text(s.secret_key, "utf-8")


def build_state(s: Settings) -> AppState:
    s.ensure_dirs()
    _secret_key(s)
    init_engine(s.db_url)
    run_migrations(s.db_url)
    media = MediaStore(s.media_dir)
    vectors = VectorStore()  # pgvector: vectors live in the embeddings table, nothing to load or reconcile
    services = AIServices(s, vectors)
    bus = EventBus()
    proactive = ProactiveEngine(
        ProactiveConfig(
            cooldown_s=s.proactive_cooldown_s,
            global_min_interval_s=s.proactive_global_min_interval_s,
            door_threshold=s.proactive_door_threshold,
            text_min_conf=s.proactive_text_min_conf,
        )
    )
    processor = FrameProcessor(s, services, media, bus, proactive)
    streams = StreamManager(
        hls_root=s.hls_dir,
        ffmpeg=s.ffmpeg_path,
        analysis_fps=s.analysis_fps,
        segment_s=s.hls_segment_seconds,
        list_size=s.hls_list_size,
        chunk_queue=s.stream_chunk_queue,
    )

    def on_rtc_frame(session_id: str, img: Any, ts: datetime) -> None:
        processor.submit(FrameTask(session_id, img, ts, source="stream"))

    def on_phone_state(session_id: str, live: bool) -> None:
        def update() -> None:
            with db_session() as db:
                sess = db.get(StreamSession, session_id)
                if sess is None or sess.status == "ended":
                    return
                if live:
                    sess.status, sess.stream_mime = "live", "webrtc"
                    sess.stream_epoch += 1
                elif sess.status == "live":
                    sess.status = "interrupted"

        threading.Thread(target=update, name="rtc-state", daemon=True).start()

    udp_ports = parse_port_range(s.rtc_udp_ports)
    if udp_ports:
        install_port_range(*udp_ports)
    rtc = RtcManager(
        ice_servers=s.rtc_ice_servers,
        analysis_fps=s.analysis_fps,
        max_viewers=s.rtc_max_viewers,
        viewer_fps=s.rtc_viewer_fps,
        blur_faces=s.blur_faces_in_live_view,
        ring_timeout_s=s.rtc_ring_timeout_s,
        operator_name=s.operator_name,
        on_frame=on_rtc_frame,
        on_phone_state=on_phone_state,
        publish=bus.publish,
        obstacle_fps=s.obstacle_fps,
        proximity=lambda img: nearest_obstacle(services, img),
        proximity_interval_s=s.obstacle_proximity_interval_s,
        cue_text=obstacle_text,
        cue_cooldown_s=s.obstacle_cooldown_s,
        call_asr=lambda wav, lang: services.asr.get().transcribe(wav, lang).text,
    )
    bus.tap(rtc.on_bus_event)  # proactive notices reach the phone over its signalling socket
    answers = AnswerService(s, services, media.resolve)
    answers.cpu_hold = (processor.hold, processor.release)
    return AppState(
        rtc=rtc,
        settings=s,
        media=media,
        vectors=vectors,
        services=services,
        bus=bus,
        processor=processor,
        streams=streams,
        answers=answers,
        limiter=RateLimiter(),
        admin_password_hash=_admin_hash(s),
        started_at=time.time(),
    )


async def _retention_loop(st: AppState) -> None:
    while True:
        await asyncio.sleep(st.settings.retention_sweep_seconds)
        try:

            def sweep() -> None:
                with db_session() as db:
                    rep = purge_expired(db, st.media, get_retention_hours(db, st.settings.retention_hours))
                    cleanup_orphans(db, st.media)
                    if rep.frames or rep.sessions:
                        st.bus.publish("retention_purge", audience="admin", **rep.as_dict())

            await asyncio.to_thread(sweep)
        except Exception:
            logger.exception("retention sweep failed")


def quiet_connection_resets(loop: asyncio.AbstractEventLoop) -> None:
    """Windows reports every socket the other side closed first (a phone leaving, a WebRTC check that is no
    longer needed) as ``ConnectionResetError`` in ``_call_connection_lost``. Nothing is lost: log it at debug
    level instead of as an ERROR with a traceback, so real errors stay visible."""
    previous = loop.get_exception_handler()

    def handler(lp: asyncio.AbstractEventLoop, context: dict[str, object]) -> None:
        exc = context.get("exception")
        if isinstance(exc, ConnectionResetError) and "_call_connection_lost" in str(
            context.get("message", "")
        ):
            logger.debug("peer closed the connection first: %s", exc)
            return
        if previous is not None:
            previous(lp, context)
        else:
            lp.default_exception_handler(context)

    loop.set_exception_handler(handler)


def create_app(settings: Settings | None = None) -> FastAPI:
    s = settings or get_settings()
    configure_logging()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        st = build_state(s)
        quiet_connection_resets(asyncio.get_running_loop())
        st.bus.bind(asyncio.get_running_loop())
        set_state(st)
        st.processor.start()
        st.rtc.start()
        if s.preload_models:
            threading.Thread(target=st.services.preload, name="preload", daemon=True).start()
        sweeper = asyncio.create_task(_retention_loop(st))
        logger.info("World Out Loud backend ready")
        try:
            yield
        finally:
            sweeper.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await sweeper
            await st.rtc.stop()
            await asyncio.to_thread(st.streams.stop_all)
            await asyncio.to_thread(st.processor.stop)
            set_state(None)

    app = FastAPI(
        title="World Out Loud API",
        version="0.1.0-poc",
        lifespan=lifespan,
        description="Assistive vision + multimedia memory proof of concept. "
        "Never a replacement for a white cane or guide dog.",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=s.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        resp: Response = await call_next(request)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("Referrer-Policy", "no-referrer")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
        return resp

    for r in (
        routes_system.router,
        routes_auth.router,
        routes_sessions.router,
        routes_questions.router,
        routes_rtc.router,
    ):
        app.include_router(r)

    # Serve built frontends (single-origin HTTPS demo). Dev uses the Vite servers instead.
    for mount, folder in (("/m", "mobile-pwa"), ("/dashboard", "dashboard")):
        dist = REPO_ROOT / "apps" / folder / "dist"
        if dist.exists():
            index = dist / "index.html"

            def spa(path: str, _dist: Path = dist, _index: Path = index) -> FileResponse:
                candidate = (_dist / path).resolve()
                if path and candidate.is_relative_to(_dist.resolve()) and candidate.is_file():
                    return FileResponse(candidate)
                return FileResponse(_index)

            app.mount(f"{mount}/assets", StaticFiles(directory=dist / "assets"), name=f"{folder}-assets")
            app.add_api_route(f"{mount}/{{path:path}}", spa, methods=["GET"], include_in_schema=False)

    @app.get("/", include_in_schema=False)
    def root() -> RedirectResponse:
        return RedirectResponse("/dashboard/" if (REPO_ROOT / "apps/dashboard/dist").exists() else "/docs")

    return app


app = create_app()  # uvicorn app.main:app
