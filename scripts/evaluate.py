"""Reproducible evaluation harness. Writes JSON + Markdown results to docs/qa/results/.

    backend\\.venv\\Scripts\\python scripts\\evaluate.py asr        # Whisper WER / intent accuracy / latency (EN+FR)
    backend\\.venv\\Scripts\\python scripts\\evaluate.py vision     # OCR CER/WER, detection hits, frame selection
    backend\\.venv\\Scripts\\python scripts\\evaluate.py retrieval  # Recall@k / MRR on labelled memory queries
    backend\\.venv\\Scripts\\python scripts\\evaluate.py answers    # groundedness, abstention, fabricated claims
    backend\\.venv\\Scripts\\python scripts\\evaluate.py all

All data is synthetic (datasets/synthetic_fixtures, datasets/speech_fixtures); see METRICS.md for caveats.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import statistics
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "datasets" / "synthetic_fixtures"))
# set HF_HUB_OFFLINE=1 yourself after models are cached; forcing it here would block first-time downloads
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import app  # noqa: E402,F401  (sets the Windows OpenMP guard)

RESULTS = ROOT / "docs" / "qa" / "results"


def hardware() -> dict[str, Any]:
    info: dict[str, Any] = {
        "platform": platform.platform(),
        "python": platform.python_version(),
        "processor": platform.processor(),
        "cpu_count": os.cpu_count(),
    }
    try:
        import torch

        info["torch"] = torch.__version__
        info["cuda"] = torch.cuda.is_available()
    except ImportError:
        info["torch"] = None
    return info


def pct(vals: list[float], p: float) -> float | None:
    if not vals:
        return None
    v = sorted(vals)
    k = (len(v) - 1) * p
    lo, hi = int(k), min(len(v) - 1, int(k) + 1)
    return round(v[lo] + (v[hi] - v[lo]) * (k - lo), 1)


def edit_distance(a: list[str] | str, b: list[str] | str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def wer(ref: str, hyp: str) -> float:
    from app.core.text import normalize

    r, h = normalize(ref).split(), normalize(hyp).split()
    return edit_distance(r, h) / max(1, len(r))


def cer(ref: str, hyp: str) -> float:
    from app.core.text import normalize

    r, h = normalize(ref), normalize(hyp)
    return edit_distance(r, h) / max(1, len(r))


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """95% Wilson score interval for a proportion (small-sample honest bounds)."""
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    m = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5) / d
    return (round(max(0.0, c - m), 3), round(min(1.0, c + m), 3))


def save(name: str, data: dict[str, Any], md: str) -> None:
    RESULTS.mkdir(parents=True, exist_ok=True)
    data["generated_at"] = datetime.now(UTC).isoformat()
    data["hardware"] = hardware()
    (RESULTS / f"{name}.json").write_text(json.dumps(data, indent=2, ensure_ascii=False), "utf-8")
    (RESULTS / f"{name}.md").write_text(md, "utf-8")
    print(md)


# ----------------------------------------------------------------------------- ASR
def eval_asr(models: list[str]) -> None:
    from app.services.retrieval.query_parser import parse_query
    from app.services.speech.asr import WhisperAsr

    fx = ROOT / "datasets" / "speech_fixtures"
    manifest = json.loads((fx / "manifest.json").read_text("utf-8"))
    out: dict[str, Any] = {"models": {}, "n_clips": len(manifest)}
    lines = [
        "# ASR evaluation (faster-whisper, CPU int8)",
        "",
        f"Clips: {len(manifest)} synthetic TTS questions (EN: 2 SAPI voices; FR: 3 Piper voices), "
        "clean + white noise SNR 10 dB. Language is passed explicitly (as the app does).",
        "",
        "| model | lang | condition | n | mean WER | intent acc. (95% CI) | p50 ms | p95 ms |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for size in models:
        asr = WhisperAsr(size, "int8", 4)
        asr.transcribe((fx / manifest[0]["file"]).read_bytes(), manifest[0]["language"])  # warm-up
        rows = []
        for item in manifest:
            audio = (fx / item["file"]).read_bytes()
            t0 = time.perf_counter()
            tr = asr.transcribe(audio, item["language"])
            ms = (time.perf_counter() - t0) * 1000
            intent = parse_query(tr.text, item["language"]).intent
            rows.append(
                {
                    **item,
                    "hyp": tr.text,
                    "wer": round(wer(item["text"], tr.text), 3),
                    "ms": round(ms, 1),
                    "intent_ok": intent == item["intent"],
                    "intent_got": intent,
                }
            )
        out["models"][size] = rows
        for lang in ("en", "fr"):
            for cond in ("clean", "noise_snr10"):
                sub = [r for r in rows if r["language"] == lang and r["condition"] == cond]
                k = sum(r["intent_ok"] for r in sub)
                lo, hi = wilson(k, len(sub))
                lines.append(
                    f"| {size} | {lang} | {cond} | {len(sub)} | {statistics.mean(r['wer'] for r in sub):.3f} | "
                    f"{k}/{len(sub)} ({lo:.2f}-{hi:.2f}) | {pct([r['ms'] for r in sub], 0.5)} | "
                    f"{pct([r['ms'] for r in sub], 0.95)} |"
                )
    lines += [
        "",
        "Intent accuracy = the transcript, parsed by the app's EN/FR question parser, yields the expected "
        "intent (what matters for answering). Synthetic voices are cleaner than real users; real-user "
        "accents/noise must be checked manually (MANUAL TEST REQUIRED).",
    ]
    worst = sorted((r for rows in out["models"].values() for r in rows), key=lambda r: -r["wer"])[:6]
    lines += ["", "Worst transcripts:", ""] + [
        f"- `{r['file']}`: “{r['hyp']}” (ref “{r['text']}”, WER {r['wer']})" for r in worst
    ]
    save("asr_eval", out, "\n".join(lines) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["asr", "vision", "retrieval", "answers", "all"])
    ap.add_argument("--asr-models", default="base,small")
    a = ap.parse_args()
    if a.what in ("asr", "all"):
        eval_asr(a.asr_models.split(","))
    if a.what in ("vision", "all"):
        from eval_vision import eval_vision  # type: ignore[import-not-found]

        eval_vision(save)
    if a.what in ("retrieval", "answers", "all"):
        from eval_memory import eval_memory  # type: ignore[import-not-found]

        eval_memory(save, wilson, pct)
    return 0


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).parent))
    raise SystemExit(main())
