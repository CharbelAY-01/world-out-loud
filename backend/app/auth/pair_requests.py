"""Pairing by helper approval (no typing on the phone).

A phone without a token asks to be paired (``POST /devices/pair-requests``) and gets a random request id, a
random poll secret and a short 3-digit confirmation number that it SPEAKS to the user. The helper sees the same
number on the dashboard and approves or denies. The phone polls with its secret; after approval the next poll
creates the device token (same code path as code pairing) and returns it exactly once, then the request is gone.

Requests live only in memory (one process, a local deployment): they expire after ``ttl_s`` and at most
``max_pending`` wait at the same time. Only a SHA-256 hash of the poll secret is kept.
"""

from __future__ import annotations

import hmac
import secrets
import threading
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime

from pydantic import BaseModel, Field

from app.auth.security import hash_token


class PairRequestIn(BaseModel):
    name: str = Field(default="Phone", min_length=1, max_length=80)


class PairRequestCreated(BaseModel):
    request_id: str
    poll_secret: str
    expires_in: int
    number: str  # the 3-digit confirmation number the phone speaks and the dashboard shows


class PairRequestPoll(BaseModel):
    status: str  # pending | approved | denied
    token: str | None = None
    role: str | None = None
    device_id: str | None = None


class PairRequestOut(BaseModel):
    id: str
    name: str
    created_at: datetime
    expires_at: datetime
    number: str
    status: str


@dataclass
class PairRequest:
    id: str
    name: str
    secret_hash: str
    number: str
    user_agent: str
    created: float  # monotonic, for expiry
    created_at: datetime
    status: str = "pending"  # pending | approved | denied
    expires: float = field(default=0.0)


class TooManyPending(Exception):
    pass


class PairRequestStore:
    def __init__(self, ttl_s: float = 600, max_pending: int = 20) -> None:
        self.ttl_s = ttl_s
        self.max_pending = max_pending
        self._items: dict[str, PairRequest] = {}
        self._lock = threading.Lock()

    def _purge(self, now: float) -> None:
        for k in [k for k, r in self._items.items() if r.expires <= now]:
            del self._items[k]

    def create(self, name: str, user_agent: str = "") -> tuple[PairRequest, str]:
        now = time.monotonic()
        with self._lock:
            self._purge(now)
            pending = [r for r in self._items.values() if r.status == "pending"]
            if len(pending) >= self.max_pending:
                raise TooManyPending()
            used = {r.number for r in self._items.values()}
            number = f"{secrets.randbelow(900) + 100}"
            while number in used:
                number = f"{secrets.randbelow(900) + 100}"
            secret = secrets.token_urlsafe(32)
            req = PairRequest(
                id=secrets.token_urlsafe(12),
                name=name.strip() or "Phone",
                secret_hash=hash_token(secret),
                number=number,
                user_agent=user_agent[:300],
                created=now,
                created_at=datetime.now(UTC),
                expires=now + self.ttl_s,
            )
            self._items[req.id] = req
            return req, secret

    def get(self, request_id: str) -> PairRequest | None:
        with self._lock:
            self._purge(time.monotonic())
            return self._items.get(request_id)

    def check_secret(self, req: PairRequest, secret: str) -> bool:
        return hmac.compare_digest(req.secret_hash, hash_token(secret))

    def pending(self) -> list[PairRequest]:
        with self._lock:
            self._purge(time.monotonic())
            return sorted((r for r in self._items.values() if r.status == "pending"), key=lambda r: r.created)

    def decide(self, request_id: str, approve: bool) -> PairRequest | None:
        """Approve or deny a PENDING request; None when unknown, expired or already decided."""
        with self._lock:
            self._purge(time.monotonic())
            r = self._items.get(request_id)
            if r is None or r.status != "pending":
                return None
            r.status = "approved" if approve else "denied"
            return r

    def take(self, request_id: str) -> PairRequest | None:
        """Remove a decided request (its answer is delivered once)."""
        with self._lock:
            return self._items.pop(request_id, None)

    def expires_at(self, r: PairRequest) -> datetime:
        return datetime.fromtimestamp(time.time() + (r.expires - time.monotonic()), UTC)
