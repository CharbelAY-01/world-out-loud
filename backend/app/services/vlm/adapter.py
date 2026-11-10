"""Vision-language model adapter (Hugging Face transformers, CPU or CUDA).

Supported candidates (all Apache-2.0):
* ``HuggingFaceTB/SmolVLM-256M-Instruct`` - small enough for CPU (seconds to tens of seconds)
* ``HuggingFaceTB/SmolVLM2-2.2B-Instruct`` - better quality; slow on CPU, intended for Colab GPU
* ``Qwen/Qwen3-VL-2B-Instruct`` - strong small VLM; bf16 on this laptop's CPU ~6 s for a short answer
  (measured 2026-11-10, Core Ultra 7 258V, 448 px image, ~45 new tokens)

The VLM never answers alone: its output goes through the groundedness verifier and safety filter
(see app.services.safety) and falls back to the evidence-only answer if it cannot be verified.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

import cv2
import numpy as np

from app.services.registry import torch_device


@dataclass(slots=True)
class VlmOutput:
    text: str
    elapsed_ms: float
    model: str


class HfVlm:
    def __init__(self, model_id: str, max_new_tokens: int, threads: int) -> None:
        import torch
        from transformers import AutoModelForImageTextToText, AutoProcessor

        torch.set_num_threads(max(1, threads))
        self.torch = torch
        self.device = torch_device()
        # bf16 halves memory and was faster than fp32 on the CPU too (Qwen3-VL-2B: ~6 s vs. slower fp32)
        dtype = torch.bfloat16 if self.device == "cuda" or "Qwen3-VL" in model_id else torch.float32
        self.processor: Any = AutoProcessor.from_pretrained(model_id)
        model: Any = AutoModelForImageTextToText.from_pretrained(model_id, dtype=dtype)
        self.model: Any = model.to(self.device)
        self.model.eval()
        self.model_id = model_id
        self.max_new_tokens = max_new_tokens

    def generate(
        self,
        system: str,
        user_text: str,
        images_bgr: list[np.ndarray],
        *,
        max_new_tokens: int | None = None,
        max_side: int = 512,
    ) -> VlmOutput:
        from PIL import Image

        t0 = time.perf_counter()
        pil = []
        for b in images_bgr:
            h, w = b.shape[:2]
            s = min(1.0, float(max_side) / max(h, w))
            if s < 1.0:
                b = cv2.resize(b, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
            pil.append(Image.fromarray(cv2.cvtColor(b, cv2.COLOR_BGR2RGB)))
        content: list[dict[str, Any]] = [{"type": "image"} for _ in pil]
        content.append({"type": "text", "text": user_text})
        messages = [
            {"role": "system", "content": [{"type": "text", "text": system}]},
            {"role": "user", "content": content},
        ]
        prompt = self.processor.apply_chat_template(messages, add_generation_prompt=True)
        inputs = self.processor(text=prompt, images=pil or None, return_tensors="pt").to(self.device)
        with self.torch.inference_mode():
            ids = self.model.generate(
                **inputs, max_new_tokens=max_new_tokens or self.max_new_tokens, do_sample=False
            )
        new_tokens = ids[:, inputs["input_ids"].shape[1] :]
        text = self.processor.batch_decode(new_tokens, skip_special_tokens=True)[0].strip()
        return VlmOutput(text=text, elapsed_ms=(time.perf_counter() - t0) * 1000.0, model=self.model_id)


class LlamaCppVlm:
    """A local llama.cpp ``llama-server`` (OpenAI-compatible) running a GGUF VLM on the laptop's GPU.

    Used for the Intel Arc iGPU through llama.cpp's Vulkan build (see scripts/windows/start-vlm-gpu.ps1). The
    server listens on 127.0.0.1 only; images never leave the laptop. If it is not running, ``generate`` raises
    ``ModelUnavailable`` and the answer falls back to the evidence-only / detections-only composition.
    """

    def __init__(
        self, base_url: str, label: str, max_new_tokens: int, timeout_s: float, transport: Any = None
    ) -> None:
        import httpx

        self.base_url = base_url.rstrip("/")
        self.model_id = f"{label} (llama.cpp GPU)"
        self.max_new_tokens = max_new_tokens
        self._http = httpx.Client(timeout=timeout_s, transport=transport)
        # fail at load time (not on the first question) if the GPU server is not up
        self._check()

    def _check(self) -> None:
        import httpx

        from app.services.registry import ModelUnavailable

        try:
            r = self._http.get(f"{self.base_url}/health", timeout=3.0)
        except httpx.HTTPError as exc:
            raise ModelUnavailable(
                f"llama-server not reachable at {self.base_url}: {type(exc).__name__}"
            ) from exc
        if r.status_code != 200:
            raise ModelUnavailable(f"llama-server not ready ({r.status_code})")

    def generate(
        self,
        system: str,
        user_text: str,
        images_bgr: list[np.ndarray],
        *,
        max_new_tokens: int | None = None,
        max_side: int = 512,
    ) -> VlmOutput:
        import base64

        import httpx

        from app.services.registry import ModelUnavailable

        t0 = time.perf_counter()
        content: list[dict[str, Any]] = []
        for b in images_bgr:
            h, w = b.shape[:2]
            s = min(1.0, float(max_side) / max(h, w))
            if s < 1.0:
                b = cv2.resize(b, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
            ok, buf = cv2.imencode(".jpg", b, [cv2.IMWRITE_JPEG_QUALITY, 88])
            if ok:
                url = "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode()
                content.append({"type": "image_url", "image_url": {"url": url}})
        content.append({"type": "text", "text": user_text})
        body = {
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": content}],
            "temperature": 0,
            "max_tokens": max_new_tokens or self.max_new_tokens,
            "cache_prompt": False,
        }
        try:
            r = self._http.post(f"{self.base_url}/v1/chat/completions", json=body)
            r.raise_for_status()
            data = r.json()
        except httpx.HTTPError as exc:
            raise ModelUnavailable(f"llama-server request failed: {type(exc).__name__}") from exc
        text = str(data["choices"][0]["message"].get("content") or "").strip()
        return VlmOutput(text=text, elapsed_ms=(time.perf_counter() - t0) * 1000.0, model=self.model_id)
