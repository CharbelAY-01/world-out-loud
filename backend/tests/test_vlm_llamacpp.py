"""llama.cpp GPU VLM client: request shape, image encoding, failure -> ModelUnavailable (fake HTTP server)."""

from __future__ import annotations

import base64
import json
from typing import Any

import cv2
import httpx
import numpy as np
import pytest

from app.services.registry import ModelSlot, ModelUnavailable
from app.services.vlm.adapter import LlamaCppVlm


def _server(
    answer: str = "Ahead: a door\nWay: open", healthy: bool = True
) -> tuple[httpx.MockTransport, list]:
    seen: list[dict[str, Any]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/health":
            return httpx.Response(200 if healthy else 503, json={"status": "ok" if healthy else "loading"})
        if req.url.path == "/v1/chat/completions":
            body = json.loads(req.content)
            seen.append(body)
            return httpx.Response(
                200, json={"choices": [{"message": {"role": "assistant", "content": answer}}]}
            )
        return httpx.Response(404)

    return httpx.MockTransport(handler), seen


def test_sends_system_prompt_image_and_limits_and_returns_text() -> None:
    transport, seen = _server()
    vlm = LlamaCppVlm("http://127.0.0.1:8090/", "Qwen3-VL-4B", 60, 30.0, transport=transport)
    img = np.full((1280, 720, 3), 120, np.uint8)
    out = vlm.generate("SYSTEM", "Fill in the lines", [img], max_new_tokens=70, max_side=448)
    assert out.text == "Ahead: a door\nWay: open"
    assert out.model == "Qwen3-VL-4B (llama.cpp GPU)"
    body = seen[0]
    assert body["temperature"] == 0 and body["max_tokens"] == 70
    assert body["messages"][0] == {"role": "system", "content": "SYSTEM"}
    parts = body["messages"][1]["content"]
    assert parts[-1] == {"type": "text", "text": "Fill in the lines"}
    url = parts[0]["image_url"]["url"]
    assert url.startswith("data:image/jpeg;base64,")
    jpg = cv2.imdecode(np.frombuffer(base64.b64decode(url.split(",", 1)[1]), np.uint8), cv2.IMREAD_COLOR)
    assert max(jpg.shape[:2]) == 448, "resized to the requested longest side before sending"


def test_not_running_server_is_model_unavailable_at_load() -> None:
    def refuse(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=req)

    with pytest.raises(ModelUnavailable):
        LlamaCppVlm("http://127.0.0.1:8090", "x", 60, 5.0, transport=httpx.MockTransport(refuse))
    transport, _ = _server(healthy=False)
    with pytest.raises(ModelUnavailable):
        LlamaCppVlm("http://127.0.0.1:8090", "x", 60, 5.0, transport=transport)


def test_failed_gpu_server_is_retried_later_by_the_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = {"n": 0}

    def loader() -> object:
        calls["n"] += 1
        if calls["n"] == 1:
            raise ModelUnavailable("llama-server not reachable")
        return object()

    slot = ModelSlot("vlm", "x", loader, retry_after_s=15.0)
    with pytest.raises(ModelUnavailable):
        slot.get()
    with pytest.raises(ModelUnavailable):
        slot.get()  # within 15 s: no hammering
    assert calls["n"] == 1
    slot.failed_at -= 16.0
    assert slot.get() is not None and slot.status == "ready"
    assert calls["n"] == 2
