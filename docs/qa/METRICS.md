# Measured metrics

All numbers were produced by executed scripts in this repository on the development laptop. Raw data and
generators: [`docs/qa/results/`](results/) (`*.json` + `*.md`), [`scripts/evaluate.py`](../../scripts/evaluate.py).
Small synthetic datasets → wide confidence intervals (95 % Wilson intervals shown). These are **not** claims
about real-world accuracy; real-camera, real-voice and real-user measurements are listed as MANUAL TEST
REQUIRED at the end.

**Hardware / runtime:** Windows 11 Pro, 8 logical CPUs, 32 GB RAM, **no GPU**; Python 3.11.9, torch 2.5.1+cpu,
transformers 4.57.1, EasyOCR 1.7.2, faster-whisper 1.1.1 (CTranslate2 int8), FAISS 1.11.0; models warmed up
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
| OCR per image | 93 images | p50 3.76 s, p95 4.98 s | vision_eval (both variants counted) |
| Detection per image (RT-DETR + OWL-ViT) | 63 images | p50 1.24 s, p95 1.77 s | vision_eval |
| ASR, Whisper base int8, ~2 s questions | 80 clips | p50 0.43–0.53 s, p95 0.53–1.40 s | asr_eval |
| ASR, Whisper small int8 | 80 clips | p50 1.33–1.39 s, p95 1.76–2.27 s | asr_eval |
| Retrieval (hybrid, real embeddings) | 27 queries | p50 27 ms, p95 76 ms | memory_eval |
| Answer composition incl. retrieval (evidence-only) | 51 questions | p50 26 ms, p95 55 ms | memory_eval |
| Voice question → answer shown (incl. 3.5 s recording) | integrated E2E | EN 5.5 s, FR 10.6 s | integrated E2E (FR ASR 6.0 s — OPEN-001) |

Frame selection keeps the system responsive: only selected frames get the ~3 s analysis; duplicates cost a few
ms (`refresh`). Sampling is 2 fps; analysis runs on a bounded drop-oldest queue so a slow CPU drops stale frames
instead of lagging.

## 2. Search quality (multimedia memory retrieval)
3 synthetic walks × labelled queries (EN+FR), real MiniLM + CLIP + OCR + detection.

| metric | value | 95 % CI |
|---|---|---|
| Recall@1 | 23/27 = 0.85 | 0.68–0.94 |
| Recall@3 | 27/27 = 1.00 | 0.88–1.00 |
| Recall@5 | 27/27 = 1.00 | 0.88–1.00 |
| MRR | 0.926 | — |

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

| model | lang | condition | mean WER | intent accuracy |
|---|---|---|---|---|
| base | en | clean | 0.000 | 16/16 |
| base | en | noise | 0.067 | 16/16 |
| base | fr | clean | 0.216 | 21/24 |
| base | fr | noise | 0.400 | 20/24 |
| small | en | clean | 0.000 | 16/16 |
| small | fr | clean | 0.151 | 20/24 |
| small | fr | noise | 0.255 | 18/24 |

Decision: **base** is the default (3× faster, equal or better intent accuracy). Most French misses are the very
short "Qui est devant moi ?" mangled by ASR into non-identity text; those fall back to a description that never
identifies anyone (fail-safe direction). Synthetic TTS voices are cleaner than real speakers.

## 6. Tests
| suite | result |
|---|---|
| Backend deterministic (pytest) | 116 passed (also 114/114 in a core-only env without torch) |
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
