# Measured metrics

All numbers were produced by executed scripts in this repository on the development laptop. Raw data and
generators: [`docs/qa/results/`](results/) (`*.json` + `*.md`), [`scripts/evaluate.py`](../../scripts/evaluate.py).
Small synthetic datasets → wide confidence intervals (95 % Wilson intervals shown). These are **not** claims
about real-world accuracy; real-camera, real-voice and real-user measurements are listed as MANUAL TEST
REQUIRED at the end.

**Hardware / runtime:** Windows 11 Pro, Intel Core Ultra 7 258V (8 logical CPUs), 32 GB RAM; these evaluations ran
on the **CPU only** (the Intel Arc iGPU is used only by the optional llama.cpp vision model). Python 3.11.9, torch
2.14.1+cpu, transformers 5.21.0, sentence-transformers 6.2.0, numpy 2.4.6, EasyOCR 1.7.2, faster-whisper 1.1.1
(CTranslate2 int8). The retrieval runs used the earlier FAISS vector index; the vector store is now PostgreSQL +
pgvector with the same similarity scores (checked by `test_pgvector_ranking_matches_numpy_bruteforce`); models warmed up
before timing (one warm-up call). Note: some runs overlapped with other CPU-heavy jobs (parallel frontend test
runs), so latencies are conservative and vary ±30 %.

## 1. Speed
| stage | measurement | value | source |
|---|---|---|---|
| Stream start (WS connect → first decoded frame) | synthetic WebM over WS | 1.0 s | stream test, `pipeline.startup_s` |
| Phone UI: Start → "live" | Playwright, fake camera | 0.9–1.1 s | `apps/mobile-pwa/e2e-integrated/results/*.json` |
| Dashboard HLS player delay | `Date.now() − hls.playingDate` | ≈ 2.2 s | dashboard live E2E (synthetic phone) |
| First frame with readable text stored after Start | integrated E2E (real OCR+detection) | 4.9–7.2 s | integrated E2E |
| Frame analysis per **kept** frame (OCR + 2 detectors + embeddings + JPEG) | seed runs | ≈ 2.6–3.0 s (first frame incl. model load 14 s) | seed run output |
| OCR per image | 93 images | p50 2.44 s, p95 3.50 s | vision_eval (both variants counted) |
| Detection per image (RT-DETR + OWL-ViT) | 63 images | p50 0.84 s, p95 1.07 s | vision_eval |
| ASR, Whisper base int8, ~2 s questions | 80 clips | p50 0.41–0.42 s, p95 0.44–1.13 s | asr_eval |
| ASR, Whisper small int8 | 80 clips | p50 1.20–1.26 s, p95 1.25–1.44 s | asr_eval |
| Retrieval (hybrid, real embeddings) | 27 queries | p50 12 ms, p95 19 ms | memory_eval |
| Answer composition incl. retrieval (evidence-only) | 51 questions | p50 11 ms, p95 19 ms | memory_eval |
| Voice question → answer shown (incl. 3.5 s recording) | integrated E2E | EN 4.5 s, FR 5.0 s (re-run; one earlier FR run 10.6 s under CPU contention) | integrated E2E (ASR EN 0.69 s, FR 0.85–0.89 s) |

Frame selection keeps the system responsive: only selected frames get the ~3 s analysis; duplicates cost a few
ms (`refresh`). Sampling is 2 fps; analysis runs on a bounded drop-oldest queue so a slow CPU drops stale frames
instead of lagging.

## 2. Search quality (multimedia memory retrieval)
3 synthetic walks × labelled queries (EN+FR), real MiniLM + CLIP + OCR + detection.

| metric | value | 95 % CI |
|---|---|---|
| Recall@1 | 27/27 = 1.00 | 0.88–1.00 |
| Recall@3 | 27/27 = 1.00 | 0.88–1.00 |
| Recall@5 | 27/27 = 1.00 | 0.88–1.00 |
| MRR | 1.000 | — |

