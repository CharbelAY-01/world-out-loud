"""FastAPI dependencies: authentication, authorisation and rate limiting."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.security import Principal, hash_token
from app.database.base import get_db
from app.models.orm import AdminToken, Device, StreamSession
from app.state import AppState, get_state


def state() -> AppState:
    return get_state()


def resolve_token(db: Session, token: str) -> Principal | None:
    h = hash_token(token)
    adm = db.scalar(select(AdminToken).where(AdminToken.token_hash == h))
    if adm is not None:
        if adm.expires_at < datetime.now(UTC):
            return None
        return Principal("admin")
    dev = db.scalar(select(Device).where(Device.token_hash == h, Device.revoked.is_(False)))
    if dev is not None:
        dev.last_seen_at = datetime.now(UTC)
        db.commit()
        return Principal("device", dev.id)
    return None


def _bearer(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return None


def principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    token = _bearer(request)
    p = resolve_token(db, token) if token else None
    if p is None:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "authentication required", headers={"WWW-Authenticate": "Bearer"}
        )
    return p


def admin(p: Principal = Depends(principal)) -> Principal:
    if p.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "dashboard (admin) access required")
    return p


def device(p: Principal = Depends(principal)) -> Principal:
    if p.role != "device":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "paired device required")
    return p


def session_for(db: Session, p: Principal, session_id: str) -> StreamSession:
    """Load a session enforcing isolation: devices only see their own sessions."""
    sess = db.get(StreamSession, session_id)
    if sess is None or (p.role == "device" and sess.device_id != p.device_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "session not found")
    return sess


def rate_limit(name: str, limit: int, window_s: float):  # type: ignore[no-untyped-def]
    def dep(request: Request, st: AppState = Depends(state)) -> None:
        ip = request.client.host if request.client else "unknown"
        if not st.limiter.allow(f"{name}:{ip}", limit, window_s):
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too many requests; slow down")

    return dep
