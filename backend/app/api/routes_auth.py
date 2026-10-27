"""Auth, device pairing and device management."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import admin, principal, rate_limit, state
from app.api.schemas import DeviceOut, LoginIn, MeOut, PairIn, PairingCodeOut, TokenOut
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
    token = new_token()
    dev = Device(
        name=body.name.strip(),
        token_hash=hash_token(token),
        user_agent=(request.headers.get("user-agent") or "")[:300],
        last_seen_at=now,
    )
    db.add(dev)
    db.flush()
    pc.used_at = now  # one-time use
    pc.device_id = dev.id
    db.add(AuditLog(actor=f"device:{dev.id}", action="paired"))
    db.commit()
    return TokenOut(token=token, role="device", device_id=dev.id)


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
