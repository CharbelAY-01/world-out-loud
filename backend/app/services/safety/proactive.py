"""Bonus: unsolicited, opt-in, carefully worded observations ("A door-like object may be visible").

Rules (all unit-tested):
* only for sessions where the user opted in (OFF by default);
* only from *observed* evidence above a confidence threshold and of meaningful size;
* per-key cooldown + global minimum interval + de-duplication of repeated text;
* at most one notice per frame, priority door > stairs > new text;
* wording never claims a door is open/closed or that a path is clear/safe.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, field

from app.core.text import normalize
from app.services.tts.phrases import t


@dataclass(slots=True)
class Notice:
    kind: str
    key: str
    text: str
    confidence: float


@dataclass(slots=True)
class ProactiveConfig:
    cooldown_s: float = 45.0
    global_min_interval_s: float = 12.0
    door_threshold: float = 0.25
    text_min_conf: float = 0.6
    min_box_area: float = 0.04
    text_repeat_s: float = 300.0


@dataclass
class _State:
    last_any: float = -1e9
    last_by_key: dict[str, float] = field(default_factory=dict)


class ProactiveEngine:
    def __init__(self, cfg: ProactiveConfig) -> None:
        self.cfg = cfg
        self._state: dict[str, _State] = {}
        self._lock = threading.Lock()

    def reset(self, session_id: str) -> None:
        with self._lock:
            self._state.pop(session_id, None)

    def evaluate(
        self,
        session_id: str,
        language: str,
        now_s: float,
        detections: list[tuple[str, float, list[float]]],
        ocr: list[tuple[str, float | None]],
        quality_flags: list[str],
    ) -> Notice | None:
        c = self.cfg
        with self._lock:
            st = self._state.setdefault(session_id, _State())
            if now_s - st.last_any < c.global_min_interval_s:
                return None

            def ready(key: str, cooldown: float) -> bool:
                return now_s - st.last_by_key.get(key, -1e9) >= cooldown

            candidates: list[Notice] = []
            for label, score, box in detections:
                area = max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])
                if area < c.min_box_area or score < c.door_threshold:
                    continue
                if label == "door" and ready("door", c.cooldown_s):
                    candidates.append(Notice("door", "door", t(language, "proactive_door"), score))
                elif label == "stairs" and ready("stairs", c.cooldown_s):
                    candidates.append(Notice("stairs", "stairs", t(language, "proactive_stairs"), score))

            good = [(txt, conf) for txt, conf in ocr if conf is not None and conf >= c.text_min_conf]
            if good and "blurry" not in quality_flags:
                joined = " ".join(txt for txt, _ in good)
                words = joined.split()
                key = "text:" + normalize(" ".join(words[:8]))
                if len(normalize(joined)) >= 3 and ready(key, c.text_repeat_s):
                    snippet = " ".join(words[:8])
                    conf = min(cf for _, cf in good)
                    candidates.append(Notice("text", key, t(language, "proactive_text", text=snippet), conf))

            if not candidates:
                return None
            priority = {"door": 0, "stairs": 1, "text": 2}
            best = sorted(candidates, key=lambda n: (priority[n.kind], -n.confidence))[0]
            st.last_any = now_s
            st.last_by_key[best.key] = now_s
            return best
