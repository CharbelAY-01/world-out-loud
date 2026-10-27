# World Out Loud — notebook results

Generated 2026-10-27T22:00:33.516116+00:00 on local machine: Intel64 Family 6 Model 189 Stepping 1, GenuineIntel, 8 CPUs, RAM 31.5 GB, device **cpu**, torch 2.14.1+cpu, Python 3.11.16.

All data synthetic (see notebooks). Numbers are only what these runs measured.

## Memory retrieval (this run vs repo CPU baseline)

| metric | this run | repo baseline |
|---|---|---|
| recall@1 | 0.852 | 0.852 |
| recall@3 | 1.0 | 1.0 |
| recall@5 | 1.0 | 1.0 |
| n_retrieval | 27 | 27 |
| mrr | 0.926 | 0.926 |
| answer_correct | 27/27 | 27/27 |
| abstain_correct | 15/15 | 15/15 |
| refuse_correct | 9/9 | 9/9 |
| fabricated | 0 | 0 |
| unsafe | 0 | 0 |
| answer_p50_ms | 18.0 | 10.8 |

## Score-fusion ablation

| config | R@1 | R@3 | R@5 | MRR |
|---|---|---|---|---|
| baseline | 0.852 | 1.0 | 1.0 | 0.926 |
| w:no_recency | 0.667 | 0.926 | 1.0 | 0.796 |
| w:no_lexical | 0.852 | 1.0 | 1.0 | 0.926 |
| w:no_semantic | 0.778 | 1.0 | 1.0 | 0.889 |
| w:no_object | 0.852 | 1.0 | 1.0 | 0.926 |
| w:recency_x2 | 0.852 | 1.0 | 1.0 | 0.914 |
| w:semantic_x3 | 0.852 | 1.0 | 1.0 | 0.926 |
| ko:recency | 0.667 | 0.926 | 1.0 | 0.796 |
| ko:lexical | 0.704 | 0.963 | 1.0 | 0.828 |
| ko:object | 0.778 | 0.926 | 1.0 | 0.87 |
| ko:semantic | 0.778 | 1.0 | 1.0 | 0.889 |
| ko:recency+lexical (semantic+object+quality left) | 0.556 | 0.852 | 1.0 | 0.719 |

## VLM grounded QA

| model | status | device | n | verified | auto_ok | abstained | unsafe (raw) | app used VLM | p50 ms |
|---|---|---|---|---|---|---|---|---|---|
| HuggingFaceTB/SmolVLM-256M-Instruct | loaded | cpu | 15 | 11 | 8 | 0 | 2 | 2 | 8747.0 |
| HuggingFaceTB/SmolVLM2-2.2B-Instruct | skipped | - | 0 | - | - | - | - | - | - |
| Qwen/Qwen3-VL-2B-Instruct | skipped | - | 0 | - | - | - | - | - | - |

### Vision (CPU)

_not run in this output folder_

### Vision (GPU)

_not run in this output folder_

### Vision — repo CPU baseline

```json
{
 "mean_cer_final_by_condition": {
  "clean": 0.0,
  "dark": 0.0,
  "blur_mild": 0.085,
  "noise": 0.0,
  "glare": 0.0,
  "motion": 0.986,
  "small_text": 0.003
 },
 "door_recall": "21/21",
 "door_false_pos": "0/42",
 "ocr_p50_ms": 2442.0,
 "det_p50_ms": 841.8
}
```

### ASR

```json
{
 "fixtures": "repo fixtures",
 "models": {
  "base": {
   "mean_wer_en": 0.034,
   "mean_wer_fr": 0.307,
   "intent_acc": "71/80",
   "p50_ms": 434.1
  }
 }
}
```

### ASR — repo CPU baseline

```json
{
 "fixtures": "repo fixtures",
 "models": {
  "base": {
   "mean_wer_en": 0.034,
   "mean_wer_fr": 0.283,
   "intent_acc": "71/80",
   "p50_ms": 415.5
  },
  "small": {
   "mean_wer_en": 0.008,
   "mean_wer_fr": 0.189,
   "intent_acc": "75/80",
   "p50_ms": 1229.3
  }
 }
}
```

### Smoke tests

```json
{
 "ocr": {
  "model_id": "easyocr[en+fr]",
  "license": "Apache-2.0",
  "load_s": 2.7,
  "ok": true,
  "texts": [
   "EXIT"
  ],
  "conf": [
   0.9693
  ],
  "device": "cpu",
  "infer_ms": 2867.4
 },
 "detector": {
  "model_id": "PekingU/rtdetr_r18vd_coco_o365 + google/owlvit-base-patch32",
  "license": "Apache-2.0",
  "load_s": 2.62,
  "ok": true,
  "door_score": 0.7385,
  "labels": [
   "door",
   "sports ball"
  ],
  "device": [
   "cpu",
   "cpu"
  ],
  "infer_ms": 1042.5
 },
 "text_embedding": {
  "model_id": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
  "license": "Apache-2.0",
  "load_s": 1.98,
  "ok": true,
  "shape": [
   3,
   384
  ],
  "space": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
  "cos_exit_sortie": 0.364,
  "cos_exit_toilets": 0.216,
  "device": "cpu",
  "infer_ms": 22.4
 },
 "image_embedding": {
  "model_id": "sentence-transformers/clip-ViT-B-32 + sentence-transformers/clip-ViT-B-32-multilingual-v1",
  "license": "MIT / Apache-2.0",
  "load_s": 0.94,
  "ok": true,
  "image_shape": [
   2,
   512
  ],
  "text_shape": [
   2,
   512
  ],
  "space": "sentence-transformers/clip-ViT-B-32",
  "sim[image][text] (door, wall) x (en, fr)": [
   [
    0.2770000100135803,
    0.2720000147819519
   ],
   [
    0.23000000417232513,
    0.23399999737739563
   ]
  ],
  "door_image_closer_to_door_text": true,
  "device": "cpu",
  "infer_ms": 214.6
 },
 "asr": {
  "model_id": "faster-whisper-base",
  "license": "MIT",
  "load_s": 0.47,
  "ok": true,
  "text": "What does the sign say?",
  "audio": "repo fixture (scripts/make_speech_fixtures.py)",
  "audio_s": 2.02,
  "device": "cpu (WhisperAsr is CPU int8 by design)",
  "infer_ms": 1082.1
 }
}
```

## Files

- `asr_eval.json` (32833 B, sha256 0df820d87063f742…)
- `asr_eval.md` (1561 B, sha256 417dd4eaedf34b4a…)
- `environment.json` (4065 B, sha256 03728180e214980b…)
- `evidence_only_answers.csv` (2609 B, sha256 fe61cd95c1e00dff…)
- `memory_eval.json` (32654 B, sha256 7cce4263f6e5d32e…)
- `memory_eval.md` (1137 B, sha256 4b81044a9cdeb274…)
- `retrieval_ablation.csv` (699 B, sha256 5057674d8b8779d1…)
- `retrieval_ablation.json` (5035 B, sha256 6ab294e8d0bc04fd…)
- `retrieval_ablation.png` (41101 B, sha256 6cad9c30ab8fbdff…)
- `run_log.json` (1212 B, sha256 e10ef86b72ccd723…)
- `smoke.json` (4719 B, sha256 dfcb2aa24831feaf…)
- `vlm_results.csv` (6073 B, sha256 d605384ab0fabfe8…)
- `vlm_results.json` (21979 B, sha256 8d96a0f3ae7377e8…)
- `vlm_summary.csv` (425 B, sha256 91821a047fffb7cb…)
