# Test plan

## Scope and levels
| level | tool | where | runs in CI | what it proves |
|---|---|---|---|---|
| Backend unit | pytest | `backend/tests/test_image_processing.py`, `test_language_and_safety.py` | yes | thresholds, enhancement, selection, EN/FR parsing, normalisation, safety detector, verifier, phrases, log redaction |
| Backend integration | pytest + TestClient + real ffmpeg + PostgreSQL/pgvector (`docker compose up -d db`; `WOL_TEST_DATABASE_URL`) | `test_answers.py`, `test_security_privacy.py`, `test_vectors_streaming.py` | yes | API, auth, isolation, retention/erase consistency, pgvector search + transactional vector deletes, PostgreSQL migrations, streaming → HLS + frames, events WS |
| Real-model tests | pytest `-m ml` | `test_ml_models.py` | manual workflow | EasyOCR, RT-DETR/OWL-ViT, MiniLM/CLIP, Whisper on fixtures |
| Evaluations | `scripts/evaluate.py` | `docs/qa/results/` | manual | ASR WER/intent, OCR CER, detection, Recall@k/MRR, groundedness, latency |
| Frontend unit/component | Vitest + RTL | `apps/*/src/**/*.test.tsx` | yes | states, i18n, a11y semantics, ask state machine, speech scheduler, filters, dialogs |
| E2E (UI + real backend) | Playwright + axe | `apps/mobile-pwa/e2e`, `apps/dashboard/e2e` | mobile journey in CI | onboarding → stream → ask → stop → erase; dashboard journey + live HLS playback; axe scans |
| Integrated E2E (real models) | Playwright, fake camera file + fake mic file | `apps/mobile-pwa/e2e-integrated` | manual | STREAM→REMEMBER→ASK(voice)→ANSWER in EN and FR |
| Manual | checklists | `TEST_CASES.md` §M | no | real phone, screen readers, real signs, user feedback |

Test doubles: backend integration tests replace OCR/detection/ASR with deterministic doubles that return the
synthetic scenes' ground truth (identified by a colour marker in the floor corner). They test *our* logic;
model quality is measured separately by the real-model tests and evaluations. No assertion is skipped or
mocked away; when a real-model fixture is missing the ml test fails loudly.

## Data
Only synthetic, licence-free data is committed: rendered scenes (`datasets/synthetic_fixtures/generate.py`),
generated WebM walks, TTS question fixtures (`scripts/make_speech_fixtures.py`, voices: Windows SAPI, Piper
siwis CC-BY-4.0, Piper upmc CC-BY-SA-4.0). Real images/recordings of people are never committed; manual tests
with people require their informed consent (consent screen + verbal confirmation, record date and initials only).

## How to run
```powershell
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1            # everything CI runs
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1 -WithMl    # + real-model tests
backend\.venv\Scripts\python scripts\evaluate.py all                       # metrics -> docs/qa/results
```
Mobile E2E: start a backend on :8012 (`WOL_DATA_DIR=../.dev-mobile WOL_ADMIN_PASSWORD=devpass`), then
`cd apps/mobile-pwa; npx playwright test`. Dashboard E2E: backend on :8011, then `cd apps/dashboard;
npx playwright test` (needs Google Chrome or Edge for H.264 playback).

### Integrated E2E (real models)
1. Speech fixtures: `.venv-tools\Scripts\python scripts\make_speech_fixtures.py` (a tools venv with `piper-tts`);
   camera clips: `backend\.venv\Scripts\python scripts\make_camera_clips.py` (→ `.dev-e2e/*.y4m`).
2. Backend: `cd backend; $env:WOL_DATA_DIR="../.dev-e2e/data"; $env:WOL_ADMIN_PASSWORD="devpass";
   $env:HF_HUB_OFFLINE="1"; $env:WOL_PRELOAD_MODELS="true"; .venv\Scripts\python -m uvicorn app.main:app --port 8013`
3. `cd apps/mobile-pwa; npx playwright test -c playwright.integrated.config.ts`

## Entry / exit criteria
Exit (core QA gate from the project specification §8): all automated suites green; no open critical/high bug; every mandatory
and bonus requirement traceable; EN+FR verified; privacy/no-face-recognition/no-safe-claims verified; real-phone
end-to-end run recorded — **until that run happens the project is not QA-signed-off** (see ACCEPTANCE_REPORT.md).
