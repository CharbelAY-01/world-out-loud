"""Auth, device pairing and device management."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import admin, principal, rate_limit, state
from app.api.schemas import DeviceOut, LoginIn, MeOut, PairIn, PairingCodeOut, TokenOut
from app.auth.pair_requests import (
    PairRequestCreated,
    PairRequestIn,
    PairRequestOut,
    PairRequestPoll,
    PairRequestStore,
    TooManyPending,
)
from app.auth.security import Principal, hash_token, new_pairing_code, new_token, verify_password
from app.database.base import get_db
from app.models.orm import AdminToken, AuditLog, Device, PairingCode, StreamSession
from app.state import AppState

router = APIRouter(prefix="/api/v1", tags=["auth"])


@router.post("/auth/login", response_model=TokenOut, dependencies=[Depends(rate_limit("login", 8, 60))])
def login(body: LoginIn, db: Session = Depends(get_db), st: AppState = Depends(state)) -> TokenOut:
    if not verify_password(body.password, st.admin_password_hash):
        db.add(AuditLog(actor="anonymous", action="login_failed"))
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid password")
    token = new_token()
    exp = datetime.now(UTC) + timedelta(hours=st.settings.admin_token_ttl_hours)
    db.add(AdminToken(token_hash=hash_token(token), expires_at=exp))
    db.add(AuditLog(actor="admin", action="login"))
    db.commit()
    return TokenOut(token=token, role="admin", expires_at=exp)


@router.post("/auth/logout", status_code=204, response_model=None, response_class=Response)
def logout(request: Request, db: Session = Depends(get_db), p: Principal = Depends(principal)) -> None:
    token = request.headers.get("authorization", "")[7:].strip()
    row = db.scalar(select(AdminToken).where(AdminToken.token_hash == hash_token(token)))
    if row is not None:
        db.delete(row)
        db.commit()


@router.get("/auth/me", response_model=MeOut)
def me(p: Principal = Depends(principal)) -> MeOut:
    return MeOut(role=p.role, device_id=p.device_id)


@router.post("/devices/pairing-codes", response_model=PairingCodeOut)
def create_pairing_code(
    db: Session = Depends(get_db), st: AppState = Depends(state), _: Principal = Depends(admin)
) -> PairingCodeOut:
    code = new_pairing_code()
    exp = datetime.now(UTC) + timedelta(seconds=st.settings.pairing_code_ttl_seconds)
    db.add(PairingCode(code_hash=hash_token(code), expires_at=exp))
    db.commit()
    return PairingCodeOut(code=code, expires_at=exp)


@router.post("/devices/pair", response_model=TokenOut, dependencies=[Depends(rate_limit("pair", 10, 60))])
def pair_device(body: PairIn, request: Request, db: Session = Depends(get_db)) -> TokenOut:
    now = datetime.now(UTC)
    pc = db.scalar(
        select(PairingCode).where(
            PairingCode.code_hash == hash_token(body.code), PairingCode.used_at.is_(None)
        )
    )
    if pc is None or pc.expires_at < now:
        db.add(AuditLog(actor="anonymous", action="pair_failed"))
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid or expired pairing code")
    token, dev = issue_device_token(db, body.name, request.headers.get("user-agent") or "", now)
    pc.used_at = now  # one-time use
    pc.device_id = dev.id
    db.commit()
    return TokenOut(token=token, role="device", device_id=dev.id)


def issue_device_token(db: Session, name: str, user_agent: str, now: datetime) -> tuple[str, Device]:
    """Create a paired device and its bearer token (stored only as a hash). Shared by code pairing and
    helper-approved pairing; the caller commits."""
    token = new_token()
    dev = Device(
        name=name.strip() or "Phone",
        token_hash=hash_token(token),
        user_agent=user_agent[:300],
        last_seen_at=now,
    )
    db.add(dev)
    db.flush()
    db.add(AuditLog(actor=f"device:{dev.id}", action="paired"))
    return token, dev


# ------------------------------------------------------------------ pairing by helper approval (no typing)


def pair_store(request: Request) -> PairRequestStore:
    """One in-memory store per app instance (requests never touch the database until approved + delivered)."""
    s = getattr(request.app.state, "pair_requests", None)
    if s is None:
        s = request.app.state.pair_requests = PairRequestStore()
    return s


@router.post(
    "/devices/pair-requests",
    response_model=PairRequestCreated,
    status_code=201,
    dependencies=[Depends(rate_limit("pair-request", 10, 60))],
)
def create_pair_request(
    body: PairRequestIn, request: Request, store: PairRequestStore = Depends(pair_store)
) -> PairRequestCreated:
    try:
        req, secret = store.create(body.name, request.headers.get("user-agent") or "")
    except TooManyPending:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "too many phones waiting for approval"
        ) from None
    return PairRequestCreated(
        request_id=req.id, poll_secret=secret, expires_in=int(store.ttl_s), number=req.number
    )


@router.get(
    "/devices/pair-requests/{request_id}",
    response_model=PairRequestPoll,
    dependencies=[Depends(rate_limit("pair-poll", 120, 60))],
)
def poll_pair_request(
    request_id: str,
    request: Request,
    db: Session = Depends(get_db),
    store: PairRequestStore = Depends(pair_store),
) -> PairRequestPoll:
    req = store.get(request_id)
    if req is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "pairing request not found or expired")
    if not store.check_secret(req, request.headers.get("x-poll-secret") or ""):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "wrong poll secret")
    if req.status == "pending":
        return PairRequestPoll(status="pending")
    if store.take(request_id) is None:  # a concurrent poll already got the answer
        raise HTTPException(status.HTTP_404_NOT_FOUND, "pairing request not found or expired")
    if req.status == "denied":
        return PairRequestPoll(status="denied")
    token, dev = issue_device_token(db, req.name, req.user_agent, datetime.now(UTC))
    db.commit()
    return PairRequestPoll(status="approved", token=token, role="device", device_id=dev.id)


@router.get("/devices/pair-requests", response_model=list[PairRequestOut])
def list_pair_requests(
    store: PairRequestStore = Depends(pair_store), _: Principal = Depends(admin)
) -> list[PairRequestOut]:
    return [
        PairRequestOut(
            id=r.id,
            name=r.name,
            created_at=r.created_at,
            expires_at=store.expires_at(r),
            number=r.number,
            status=r.status,
        )
        for r in store.pending()
    ]


def _decide(request_id: str, approve: bool, db: Session, store: PairRequestStore) -> None:
    r = store.decide(request_id, approve)
    if r is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no pending pairing request with this id")
    db.add(
        AuditLog(
            actor="admin",
            action="pair_request_approved" if approve else "pair_request_denied",
            target=r.number,
        )
    )
    db.commit()


@router.post(
    "/devices/pair-requests/{request_id}/approve",
    status_code=204,
    response_model=None,
    response_class=Response,
)
def approve_pair_request(
    request_id: str,
    db: Session = Depends(get_db),
    store: PairRequestStore = Depends(pair_store),
    _: Principal = Depends(admin),
) -> None:
    _decide(request_id, True, db, store)


@router.post(
    "/devices/pair-requests/{request_id}/deny", status_code=204, response_model=None, response_class=Response
)
def deny_pair_request(
    request_id: str,
    db: Session = Depends(get_db),
    store: PairRequestStore = Depends(pair_store),
    _: Principal = Depends(admin),
) -> None:
    _decide(request_id, False, db, store)


@router.get("/devices", response_model=list[DeviceOut])
def list_devices(db: Session = Depends(get_db), _: Principal = Depends(admin)) -> list[DeviceOut]:
    out = []
    for d in db.scalars(select(Device).order_by(Device.created_at.desc())):
        o = DeviceOut.model_validate(d)
        live = db.scalar(
            select(StreamSession.id)
            .where(StreamSession.device_id == d.id, StreamSession.status == "live")
            .limit(1)
        )
        o.live_session_id = live
        out.append(o)
    return out


@router.delete("/devices/me", status_code=204, response_model=None, response_class=Response)
def unpair_self(db: Session = Depends(get_db), p: Principal = Depends(principal)) -> None:
    """A phone revokes its own token (unpair). Its sessions stay until erased or expired."""
    if p.role != "device":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "paired device required")
    d = db.get(Device, p.device_id)
    if d is not None:
        d.revoked = True
        db.add(AuditLog(actor=p.actor, action="unpaired_self", target=d.id))
        db.commit()


@router.delete("/devices/{device_id}", status_code=204, response_model=None, response_class=Response)
def revoke_device(device_id: str, db: Session = Depends(get_db), _: Principal = Depends(admin)) -> None:
    d = db.get(Device, device_id)
    if d is None:
        raise HTTPException(404, "device not found")
    d.revoked = True
    db.add(AuditLog(actor="admin", action="revoke_device", target=device_id))
    db.commit()
