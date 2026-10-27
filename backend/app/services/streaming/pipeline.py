"""One live ingest connection: MediaRecorder chunks -> ffmpeg -> (a) HLS playlist/segments for the
dashboard player, (b) JPEG frames sampled at ``analysis_fps`` for the memory pipeline.

Transport is fully separated from analysis: ffmpeg runs as its own process, fed by a writer thread
from a bounded chunk queue. Raw recordings are never written to disk; HLS keeps only a short sliding
window of segments (``delete_segments``) and is removed when the session ends.
"""

from __future__ import annotations

import collections
import logging
import queue
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

import cv2
import numpy as np

logger = logging.getLogger("wol.stream")

SUPPORTED_MIME_PREFIXES = {
    "video/webm": "matroska",  # Chrome/Android, Firefox (VP8/VP9/H.264 in WebM)
    "video/x-matroska": "matroska",
    "video/mp4": "mp4",  # iOS Safari (fragmented MP4, H.264)
}


def container_for(mime: str) -> str | None:
    base = mime.split(";")[0].strip().lower()
    return SUPPORTED_MIME_PREFIXES.get(base)


def ffmpeg_exe(configured: str | None) -> str:
    if configured:
        return configured
    found = shutil.which("ffmpeg")
    if found:
        return found
    import imageio_ffmpeg

    return str(imageio_ffmpeg.get_ffmpeg_exe())


@dataclass
class PipelineStats:
    started_at: float = field(default_factory=time.time)
    bytes_in: int = 0
    chunks_in: int = 0
    frames_out: int = 0
    first_frame_at: float | None = None
    last_chunk_at: float | None = None
    last_frame_at: float | None = None
    chunk_queue_peak: int = 0
    backpressure_waits: int = 0

    def as_dict(self) -> dict[str, float | int | None]:
        return {
            "uptime_s": round(time.time() - self.started_at, 1),
            "bytes_in": self.bytes_in,
            "chunks_in": self.chunks_in,
            "frames_out": self.frames_out,
            "startup_s": round(self.first_frame_at - self.started_at, 2) if self.first_frame_at else None,
            "last_chunk_age_s": round(time.time() - self.last_chunk_at, 2) if self.last_chunk_at else None,
            "chunk_queue_peak": self.chunk_queue_peak,
            "backpressure_waits": self.backpressure_waits,
        }


