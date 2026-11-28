"""Pairing by helper approval: the phone asks, the helper approves on the dashboard, the phone gets its token
once. No typing on the phone."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.auth.pair_requests import PairRequestStore
from tests.conftest import Api

BASE = "/api/v1/devices/pair-requests"


def _ask(c: TestClient, name: str = "Phone") -> dict:
    r = c.post(BASE, json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


def _poll(c: TestClient, req: dict, secret: str | None = None):
    return c.get(f"{BASE}/{req['request_id']}", headers={"X-Poll-Secret": secret or req["poll_secret"]})


def _store(api: Api) -> PairRequestStore:
    return api.c.app.state.pair_requests  # type: ignore[attr-defined]


def test_request_approve_and_token_delivered_once(api: Api):
    req = _ask(api.c, "Maya's phone")
    assert len(req["number"]) == 3 and req["number"].isdigit()
    assert req["expires_in"] == 600
    assert _poll(api.c, req).json() == {"status": "pending", "token": None, "role": None, "device_id": None}

    pending = api.c.get(BASE, headers=api.admin).json()
    assert [(p["id"], p["name"], p["number"]) for p in pending] == [
        (req["request_id"], "Maya's phone", req["number"])
    ]
    assert "poll_secret" not in pending[0] and "secret_hash" not in pending[0]

    assert api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin).status_code == 204
    assert api.c.get(BASE, headers=api.admin).json() == []
    r = _poll(api.c, req)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "approved" and body["role"] == "device" and body["token"]
    dev = {"Authorization": f"Bearer {body['token']}"}
    assert api.c.get("/api/v1/auth/me", headers=dev).json() == {
        "role": "device",
        "device_id": body["device_id"],
    }
    devices = api.c.get("/api/v1/devices", headers=api.admin).json()
    assert [d["name"] for d in devices] == ["Maya's phone"]
    # one time only: the request is gone
    assert _poll(api.c, req).status_code == 404


def test_device_token_from_approval_is_a_device_not_an_admin(api: Api):
    req = _ask(api.c)
    api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin)
    dev = {"Authorization": f"Bearer {_poll(api.c, req).json()['token']}"}
    assert api.c.get(BASE, headers=dev).status_code == 403
    assert api.c.post(f"{BASE}/{req['request_id']}/approve", headers=dev).status_code == 403
    assert api.c.post("/api/v1/devices/pairing-codes", headers=dev).status_code == 403


def test_admin_endpoints_require_admin_auth(api: Api):
    req = _ask(api.c)
    assert api.c.get(BASE).status_code == 401
    assert api.c.post(f"{BASE}/{req['request_id']}/approve").status_code == 401
    assert api.c.post(f"{BASE}/{req['request_id']}/deny").status_code == 401
    _, dev = api.pair()
    assert api.c.get(BASE, headers=dev).status_code == 403
    assert api.c.post(f"{BASE}/{req['request_id']}/approve", headers=dev).status_code == 403
    assert _poll(api.c, req).json()["status"] == "pending", "nothing changed"


def test_deny_is_told_once_then_gone_and_never_gives_a_token(api: Api):
    req = _ask(api.c)
    assert api.c.post(f"{BASE}/{req['request_id']}/deny", headers=api.admin).status_code == 204
    assert api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin).status_code == 404, (
        "already decided"
    )
    r = _poll(api.c, req)
    assert r.json() == {"status": "denied", "token": None, "role": None, "device_id": None}
    assert _poll(api.c, req).status_code == 404
    assert api.c.get("/api/v1/devices", headers=api.admin).json() == []


def test_wrong_or_missing_poll_secret_is_refused(api: Api):
    req = _ask(api.c)
    api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin)
    assert _poll(api.c, req, secret="not-the-secret").status_code == 403
    assert api.c.get(f"{BASE}/{req['request_id']}").status_code == 403
    assert api.c.get("/api/v1/devices", headers=api.admin).json() == [], "no token was issued"
    assert _poll(api.c, req).json()["status"] == "approved", "the real phone still gets it"


def test_unknown_request(api: Api):
    assert api.c.get(f"{BASE}/nope", headers={"X-Poll-Secret": "x"}).status_code == 404
    assert api.c.post(f"{BASE}/nope/approve", headers=api.admin).status_code == 404
    assert api.c.post(f"{BASE}/nope/deny", headers=api.admin).status_code == 404


def test_expired_requests_disappear(api: Api):
    req = _ask(api.c)
    store = _store(api)
    store._items[req["request_id"]].expires = 0  # ten minutes later
    assert _poll(api.c, req).status_code == 404
    assert api.c.get(BASE, headers=api.admin).json() == []
    assert api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin).status_code == 404


def test_expired_after_approval_never_issues_a_token(api: Api):
    req = _ask(api.c)
    api.c.post(f"{BASE}/{req['request_id']}/approve", headers=api.admin)
    _store(api)._items[req["request_id"]].expires = 0
    assert _poll(api.c, req).status_code == 404
    assert api.c.get("/api/v1/devices", headers=api.admin).json() == []


def test_numbers_are_distinct_and_pending_is_capped(api: Api):
    store = _store(api) if hasattr(api.c.app.state, "pair_requests") else None  # type: ignore[attr-defined]
    assert store is None
    first = _ask(api.c)
    store = _store(api)
    store.max_pending = 3
    numbers = {first["number"], _ask(api.c)["number"], _ask(api.c)["number"]}
    assert len(numbers) == 3
    r = api.c.post(BASE, json={"name": "x"})
    assert r.status_code == 429
    assert "waiting" in r.json()["detail"]


def test_name_is_validated(api: Api):
    assert api.c.post(BASE, json={"name": ""}).status_code == 422
    assert api.c.post(BASE, json={"name": "x" * 81}).status_code == 422


def test_creating_requests_is_rate_limited(api: Api):
    codes = [api.c.post(BASE, json={"name": "p"}).status_code for _ in range(11)]
    assert codes[:10] == [201] * 10
    assert codes[10] == 429


def test_code_pairing_still_works_with_the_shared_token_path(api: Api):
    tok, dev = api.pair("fallback")
    assert api.c.get("/api/v1/auth/me", headers=dev).json()["role"] == "device"
