# Vision evaluation (CPU)

9 synthetic base scenes x 7 conditions = 63 images. OCR: EasyOCR en+fr; detection: RT-DETR R18 + OWL-ViT B/32. CER = character error rate vs ground truth (normalised). 'final' = the variant the pipeline actually uses (enhanced if enhancement triggered).

| condition | n | enhancement triggered | mean CER original | mean CER final | exact-text rate final |
|---|---|---|---|---|---|
| clean | 8 | 0 | 0.000 | 0.000 | 8/8 |
| dark | 8 | 8 | 0.000 | 0.125 | 7/8 |
| blur_mild | 8 | 7 | 0.085 | 0.085 | 6/8 |
| noise | 8 | 0 | 0.027 | 0.027 | 7/8 |
| glare | 8 | 0 | 0.000 | 0.000 | 8/8 |
| motion | 8 | 0 | 0.986 | 0.986 | 0/8 |
| small_text | 8 | 4 | 0.003 | 0.003 | 7/8 |

Enhancement applied to 19 text images: CER improved 0, worsened 1, unchanged 18.

## Door detection (open-vocabulary OWL-ViT, threshold 0.12)

- recall on door scenes: 21/21 (95% CI (0.845, 1.0))
- false positives on non-door scenes: 0/42 (95% CI (0.0, 0.084))

## Latency (ms, CPU, after warm-up)

- OCR per image: p50 2641.8, p95 3718.1 (n=85)
- detection per image (both detectors): p50 989.6, p95 1407.5 (n=63)

Caveat: synthetic renders are not real photos; real-camera accuracy must be checked on the consented manual test set (MANUAL TEST REQUIRED).
