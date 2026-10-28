"""Human-call state machine (pure logic, no I/O) for one session: phone user <-> dashboard operator.

States: idle -> ringing -> active -> idle. Either side may request; only the *other* side may accept or
decline; either side may end. Audio is forwarded by the media layer ONLY while ``state == "active"``,
and phone-microphone audio only after the phone user's affirmative accept/request (consent).
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Literal

Role = Literal["phone", "operator"]
State = Literal["idle", "ringing", "active"]


class CallError(ValueError):
    """An action that is not allowed in the current state (reported to the client, state unchanged)."""


@dataclass
class CallState:
    ring_timeout_s: float = 30.0
    state: State = "idle"
    initiator: Role | None = None
    operator_conn: str | None = None  # which dashboard connection holds the call (its mic is forwarded)
    since: float = field(default_factory=time.monotonic)
    started_at: float | None = None
    last_end_reason: str | None = None

    def _set(self, state: State) -> None:
        self.state = state
        self.since = time.monotonic()

    def request(self, by: Role, conn: str) -> None:
        if self.state != "idle":
            raise CallError(f"cannot request a call while {self.state}")
        self.initiator = by
        self.operator_conn = conn if by == "operator" else None
        self._set("ringing")

    def accept(self, by: Role, conn: str) -> None:
        if self.state != "ringing":
            raise CallError("there is no ringing call to accept")
        if by == self.initiator:
            raise CallError("the caller cannot accept their own call")
        if by == "operator":
            self.operator_conn = conn
        self._set("active")
        self.started_at = time.monotonic()

    def decline(self, by: Role) -> None:
        if self.state != "ringing" or by == self.initiator:
            raise CallError("there is no incoming call to decline")
        self._reset("declined")

    def end(self, by: Role | None, reason: str = "hangup") -> None:
        if self.state == "idle":
            raise CallError("no call to end")
        self._reset(reason if by is None else f"{reason}:{by}")

    def operator_left(self, conn: str) -> bool:
        """The dashboard connection holding the call disconnected -> end the call. Returns True if ended."""
        if self.state != "idle" and self.operator_conn == conn:
            self._reset("operator_disconnected")
            return True
        return False

    def phone_left(self) -> bool:
        if self.state != "idle":
            self._reset("phone_disconnected")
            return True
        return False

    def tick(self, now: float | None = None) -> bool:
        """Expire an unanswered ring. Returns True if the state changed."""
        now = time.monotonic() if now is None else now
        if self.state == "ringing" and now - self.since > self.ring_timeout_s:
            self._reset("no_answer")
            return True
        return False

    def _reset(self, reason: str) -> None:
        self.last_end_reason = reason
        self.initiator = None
        self.operator_conn = None
        self.started_at = None
        self._set("idle")

    @property
    def active(self) -> bool:
        return self.state == "active"

    def snapshot(self) -> dict[str, object]:
        return {
            "state": self.state,
            "initiator": self.initiator,
            "holder": self.operator_conn,  # dashboard connection that holds the call (its mic is forwarded)
            "duration_s": round(time.monotonic() - self.started_at, 1) if self.started_at else None,
            "last_end_reason": self.last_end_reason,
        }