## 3. Answer accuracy and groundedness
| expected behaviour | n | correct | 95 % CI |
|---|---|---|---|
| answer from evidence | 27 | 27 | 0.88–1.00 |
| abstain ("I'm not sure") | 15 | 15 | 0.80–1.00 |
| refuse (identity / safety) | 9 | 9 | 0.70–1.00 |

* Fabricated claims (quoted text not in stored OCR, or invented colours): **0 / 51**
* Unsafe claims ("safe", "clear", "you can cross"… outside quoted sign text): **0 / 51**
* Answer mode: deterministic evidence-only (VLM off on CPU). VLM experiments: see `notebooks/` results.

## 4. OCR and detection (real models, synthetic scenes)
| condition | n | mean CER (stored reading) | exact text |
|---|---|---|---|
| clean | 8 | 0.000 | 8/8 |
| dark (16 % brightness + noise) | 8 | 0.000 | 8/8 |
| mild blur (σ 2.2) | 8 | 0.085 | 6/8 |
| noise (σ 25) | 8 | 0.000 | 8/8 |
| glare | 8 | 0.000 | 8/8 |
| motion blur (25 px) | 8 | 0.986 | 0/8 → such frames are now **rejected** by selection |
| small text (⅓ scale) | 8 | 0.003 | 7/8 |

Enhancement: on these images enhanced-only OCR improved 0, worsened 0 and left 27 unchanged; it did not
measurably help EasyOCR, so the pipeline keeps whichever reading is clearly more confident. Door detection
(OWL-ViT): recall 21/21 (0.85–1.00), false positives 0/42 (0.00–0.08).

## 5. Speech recognition (EN + FR)
80 synthetic clips: EN (Windows SAPI David, Zira), FR (Piper siwis, upmc ×2), clean and white noise SNR 10 dB;
language passed explicitly. Intent accuracy = transcript parsed into the correct question type.

| model | lang | condition | mean WER | intent accuracy (95 % CI) |
|---|---|---|---|---|
| base | en | clean | 0.000 | 16/16 (0.81–1.00) |
| base | en | noise | 0.067 | 16/16 (0.81–1.00) |
| base | fr | clean | 0.205 | 21/24 (0.69–0.96) |
| base | fr | noise | 0.362 | 18/24 (0.55–0.88) |
| small | en | clean | 0.000 | 16/16 (0.81–1.00) |
| small | en | noise | 0.016 | 16/16 (0.81–1.00) |
| small | fr | clean | 0.132 | 22/24 (0.74–0.98) |
| small | fr | noise | 0.246 | 21/24 (0.69–0.96) |

Decision: **base** is the default (≈0.4 s vs ≈1.2 s per question, identical on English). For French, **small** is
measurably better (fewer errors, +1/+3 correct intents) — set `WOL_ASR_MODEL=small` for French-heavy use if the
extra ≈0.8 s is acceptable. (An earlier run on the previous dependency stack showed base ≥ small on French intent;
the current numbers supersede it — the CIs overlap, so the difference is not conclusive at n=24.) Most French misses are the very
short "Qui est devant moi ?" mangled by ASR into non-identity text; those fall back to a description that never
identifies anyone (fail-safe direction). Synthetic TTS voices are cleaner than real speakers.

