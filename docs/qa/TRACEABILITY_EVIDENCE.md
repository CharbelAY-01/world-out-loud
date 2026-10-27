# Traceability evidence (commands executed and their recorded outputs)

Every claim in the traceability matrix maps to one of these executed commands. Re-run them to reproduce.

| evidence | command | recorded result | artefact |
|---|---|---|---|
| backend deterministic suite | `cd backend; .venv\Scripts\python -m pytest -q` | 122 passed (Windows + GitHub CI run 40592163562) | — |
| backend real-model suite | `… -m pytest -q -m ml` (HF_HUB_OFFLINE=1) | 8 passed | — |
| backend without ML extras (CI shape) | fresh venv `pip install -e backend[dev]`, pytest | 114 passed (before 2 later tests were added) | — |
| lint / types | `ruff check app tests ../scripts`, `ruff format --check`, `mypy app` | clean; mypy 0 issues in 59 files | — |
| dependency audit | `pip_audit`; `npm audit --omit=dev` | 0 known vulnerabilities; 0 (production) | `docs/qa/results/python_licenses.md` (licences) |
| synthetic stream → HLS | `test_stream_ingest_to_hls_and_frames` | playlist + MPEG-TS segment served, epoch increments, files removed on end | — |
| stream under load (BUG-022) | 4 concurrent runs × 2 | 8/8 passed (was 3/4) | BUG_LOG |
| mobile unit | `cd apps/mobile-pwa; npx vitest run` | 58 passed | — |
| dashboard unit | `cd apps/dashboard; npx vitest run` | 30 passed | — |
| mobile E2E (fake camera, real backend :8012) | `npx playwright test` | 4 passed, 2 skipped by design; 36 axe scans 0 violations | `apps/mobile-pwa/e2e/screenshots/` |
| mobile E2E over HTTPS/WSS | `WOL_E2E_HTTPS=1 npx playwright test` | passed (reported by builder run) | — |
| dashboard E2E (backend :8011 + Vite :5174) | `npx playwright test` | 7 passed, 1 skipped by design; live `currentTime` 1.26→4.29 s, measured delay 1.73 s | `apps/dashboard/e2e/screenshots/` |
| integrated E2E, real models, EN + FR voice | `npx playwright test -c playwright.integrated.config.ts` (backend :8013) | 2 passed: "The sign says: “EXIT”.", « Le panneau indique : « SORTIE DE SECOURS » » | `apps/mobile-pwa/e2e-integrated/results/{en,fr}.json, *.png` |
| LAN HTTPS single origin | `scripts\make_cert.py` + uvicorn TLS :8443 | `/health`, `/m/`, `/dashboard/`, manifest, `sw.js` → 200 on localhost and 192.168.18.183 | — |
| ASR evaluation | `scripts\evaluate.py asr` | see asr_eval.md | `docs/qa/results/asr_eval.{md,json}` |
| vision evaluation | `scripts\evaluate.py vision` | see vision_eval.md | `docs/qa/results/vision_eval.{md,json}` |
| memory evaluation | `scripts\evaluate.py retrieval` | Recall@1 0.85, @3 1.00, MRR 0.926; answers 27/27, abstain 15/15, refuse 9/9, 0 fabricated, 0 unsafe | `docs/qa/results/memory_eval.{md,json}` |
| seed with real models | `scripts\seed_demo.py --questions` | 11 scenes → 9 kept, 1 refreshed, 1 rejected (blur); 6 demo Q&A | console output |

Fixture generation (reproducible): `datasets/synthetic_fixtures/generate.py` (scenes, WebM walk),
`scripts/make_speech_fixtures.py` (TTS questions), `scripts/make_camera_clips.py` (fake-camera `.y4m`).