class StreamPipeline:
    def __init__(
        self,
        *,
        ffmpeg: str,
        mime: str,
        hls_dir: Path,
        analysis_fps: float,
        segment_s: float,
        list_size: int,
        chunk_queue: int,
        on_frame: Callable[[np.ndarray, datetime], None],
    ) -> None:
        fmt = container_for(mime)
        if fmt is None:
            raise ValueError(f"unsupported stream MIME type: {mime!r}")
        self.mime = mime
        self.hls_dir = hls_dir
        self.on_frame = on_frame
        self.stats = PipelineStats()
        self.stderr_tail: collections.deque[str] = collections.deque(maxlen=40)
        self.chunks: queue.Queue[bytes | None] = queue.Queue(maxsize=chunk_queue)
        self.latest_frame: tuple[np.ndarray, datetime] | None = None
        self._closed = threading.Event()
        self._done = threading.Event()  # set once ffmpeg has exited and all threads are joined
        hls_dir.mkdir(parents=True, exist_ok=True)
        gop = max(1, int(round(15 * segment_s)))
        self.cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "warning",
            "-nostdin",
            "-fflags",
            "+genpts+discardcorrupt",
            "-probesize",
            "256k",
            "-analyzeduration",
            "1000000",
            "-f",
            fmt,
            "-i",
            "pipe:0",
            # (a) HLS for the dashboard player
            "-map",
            "0:v:0",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-tune",
            "zerolatency",
            "-pix_fmt",
            "yuv420p",
            "-vf",
            "scale='min(960,iw)':-2",
            "-fps_mode",
            "cfr",
            "-r",
            "15",
            "-g",
            str(gop),
            "-keyint_min",
            str(gop),
            "-sc_threshold",
            "0",
            "-f",
            "hls",
            "-hls_time",
            str(segment_s),
            "-hls_list_size",
            str(list_size),
            "-hls_flags",
            "delete_segments+independent_segments+program_date_time+omit_endlist",
            "-hls_segment_filename",
            str(hls_dir / "seg_%05d.ts"),
            str(hls_dir / "index.m3u8"),
            # (b) sampled frames for analysis
            "-map",
            "0:v:0",
            "-an",
            "-vf",
            f"fps={analysis_fps},scale='min(1280,iw)':-2",
            "-c:v",
            "mjpeg",
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "pipe:1",
        ]
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console window on Windows; 0 elsewhere
        self.proc = subprocess.Popen(
            self.cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
            creationflags=flags,
        )
        self._threads = [
            threading.Thread(target=self._writer, name="ffmpeg-writer", daemon=True),
            threading.Thread(target=self._reader, name="ffmpeg-reader", daemon=True),
            threading.Thread(target=self._stderr, name="ffmpeg-stderr", daemon=True),
        ]
        for t in self._threads:
            t.start()

    # ------------- input -------------
    def push(self, chunk: bytes, timeout: float = 2.0) -> bool:
        """Queue a media chunk. Returns False if the pipeline cannot keep up (caller should back off)."""
        if self._closed.is_set():
            return False
        self.stats.bytes_in += len(chunk)
        self.stats.chunks_in += 1
        self.stats.last_chunk_at = time.time()
        try:
            self.chunks.put_nowait(chunk)
        except queue.Full:
            self.stats.backpressure_waits += 1
            try:
                self.chunks.put(chunk, timeout=timeout)
            except queue.Full:
                return False
        self.stats.chunk_queue_peak = max(self.stats.chunk_queue_peak, self.chunks.qsize())
        return True

    def _writer(self) -> None:
        stdin = self.proc.stdin
        assert stdin is not None
        try:
            while True:
                chunk = self.chunks.get()
                if chunk is None:
                    break
                stdin.write(chunk)
        except (BrokenPipeError, OSError, ValueError):
            logger.warning("ffmpeg stdin closed")
        finally:
            try:
                stdin.close()
            except OSError:
                pass

    # ------------- output -------------
    def _reader(self) -> None:
        out = self.proc.stdout
        assert out is not None
        buf = bytearray()
        while True:
            data = out.read(65536)
            if not data:
                break
            buf.extend(data)
            while True:
                start = buf.find(b"\xff\xd8")
                if start < 0:
                    buf.clear()
                    break
                end = buf.find(b"\xff\xd9", start + 2)
                if end < 0:
                    if start > 0:
                        del buf[:start]
                    break
                jpg = bytes(buf[start : end + 2])
                del buf[: end + 2]
                img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if img is None:
                    continue
                now = datetime.now(UTC)
                self.stats.frames_out += 1
                self.stats.last_frame_at = time.time()
                if self.stats.first_frame_at is None:
                    self.stats.first_frame_at = self.stats.last_frame_at
                self.latest_frame = (img, now)
                try:
                    self.on_frame(img, now)
                except Exception:
                    logger.exception("frame callback failed")

    def _stderr(self) -> None:
        err = self.proc.stderr
        assert err is not None
        for line in iter(err.readline, b""):
            self.stderr_tail.append(line.decode("utf-8", "replace").rstrip())

    # ------------- lifecycle -------------
    @property
    def alive(self) -> bool:
        return self.proc.poll() is None

    def close(self, grace: float = 4.0) -> None:
        """Flush remaining chunks, end ffmpeg and release all resources."""
        if self._closed.is_set():
            return
        self._closed.set()
        try:
            self.chunks.put(None, timeout=1.0)
        except queue.Full:
            # drain to make room for the sentinel; data loss is acceptable on shutdown
            while not self.chunks.empty():
                try:
                    self.chunks.get_nowait()
                except queue.Empty:
                    break
            self.chunks.put_nowait(None)
        try:
            self.proc.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=2)
        for t in self._threads:
            t.join(timeout=2)
        self._done.set()

    def wait_closed(self, timeout: float = 10.0) -> bool:
        return self._done.wait(timeout)

    def errors(self) -> list[str]:
        return list(self.stderr_tail)
