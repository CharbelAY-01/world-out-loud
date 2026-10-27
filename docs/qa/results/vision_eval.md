# Vision evaluation (CPU)

9 synthetic base scenes x 7 conditions = 63 images. OCR: EasyOCR en+fr; detection: RT-DETR R18 + OWL-ViT B/32. CER = character error rate vs ground truth (normalised). 'final' = what the pipeline stores: when enhancement triggers it OCRs both variants and keeps the more confident reading.

| condition | n | enhancement triggered | mean CER original | mean CER final | exact-text rate final |
|---|---|---|---|---|---|
| clean | 8 | 0 | 0.000 | 0.000 | 8/8 |
| dark | 8 | 8 | 0.000 | 0.000 | 8/8 |
| blur_mild | 8 | 7 | 0.085 | 0.085 | 6/8 |
| noise | 8 | 0 | 0.000 | 0.000 | 8/8 |
| glare | 8 | 0 | 0.000 | 0.000 | 8/8 |
| motion | 8 | 8 | 0.986 | 0.986 | 0/8 |
| small_text | 8 | 4 | 0.003 | 0.003 | 7/8 |

Enhancement triggered on 27 text images. Enhanced-only OCR vs original: improved 0, worsened 0, unchanged 27. Best-of chose the enhanced reading 10 times. Motion-blurred frames are now flagged and rejected by frame selection (they would not be stored), but are still OCR'd here to show why.

## Door detection (open-vocabulary OWL-ViT, threshold 0.12)

- recall on door scenes: 21/21 (95% CI (0.845, 1.0))
- false positives on non-door scenes: 0/42 (95% CI (0.0, 0.084))

## Latency (ms, CPU, after warm-up)

- OCR per image: p50 2442.0, p95 3504.9 (n=93)
- detection per image (both detectors): p50 841.8, p95 1072.4 (n=63)

Caveat: synthetic renders are not real photos; real-camera accuracy must be checked on the consented manual test set (MANUAL TEST REQUIRED).
