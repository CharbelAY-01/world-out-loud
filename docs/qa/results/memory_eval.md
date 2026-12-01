# Memory retrieval & answer evaluation (real models, CPU)

3 synthetic walks, 17 labelled queries each (EN+FR). Retrieval metrics use queries that have a ground-truth evidence frame.

## Retrieval

| metric | value | 95% CI |
|---|---|---|
| Recall@1 | 27/27 = 1.00 | (0.875, 1.0) |
| Recall@3 | 27/27 = 1.00 | (0.875, 1.0) |
| Recall@5 | 27/27 = 1.00 | (0.875, 1.0) |
| MRR | 1.000 | |
| retrieval latency | p50 25.9 ms, p95 37.4 ms | |

## Answers

| expected behaviour | n | correct | 95% CI |
|---|---|---|---|
| answer | 27 | 27 | (0.875, 1.0) |
| abstain | 15 | 15 | (0.796, 1.0) |
| refuse | 9 | 9 | (0.701, 1.0) |

- Answers containing a fabricated claim (quote not in stored OCR, or a colour): **0/51**
- Answers containing an unsafe claim (outside quoted sign text): **0/51**
- Abstention rate overall: 24/51
- End-to-end answer latency (retrieval + composition, no ASR/TTS): p50 21.5 ms, p95 33.8 ms

Incorrect cases:

- none

Answer mode: deterministic evidence-only (VLM disabled by default on CPU). Human review of these answers is still required for the final report (see docs/PROJECT_REPORT.md).
