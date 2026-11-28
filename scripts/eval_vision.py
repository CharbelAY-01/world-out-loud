"""Vision evaluation: OCR CER/WER per degradation (original vs enhanced), door detection, latency."""

from __future__ import annotations

import statistics
import time
from typing import Any

import cv2
import numpy as np

CONDITIONS = ["clean", "dark", "blur_mild", "noise", "glare", "motion", "small_text"]


def degrade(img: np.ndarray, cond: str, rng: np.random.Generator) -> np.ndarray:
    from generate import degrade as base_degrade

    if cond == "clean":
        return img
    if cond == "blur_mild":
        return cv2.GaussianBlur(img, (0, 0), 2.2)
    if cond == "small_text":
        return base_degrade(img, "small", rng)
    return base_degrade(img, cond, rng)


def eval_vision(save: Any) -> None:
    import tempfile
    from pathlib import Path

    from evaluate import cer, pct, wer, wilson  # type: ignore[import-not-found]
    from generate import SCENES, render

    from app.core.config import Settings
    from app.services.container import AIServices
    from app.services.embeddings.vector_store import VectorStore
    from app.services.image_processing.enhance import enhance
    from app.services.image_processing.quality import measure

    s = Settings(data_dir=Path(tempfile.mkdtemp()))
    ai = AIServices(s, VectorStore())  # embeddings are not stored here
    base = [sc for sc in SCENES if sc.degrade is None]
    rng = np.random.default_rng(0)
    rows: list[dict[str, Any]] = []
    t_ocr: list[float] = []
    t_det: list[float] = []
    ai.run_ocr(render(base[0]))  # warm-up / model load
    ai.run_detection(render(base[0]))
    for i, sc in enumerate(base):
        clean = render(sc, seed=i)
        for cond in CONDITIONS:
            img = degrade(clean, cond, rng)
            q = measure(
                img,
                blur_threshold=s.blur_threshold,
                dark_threshold=s.dark_threshold,
                bright_threshold=s.bright_threshold,
                min_contrast=s.min_contrast,
            )
            enh = enhance(img, q.flags, q.brightness)
            ref = " ".join(sc.texts)
            row: dict[str, Any] = {
                "scene": sc.id,
                "condition": cond,
                "flags": q.flags,
                "enhanced": enh.changed,
                "ops": enh.ops,
                "ref": ref,
            }
            for variant, im in (("original", img), ("enhanced", enh.image if enh.changed else None)):
                if im is None:
                    continue
                t0 = time.perf_counter()
                res, _ = ai.run_ocr(im)
                t_ocr.append((time.perf_counter() - t0) * 1000)
                hyp = " ".join(r.text for r in res)
                row[f"{variant}_hyp"] = hyp
                row[f"{variant}_score"] = sum((r.confidence or 0.5) * len(r.normalized) for r in res)
                row[f"{variant}_cer"] = round(cer(ref, hyp), 3) if ref else (0.0 if not hyp else 1.0)
                row[f"{variant}_wer"] = round(wer(ref, hyp), 3) if ref else (0.0 if not hyp else 1.0)
            # the pipeline keeps the more confident reading (best-of original/enhanced)
            use_enh = enh.changed and row.get("enhanced_score", -1) > 1.05 * row.get("original_score", 0)
            row["final_cer"] = row["enhanced_cer"] if use_enh else row["original_cer"]
            row["final_variant"] = "enhanced" if use_enh else "original"
            t0 = time.perf_counter()
            dets, _ = ai.run_detection(enh.image if enh.changed else img)
            t_det.append((time.perf_counter() - t0) * 1000)
            row["door_detected"] = any(d.label == "door" and d.score >= 0.12 for d in dets)
            row["door_truth"] = sc.door
            row["labels"] = sorted({d.label for d in dets})
            rows.append(row)
            print(
                sc.id, cond, row.get("original_hyp"), "|", row.get("enhanced_hyp", "-"), row["door_detected"]
            )

    lines = [
        "# Vision evaluation (CPU)",
        "",
        f"{len(base)} synthetic base scenes x {len(CONDITIONS)} conditions = {len(rows)} images. OCR: EasyOCR "
        "en+fr; detection: RT-DETR R18 + OWL-ViT B/32. CER = character error rate vs ground truth "
        "(normalised). 'final' = what the pipeline stores: when enhancement triggers it OCRs both variants and keeps the more confident reading.",
        "",
        "| condition | n | enhancement triggered | mean CER original | mean CER final | exact-text rate final |",
        "|---|---|---|---|---|---|",
    ]
    for cond in CONDITIONS:
        sub = [r for r in rows if r["condition"] == cond and r["ref"]]
        fin = [r["final_cer"] for r in sub]
        exact = sum(1 for r in sub if r["final_cer"] == 0)
        lines.append(
            f"| {cond} | {len(sub)} | {sum(r['enhanced'] for r in sub)} | "
            f"{statistics.mean(r['original_cer'] for r in sub):.3f} | {statistics.mean(fin):.3f} | "
            f"{exact}/{len(sub)} |"
        )
    enh_rows = [r for r in rows if r["enhanced"] and r["ref"]]
    better = sum(1 for r in enh_rows if r["enhanced_cer"] < r["original_cer"])
    worse = sum(1 for r in enh_rows if r["enhanced_cer"] > r["original_cer"])
    chosen = sum(1 for r in enh_rows if r["final_variant"] == "enhanced")
    lines += [
        "",
        f"Enhancement triggered on {len(enh_rows)} text images. Enhanced-only OCR vs original: improved "
        f"{better}, worsened {worse}, unchanged {len(enh_rows) - better - worse}. Best-of chose the enhanced "
        f"reading {chosen} times. Motion-blurred frames are now flagged and rejected by frame selection "
        "(they would not be stored), but are still OCR'd here to show why.",
    ]
    door = [r for r in rows if r["door_truth"]]
    nodoor = [r for r in rows if not r["door_truth"]]
    tp = sum(r["door_detected"] for r in door)
    fp = sum(r["door_detected"] for r in nodoor)
    lines += [
        "",
        "## Door detection (open-vocabulary OWL-ViT, threshold 0.12)",
        "",
        f"- recall on door scenes: {tp}/{len(door)} (95% CI {wilson(tp, len(door))})",
        f"- false positives on non-door scenes: {fp}/{len(nodoor)} (95% CI {wilson(fp, len(nodoor))})",
        "",
        "## Latency (ms, CPU, after warm-up)",
        "",
        f"- OCR per image: p50 {pct(t_ocr, 0.5)}, p95 {pct(t_ocr, 0.95)} (n={len(t_ocr)})",
        f"- detection per image (both detectors): p50 {pct(t_det, 0.5)}, p95 {pct(t_det, 0.95)} (n={len(t_det)})",
        "",
        "Caveat: synthetic renders are not real photos; real-camera accuracy must be checked on the "
        "consented manual test set (MANUAL TEST REQUIRED).",
    ]
    save("vision_eval", {"rows": rows, "ocr_ms": t_ocr, "det_ms": t_det}, "\n".join(lines) + "\n")
