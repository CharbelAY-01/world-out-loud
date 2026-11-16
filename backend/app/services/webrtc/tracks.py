"""Server-side WebRTC media tracks (aiortc).

* ``ForwardedAudioTrack`` - outgoing audio that is *silence* unless the session's human call is active, in
  which case it plays frames pushed from the other participant. Because silence is sent while idle, starting
  a call needs no SDP renegotiation, and the server (not the browser) decides when audio may flow.
* ``ForwardedVideoTrack`` - outgoing video for a dashboard viewer: the latest phone frame, or a dark
  placeholder frame while the phone is not connected (so the viewer's connection survives phone reconnects).

Queues are tiny and drop the oldest item: live media must never build up latency or memory.
"""

from __future__ import annotations

import asyncio
import fractions
import time
from collections import deque
from collections.abc import Callable

import av
import numpy as np
from aiortc import MediaStreamTrack
from aiortc.mediastreams import MediaStreamError

AUDIO_RATE = 48000
AUDIO_PTIME = 0.020
AUDIO_SAMPLES = int(AUDIO_RATE * AUDIO_PTIME)  # 960
VIDEO_CLOCK = 90000


class ForwardedAudioTrack(MediaStreamTrack):
    kind = "audio"

    def __init__(self, label: str) -> None:
        super().__init__()
        self.label = label
        self._queue: deque[np.ndarray] = deque(maxlen=10)  # <= 200 ms of buffered speech
        self._resampler = av.AudioResampler(format="s16", layout="mono", rate=AUDIO_RATE)
        self._pending = np.zeros(0, dtype=np.int16)
        self._start: float | None = None
        self._pts = 0
        self.forwarded_frames = 0
        self.silent_frames = 0

    def push(self, frame: av.AudioFrame) -> None:
        """Called by the media pump with a decoded frame from the other participant."""
        for out in self._resampler.resample(frame):
            self._pending = np.concatenate([self._pending, out.to_ndarray().reshape(-1)])
        while self._pending.size >= AUDIO_SAMPLES:
            self._queue.append(self._pending[:AUDIO_SAMPLES].copy())
            self._pending = self._pending[AUDIO_SAMPLES:]

    def clear(self) -> None:
        self._queue.clear()
        self._pending = np.zeros(0, dtype=np.int16)

    async def recv(self) -> av.AudioFrame:
        if self.readyState != "live":
            raise MediaStreamError
        if self._start is None:
            self._start = time.monotonic()
        else:
            self._pts += AUDIO_SAMPLES
            wait = self._start + self._pts / AUDIO_RATE - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
        if self._queue:
            samples = self._queue.popleft()
            self.forwarded_frames += 1
        else:
            samples = np.zeros(AUDIO_SAMPLES, dtype=np.int16)
            self.silent_frames += 1
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = AUDIO_RATE
        frame.pts = self._pts
        frame.time_base = fractions.Fraction(1, AUDIO_RATE)
        return frame


class ForwardedVideoTrack(MediaStreamTrack):
    kind = "video"

    def __init__(
        self, max_fps: float = 15.0, redact: Callable[[np.ndarray], np.ndarray] | None = None
    ) -> None:
        super().__init__()
        self._redact = redact  # privacy: blurs faces before the helper sees the frame
        self._queue: asyncio.Queue[av.VideoFrame] = asyncio.Queue(maxsize=2)
        self._interval = 1.0 / max_fps
        self._start = time.monotonic()
        self._last_sent = 0.0
        self._placeholder: np.ndarray | None = None
        self.forwarded_frames = 0
        self.placeholder_frames = 0
        self.dropped_frames = 0

    def push(self, frame: av.VideoFrame) -> None:
        if self._queue.full():
            try:
                self._queue.get_nowait()
                self.dropped_frames += 1
            except asyncio.QueueEmpty:
                pass
        self._queue.put_nowait(frame)

    def _make_placeholder(self) -> av.VideoFrame:
        if self._placeholder is None:
            img = np.zeros((360, 640, 3), dtype=np.uint8)
            img[:] = (20, 30, 50)  # dark navy: "waiting for camera"
            self._placeholder = img
        return av.VideoFrame.from_ndarray(self._placeholder, format="bgr24")

    async def recv(self) -> av.VideoFrame:
        if self.readyState != "live":
            raise MediaStreamError
        # rate limit: re-encoding for the dashboard costs CPU that the AI pipeline also needs
        wait = self._last_sent + self._interval - time.monotonic()
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            src = await asyncio.wait_for(self._queue.get(), timeout=1.0)
            if self._redact is not None:
                # off the event loop: face search costs a few ms per frame
                bgr = await asyncio.to_thread(self._redact, src.to_ndarray(format="bgr24"))
                frame = av.VideoFrame.from_ndarray(bgr, format="bgr24")
            else:
                frame = av.VideoFrame.from_ndarray(src.to_ndarray(format="yuv420p"), format="yuv420p")
            self.forwarded_frames += 1
        except TimeoutError:
            frame = self._make_placeholder()
            self.placeholder_frames += 1
        self._last_sent = time.monotonic()
        frame.pts = int((self._last_sent - self._start) * VIDEO_CLOCK)
        frame.time_base = fractions.Fraction(1, VIDEO_CLOCK)
        return frame
