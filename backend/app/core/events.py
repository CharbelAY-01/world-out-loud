"""In-process pub/sub for live events (dashboard + device WebSockets). Thread-safe publishing."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

logger = logging.getLogger("wol.events")


@dataclass(eq=False)
class Subscriber:
    role: str  # admin|device
    session_ids: set[str] = field(default_factory=set)  # device: sessions it may see
    queue: asyncio.Queue[dict[str, Any]] = field(default_factory=lambda: asyncio.Queue(maxsize=200))
    dropped: int = 0

    def wants(self, event: dict[str, Any]) -> bool:
        if self.role == "admin":
            return True
        sid = event.get("session_id")
        return (
            sid is not None and sid in self.session_ids and event.get("audience", "all") in ("all", "device")
        )


class EventBus:
    def __init__(self) -> None:
        self.subscribers: set[Subscriber] = set()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.published = 0
        # in-process listeners called on the event loop for every event (e.g. notices -> the phone's socket)
        self.taps: list[Callable[[dict[str, Any]], None]] = []

    def bind(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop

    def subscribe(self, sub: Subscriber) -> Subscriber:
        self.subscribers.add(sub)
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        self.subscribers.discard(sub)

    def tap(self, fn: Callable[[dict[str, Any]], None]) -> None:
        self.taps.append(fn)

    def _deliver(self, event: dict[str, Any]) -> None:
        self.published += 1
        for sub in list(self.subscribers):
            if not sub.wants(event):
                continue
            if sub.queue.full():  # slow consumer: drop its oldest event, never block publishers
                with contextlib.suppress(asyncio.QueueEmpty):
                    sub.queue.get_nowait()
                sub.dropped += 1
            sub.queue.put_nowait(event)
        for fn in self.taps:
            try:
                fn(event)
            except Exception:  # a failing listener never breaks delivery to the others
                logger.exception("event tap failed for %s", event.get("type"))

    def publish(self, type_: str, **data: Any) -> None:
        """Safe to call from any thread."""
        event = {"type": type_, "ts": datetime.now(UTC).isoformat(), **data}
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            self._deliver(event)
        else:
            loop.call_soon_threadsafe(self._deliver, event)
