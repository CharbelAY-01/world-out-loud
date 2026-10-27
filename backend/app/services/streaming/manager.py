"""Per-session live stream registry: one active ingest per session, epochs for reconnects, status."""

from __future__ import annotations

import logging
import shutil
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np

from app.core.media import check_id
from app.services.streaming.pipeline import StreamPipeline, ffmpeg_exe

logger = logging.getLogger("wol.stream")


@dataclass
class LiveStream:
    session_id: str
    device_id: str | None
    epoch: int
    mime: str
    pipeline: StreamPipeline
    connected_at: float = field(default_factory=time.time)
    last_heartbeat: float = field(default_factory=time.time)
    clock_offset_ms: float | None = None  # server_time - client_time, from ping/pong
    ingest_lag_ms: float | None = None  # capture (client clock, offset-corrected) -> server receipt
    reconnects: int = 0


class StreamManager:
    def __init__(
        self,
        *,
        hls_root: Path,
        ffmpeg: str | None,
        analysis_fps: float,
        segment_s: float,
        list_size: int,
        chunk_queue: int,
    ) -> None:
        self.hls_root = hls_root
        self.ffmpeg = ffmpeg_exe(ffmpeg)
        self.analysis_fps = analysis_fps
        self.segment_s = segment_s
        self.list_size = list_size
        self.chunk_queue = chunk_queue
        self.live: dict[str, LiveStream] = {}
        self._lock = threading.Lock()
        self.reconnect_counts: dict[str, int] = {}
        # pipelines being shut down (ffmpeg flushing); file removal must wait for them (BUG-022)
        self.closing: dict[str, list[StreamPipeline]] = {}

    def session_dir(self, session_id: str) -> Path:
        return self.hls_root / check_id(session_id)

    def epoch_dir(self, session_id: str, epoch: int) -> Path:
        return self.session_dir(session_id) / f"e{int(epoch)}"

    def start(
        self, session_id: str, device_id: str | None, mime: str, epoch: int, on_frame: Any
    ) -> LiveStream:
        self.stop(session_id, remove_files=False)
        sdir = self.session_dir(session_id)
        if sdir.exists():  # previous epochs are no longer playable; remove them
            for old in sdir.iterdir():
                shutil.rmtree(old, ignore_errors=True)

        def cb(img: np.ndarray, ts: datetime) -> None:
            on_frame(session_id, img, ts)

        pipe = StreamPipeline(
            ffmpeg=self.ffmpeg,
            mime=mime,
            hls_dir=self.epoch_dir(session_id, epoch),
            analysis_fps=self.analysis_fps,
            segment_s=self.segment_s,
            list_size=self.list_size,
            chunk_queue=self.chunk_queue,
            on_frame=cb,
        )
        count = self.reconnect_counts.get(session_id, -1) + 1
        self.reconnect_counts[session_id] = count
        ls = LiveStream(session_id, device_id, epoch, mime, pipe, reconnects=count)
        with self._lock:
            self.live[session_id] = ls
        logger.info(
            "stream started", extra={"extra_fields": {"session": session_id, "epoch": epoch, "mime": mime}}
        )
        return ls

    def get(self, session_id: str) -> LiveStream | None:
        with self._lock:
            return self.live.get(session_id)

    def _close(self, session_id: str, ls: LiveStream) -> None:
        with self._lock:
            self.closing.setdefault(session_id, []).append(ls.pipeline)
        try:
            ls.pipeline.close()
        finally:
            with self._lock:
                lst = self.closing.get(session_id, [])
                if ls.pipeline in lst:
                    lst.remove(ls.pipeline)
                if not lst:
                    self.closing.pop(session_id, None)

    def stop(self, session_id: str, *, remove_files: bool) -> None:
        with self._lock:
            ls = self.live.pop(session_id, None)
        if ls is not None:
            self._close(session_id, ls)
            logger.info("stream stopped", extra={"extra_fields": {"session": session_id}})
        if remove_files:
            with self._lock:
                pending = list(self.closing.get(session_id, []))
            for pipe in pending:  # a disconnect cleanup may still be flushing ffmpeg into this directory
                pipe.wait_closed(timeout=10)
            d = self.session_dir(session_id)
            for _ in range(5):  # Windows: files may be briefly locked after ffmpeg exits
                shutil.rmtree(d, ignore_errors=True)
                if not d.exists():
                    break
                time.sleep(0.2)
            if d.exists():
                logger.error("could not remove HLS files", extra={"extra_fields": {"session": session_id}})
            self.reconnect_counts.pop(session_id, None)

    def stop_if_current(self, session_id: str, ls: LiveStream) -> bool:
        with self._lock:
            if self.live.get(session_id) is not ls:
                return False
            self.live.pop(session_id, None)
        self._close(session_id, ls)
        return True

    def stop_all(self) -> None:
        for sid in list(self.live):
            self.stop(sid, remove_files=False)

    def status(self, session_id: str) -> dict[str, Any]:
        ls = self.get(session_id)
        if ls is None:
            return {"live": False}
        playlist = self.epoch_dir(session_id, ls.epoch) / "index.m3u8"
        return {
            "live": ls.pipeline.alive,
            "epoch": ls.epoch,
            "mime": ls.mime,
            "playlist_ready": playlist.exists(),
            "connected_for_s": round(time.time() - ls.connected_at, 1),
            "heartbeat_age_s": round(time.time() - ls.last_heartbeat, 1),
            "clock_offset_ms": ls.clock_offset_ms,
            "ingest_lag_ms": ls.ingest_lag_ms,
            "reconnects": ls.reconnects,
            "pipeline": ls.pipeline.stats.as_dict(),
            "ffmpeg_errors": ls.pipeline.errors()[-5:],
        }

    def latest_frame(self, session_id: str) -> tuple[np.ndarray, datetime] | None:
        ls = self.get(session_id)
        return ls.pipeline.latest_frame if ls else None
