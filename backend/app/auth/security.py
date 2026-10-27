"""Authentication primitives: hashed random tokens, one-time pairing codes, signed media URLs, rate limits.

* Admin (dashboard) logs in with a password -> random bearer token, stored only as SHA-256 hash.
* Phones pair with a 6-digit one-time code (5 min expiry) generated from the dashboard -> device token.
* <img>/<video> elements cannot send headers, so media URLs carry a short-lived HMAC-signed token
  scoped to one session (or to "admin") instead of the bearer token.
Bearer tokens are sent in the Authorization header (never cookies), so CSRF does not apply.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass


def new_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_pairing_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, salt_b64, dk_b64 = stored.split("$")
    except ValueError:
        return False
    salt = base64.b64decode(salt_b64)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return hmac.compare_digest(dk, base64.b64decode(dk_b64))


def sign_media(secret: str, scope: str, ttl_s: int, now: float | None = None) -> str:
    exp = int((now or time.time()) + ttl_s)
    msg = f"{scope}|{exp}".encode()
    sig = hmac.new(secret.encode(), msg, hashlib.sha256).digest()[:18]
    return f"{exp}.{base64.urlsafe_b64encode(sig).decode().rstrip('=')}.{base64.urlsafe_b64encode(scope.encode()).decode().rstrip('=')}"


def verify_media(secret: str, token: str, now: float | None = None) -> str | None:
    """Returns the token scope if valid and unexpired."""
    try:
        exp_s, sig_s, scope_s = token.split(".")
        scope = base64.urlsafe_b64decode(scope_s + "=" * (-len(scope_s) % 4)).decode()
        exp = int(exp_s)
    except (ValueError, UnicodeDecodeError):
        return None
    if exp < (now or time.time()):
        return None
    expected = hmac.new(secret.encode(), f"{scope}|{exp}".encode(), hashlib.sha256).digest()[:18]
    got = base64.urlsafe_b64decode(sig_s + "=" * (-len(sig_s) % 4))
    return scope if hmac.compare_digest(expected, got) else None


@dataclass(frozen=True, slots=True)
class Principal:
    role: str  # admin|device
    device_id: str | None = None

    @property
    def actor(self) -> str:
        return "admin" if self.role == "admin" else f"device:{self.device_id}"


class RateLimiter:
    """Sliding-window in-memory limiter (per key). Adequate for a single-process local deployment."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str, limit: int, window_s: float) -> bool:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            return True
