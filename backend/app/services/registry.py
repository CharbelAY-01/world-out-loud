"""Lazy, thread-safe model registry that reports truthful availability for every AI component."""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal

logger = logging.getLogger("wol.models")

Status = Literal["disabled", "not_loaded", "loading", "ready", "failed"]


@dataclass
class ModelSlot:
    name: str
    model_id: str
    loader: Callable[[], Any] | None
    license: str = ""
    status: Status = "not_loaded"
    error: str | None = None
    load_seconds: float | None = None
    device: str = "cpu"
    instance: Any = None
    calls: int = 0
    total_ms: float = 0.0
    lock: threading.Lock = field(default_factory=threading.Lock)
    # a failed load is retried after this many seconds (None = never; used for an external GPU server that may
    # be started after the backend)
    retry_after_s: float | None = 30.0  # transient load failures (e.g. a lazy-import race) heal by themselves
    failed_at: float = 0.0

    def get(self) -> Any:
        if self.status == "disabled" or self.loader is None:
            raise ModelUnavailable(f"{self.name} is disabled")
        if self.status == "ready":
            return self.instance
        with self.lock:
            if self.status == "ready":
                return self.instance
            if self.status == "failed" and (
                self.retry_after_s is None or time.monotonic() - self.failed_at < self.retry_after_s
            ):
                raise ModelUnavailable(f"{self.name} failed to load: {self.error}")
            self.status = "loading"
            t0 = time.perf_counter()
            try:
                self.instance = self.loader()
            except Exception as exc:
                self.status = "failed"
                self.failed_at = time.monotonic()
                self.error = f"{type(exc).__name__}: {exc}"[:400]
                logger.exception("model load failed: %s", self.name)
                raise ModelUnavailable(self.error) from exc
            self.load_seconds = time.perf_counter() - t0
            self.status = "ready"
            logger.info("model ready: %s (%s) in %.1fs", self.name, self.model_id, self.load_seconds)
            return self.instance

    def record(self, ms: float) -> None:
        self.calls += 1
        self.total_ms += ms

    def describe(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "model_id": self.model_id,
            "license": self.license,
            "status": self.status,
            "error": self.error,
            "device": self.device,
            "load_seconds": self.load_seconds,
            "calls": self.calls,
            "avg_ms": (self.total_ms / self.calls) if self.calls else None,
        }


class ModelUnavailable(RuntimeError):
    pass


class Registry:
    def __init__(self) -> None:
        self.slots: dict[str, ModelSlot] = {}

    def register(self, slot: ModelSlot) -> ModelSlot:
        if slot.loader is None:
            slot.status = "disabled"
        self.slots[slot.name] = slot
        return slot

    def describe(self) -> list[dict[str, Any]]:
        return [s.describe() for s in self.slots.values()]


def torch_device() -> str:
    try:
        import torch

        return "cuda" if torch.cuda.is_available() else "cpu"
    except Exception:
        return "cpu"
