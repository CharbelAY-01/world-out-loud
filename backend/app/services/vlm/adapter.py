"""Vision-language model adapter (Hugging Face transformers, CPU or CUDA).

Supported candidates (all Apache-2.0):
* ``HuggingFaceTB/SmolVLM-256M-Instruct`` - small enough for CPU (seconds to tens of seconds)
* ``HuggingFaceTB/SmolVLM2-2.2B-Instruct`` - better quality; slow on CPU, intended for Colab GPU
* ``Qwen/Qwen3-VL-2B-Instruct`` - strong small VLM; slow on CPU, intended for Colab GPU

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
        dtype = torch.bfloat16 if self.device == "cuda" else torch.float32
        self.processor: Any = AutoProcessor.from_pretrained(model_id)
        model: Any = AutoModelForImageTextToText.from_pretrained(model_id, torch_dtype=dtype)
        self.model: Any = model.to(self.device)
        self.model.eval()
        self.model_id = model_id
        self.max_new_tokens = max_new_tokens

    def generate(self, system: str, user_text: str, images_bgr: list[np.ndarray]) -> VlmOutput:
        from PIL import Image

        t0 = time.perf_counter()
        pil = []
        for b in images_bgr:
            h, w = b.shape[:2]
            s = min(1.0, 512.0 / max(h, w))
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
            ids = self.model.generate(**inputs, max_new_tokens=self.max_new_tokens, do_sample=False)
        new_tokens = ids[:, inputs["input_ids"].shape[1] :]
        text = self.processor.batch_decode(new_tokens, skip_special_tokens=True)[0].strip()
        return VlmOutput(text=text, elapsed_ms=(time.perf_counter() - t0) * 1000.0, model=self.model_id)