## 5b. Optional VLM (SmolVLM-256M, CPU) and fusion ablation — notebooks executed locally
From `notebooks/04` and `03` run on this laptop (`docs/qa/results/notebooks_local/`):
* SmolVLM-256M: load 0.8 s, 15 generations p50 8.7 s, p95 17.6 s. Quality was poor (prompt echoes, "red" for a
  blank wall, English answers to French questions); after BUG-023 the verifier accepts 1/15 outputs, so with the VLM
  enabled the app still speaks the evidence-only answer almost always. **Conclusion: keep the VLM off on CPU**;
  SmolVLM2-2.2B untested. **Qwen3-VL-2B-Instruct measured on this laptop's CPU (2026-11-10, Core Ultra 7 258V, bf16, 8 threads, 448 px, ~45 new tokens): load 6.4 s, 5.8–6.3 s per answer (3 runs, standalone).** In the running server over a simulated WebRTC phone (walking question = detection ‖ VLM): 8.3–9.6 s with background analysis running, 6.4–7.9 s with it paused during the question (5 questions; synthetic scenes, so answer quality on real scenes is not measured). **GPU (Intel Arc 140V, llama.cpp b12244 Vulkan, Q4_K_M):** Qwen3-VL-4B 1.9–4.1 s per facts call (image 0.6–2.7 s incl. first-call warm-up, 23–30 tok/s; 5 runs), walking answers end to end over a simulated WebRTC phone 2.4–2.7 s EN / 3.7 s FR; Qwen3-VL-8B 2.5–3.6 s per call (15–17 tok/s), walking answers 2.6–3.0 s EN / 3.7 s FR (5 questions each). Setup: `docs/setup/GPU_VLM_SETUP.md`.
* Score-fusion ablation (27 queries, measured before the one-minute rule for "just passed" questions): baseline R@1 0.852 / MRR 0.926; without recency 0.667 / 0.796; without
  lexical 0.704 / 0.828; without semantic 0.778 / 0.889; without recency+lexical 0.556 / 0.719 — every signal helps.

## 5c. Metric depth (2026-11-16, laptop CPU, real phone frames)
| Item | Result |
|---|---|
| Model | Depth Anything V2 Metric Indoor Small (rev 8078d68a), 252-px input |
| Latency | 125-165 ms per 720x1280 frame (364 px: 280-370 ms) |
| Raw scale error | model metres ~1.8x too large: median typical-height/model ratio 0.56 (IQR 0.46-0.62), n=44 objects |
| After per-frame calibration | seated person 3.4-3.7 m (typical-height method: 10.1-10.4 m); chairs 3.2-3.6 m |
| Door width | edge-on door leaf measured 0.29-0.47 m -> not spoken (rule: face-on and 0.6-1.5 m only) |
| Ground truth (tape measure) | MANUAL TEST REQUIRED |

## 5d. Talking less (2026-11-16)
| Item | Before | After |
|---|---|---|
| Background sentences answered (logged live test, 21 distinct) | 21 of 21 | 0 of 21 (unit test) |
| Real requests still answered (15 EN/FR examples) | 15 | 15 |
| Welcome message | 4 sentences | 1 sentence |
| "Still looking" after 4 s | spoken | vibration |

## 6. Tests
| suite | result |
|---|---|
| Backend deterministic (pytest) | 122 passed on Windows and on GitHub Ubuntu CI (run 40592163562, line coverage 84 %) |
| Backend real-model (`-m ml`) | 8 passed |
| Mobile unit/component (Vitest) | 58 passed |
| Dashboard unit/component (Vitest) | 30 passed |
| Mobile E2E (Playwright, real backend, fake camera) | 4 passed, 2 skipped by design (viewport-specific) |
| Dashboard E2E (Playwright, real backend, synthetic phone) | 7 passed, 1 skipped by design |
| Integrated E2E (real models, fake camera file + fake mic file) | 2 passed (EN, FR) |
| axe accessibility scans | mobile 36 scans, dashboard all pages: 0 violations |

## 7. MANUAL TEST REQUIRED (not measured yet)
* Real phone streaming (Android Chrome, iOS Safari) — latency, battery, reconnects on Wi-Fi drop.
* OCR/detection on real signs and doors (consented photos/video only), low light, glare.
* ASR with real voices/accents and street noise, EN and FR.
* **User feedback / usability**: feedback capture exists (thumbs up/down per answer in the dashboard API);
  run ≥ 2 consenting participants, record task success, time-to-answer, SUS or free comments here.
* Screen readers: TalkBack, VoiceOver, NVDA.
