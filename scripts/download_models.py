"""Download (cache) the free, open-weight models used by World Out Loud.

All models are fetched from the public Hugging Face Hub (no token, no billing)
into the standard HF cache (or HF_HOME). Nothing is uploaded anywhere.

Usage:
    python scripts/download_models.py               # core CPU set
    python scripts/download_models.py --with-vlm    # + SmolVLM-256M (CPU-feasible VLM)
    python scripts/download_models.py --with-large-vlm  # + SmolVLM2-2.2B and Qwen3-VL-2B (large)
"""

from __future__ import annotations

import argparse
import sys
import time

CORE_MODELS = {
    # id: (license, purpose)
    "PekingU/rtdetr_r18vd_coco_o365": ("Apache-2.0", "COCO object detection (RT-DETR R18)"),
    "google/owlvit-base-patch32": ("Apache-2.0", "open-vocabulary detection: door/sign/stairs"),
    "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2": (
        "Apache-2.0",
        "multilingual text embeddings",
    ),
    "sentence-transformers/clip-ViT-B-32": ("MIT", "CLIP image embeddings"),
    "sentence-transformers/clip-ViT-B-32-multilingual-v1": ("Apache-2.0", "multilingual text->CLIP space"),
    "Systran/faster-whisper-base": ("MIT", "speech recognition (base)"),
    "Systran/faster-whisper-small": ("MIT", "speech recognition (small)"),
    "opencv/face_detection_yunet": ("MIT", "face detection for BLURRING only (privacy; no recognition)"),
    "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf": (
        "Apache-2.0 (upstream README, Small model)",
        "metric depth: distances, door width, close walls",
    ),
}
VLM_SMALL = {"HuggingFaceTB/SmolVLM-256M-Instruct": ("Apache-2.0", "small CPU-feasible VLM")}
VLM_LARGE = {
    "HuggingFaceTB/SmolVLM2-2.2B-Instruct": ("Apache-2.0", "VLM candidate (GPU/Colab recommended)"),
    "Qwen/Qwen3-VL-2B-Instruct": ("Apache-2.0", "VLM candidate (GPU/Colab recommended)"),
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--with-vlm", action="store_true")
    parser.add_argument("--with-large-vlm", action="store_true")
    parser.add_argument("--skip-easyocr", action="store_true")
    args = parser.parse_args()

    from huggingface_hub import snapshot_download

    models = dict(CORE_MODELS)
    if args.with_vlm:
        models.update(VLM_SMALL)
    if args.with_large_vlm:
        models.update(VLM_LARGE)

    failures = 0
    for repo_id, (lic, purpose) in models.items():
        t0 = time.perf_counter()
        try:
            path = snapshot_download(repo_id, allow_patterns=None)
            print(f"[ok] {repo_id} ({lic}; {purpose}) -> {path} in {time.perf_counter() - t0:.1f}s")
        except Exception as exc:  # report and continue with the others
            failures += 1
            print(f"[FAIL] {repo_id}: {exc}", file=sys.stderr)

    if not args.skip_easyocr:
        t0 = time.perf_counter()
        try:
            import easyocr

            easyocr.Reader(["en", "fr"], gpu=False, verbose=False)
            print(f"[ok] EasyOCR en+fr (Apache-2.0) in {time.perf_counter() - t0:.1f}s")
        except Exception as exc:
            failures += 1
            print(f"[FAIL] EasyOCR: {exc}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
