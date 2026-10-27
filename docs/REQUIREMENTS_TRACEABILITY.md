# Requirements traceability matrix

Source: professor's proposal *"An AI That Describes the World Out Loud"* (`docs/source/…2026 - 2027.pdf`) plus
engineering requirements from the project specification. Status vocabulary: **VERIFIED** (demonstrated by an executed test or
measurement in this environment) · **PARTIALLY VERIFIED** (works with substitutes, e.g. Chromium's fake camera;
real-device confirmation outstanding) · **MANUAL TEST REQUIRED** (needs a human, a real phone or real users) ·
**NOT VERIFIED**. Evidence paths are relative to the repo root. Last updated: 2026-10-27.

## Professor's mandatory requirements

| ID | Requirement (proposal wording) | Implementation | Tests / evidence | UI location | Status |
|---|---|---|---|---|---|
| REQ-001 | Multimedia database that stores and searches images with text, objects and time | `backend/app/models/orm.py`, Alembic `0001`, `services/embeddings/vector_store.py` (FAISS), `services/retrieval/hybrid.py` | `tests/test_vectors_streaming.py` (migrations, FAISS add/remove/rebuild/reconcile, restart persistence), `tests/test_answers.py::test_search_hybrid_by_text_and_object`, `docs/qa/results/memory_eval.md` | Dashboard Timeline, Search | VERIFIED |
| REQ-002 | Image processing picks good frames (sharp, new, informative) | `services/image_processing/quality.py`, `services/frame_selection/selector.py`, new-text check in `workers/frame_processor.py` | `tests/test_image_processing.py` (16 tests incl. featureless-wall and motion-blur regressions); stream test keeps 2–5 of ~30 sampled frames for 3 scenes | Timeline badges (reason, flags); Live counters | VERIFIED |
| REQ-003 | Improve poor frames | `services/image_processing/enhance.py`; best-of OCR in `frame_processor.py` | `test_enhancement_*`; `docs/qa/results/vision_eval.md` (honest: no OCR gain on synthetic set; used for display/detection) | Frame drawer: original vs enhanced | VERIFIED (effect on OCR not shown) |
| REQ-004 | Read text (OCR) on signs and labels | `services/ocr/engine.py` (EasyOCR en+fr) | `tests/test_ml_models.py::test_easyocr_reads_signs` (4 signs EN/FR), vision eval CER 0.000 on clean signs | Drawer OCR overlay + list | VERIFIED (synthetic signs); real signs MANUAL TEST REQUIRED |
| REQ-005 | Spot objects in each frame | `services/detection/engine.py` (RT-DETR + OWL-ViT) | `test_ml_models.py::test_detector_finds_door…`; vision eval: door recall 21/21, FP 0/42 (synthetic) | Drawer detection boxes | VERIFIED (synthetic); real scenes MANUAL TEST REQUIRED |
| REQ-006 | Stores frames with text, objects and time; finds them by time or by meaning | `frames`, `ocr_spans`, `detections`, `embeddings`; temporal scopes + semantic signals | `test_answers.py` (just-passed, explicit "5 minutes ago", stale view), memory eval Recall@1 0.85 / @3 1.00, MRR 0.93 | Timeline filters (time, label, text), Search | VERIFIED |
| REQ-007 | Stream the phone camera live to the server (WebRTC, RTSP or **HLS**) | `apps/mobile-pwa/src/lib/streamer.ts` (MediaRecorder → WSS), `api/routes_system.py::ingest_ws`, `services/streaming/*` (ffmpeg → HLS) | `test_vectors_streaming.py::test_stream_ingest_to_hls_and_frames` (real ffmpeg, playlist + MPEG-TS segment), mobile E2E (fake camera → `frames_out>0`, HTTPS/WSS run), integrated E2E | Mobile Live screen; Dashboard Live | PARTIALLY VERIFIED — real phone MANUAL TEST REQUIRED |
| REQ-008 | Dashboard displays the live stream from the device | `apps/dashboard/src/components/HlsPlayer.tsx`, `pages/Live.tsx` | `apps/dashboard/e2e/live.spec.ts`: video `currentTime` advanced 1.6→4.7 s, measured player delay ≈2.2 s (synthetic phone) | Dashboard Live | PARTIALLY VERIFIED — real phone MANUAL TEST REQUIRED |
| REQ-009 | Listens to the user's question and speaks the answer aloud | `apps/mobile-pwa/src/lib/recorder.ts`, `speech.ts`; `/questions/transcribe` | Integrated E2E (fake mic plays spoken question → Whisper → answer rendered; speech scheduler unit tests); audible TTS not machine-verifiable | Mobile Ask button, answer card | PARTIALLY VERIFIED — hearing TTS on a phone MANUAL TEST REQUIRED |
| REQ-010 | Speech → text and find the most relevant stored frames | `services/speech/asr.py`, `services/retrieval/*` | `docs/qa/results/asr_eval.md` (80 clips), memory eval | Dashboard Q&A evidence | VERIFIED (synthetic voices) |
| REQ-011 | A vision-language model writes a short answer based only on what the camera saw | `services/vlm/adapter.py`, `answering.py` (verifier, fallback) | VLM is **OFF by default on CPU**; deterministic evidence-only composer answers by default. VLM path: verifier unit tests; local SmolVLM-256M run and Colab experiments in `notebooks/04_*` | Runtime badge (evidence-only vs VLM) | PARTIALLY VERIFIED — see note ① |
| REQ-012 | Says "I'm not sure" when evidence is weak | `answering.py`, phrases | `test_answers.py` (empty memory, no text, low OCR conf, stale view, object not seen, colour trap, named-content-not-seen); memory eval abstain 15/15 | Mobile "uncertain" card; dashboard reasons | VERIFIED |
| REQ-013 | Works in at least two languages (EN, FR) | i18n dictionaries (mobile), FR/EN parser + templates (backend), Whisper `language` | Parser tests (17 EN/FR cases), `test_reads_sign_fr`, ASR eval FR, integrated E2E **fr** project, FR UI E2E | Language selector | VERIFIED (EN+FR); Arabic not offered |
| REQ-014 | Dashboard shows live status, timeline of stored frames, past Q&A | `apps/dashboard/src/pages/{Overview,Live,Timeline,QA}.tsx` | dashboard unit tests 30/30, E2E journey (1440 + 1024), axe 0 violations | Dashboard | VERIFIED |
| REQ-015 | Never say something is "safe"; admit uncertainty | `safety/policy.py`, safety intent refusal, final unsafe-claim scan | `test_language_and_safety.py` (unsafe-claim detector), `test_safety_questions_never_get_safe`, memory eval unsafe claims 0/51 | — | VERIFIED |
| REQ-016 | No face recognition | No recognition code; Haar detection only to blur stored frames; identity questions refused | `test_identity_refused_and_never_names`, code review (no face embeddings, no comparison) | Privacy screen states it | VERIFIED |
| REQ-017 | Keep only what you need; delete old frames | frame selection; retention sweep (default 24 h, editable); Erase my session | `test_erase_session_removes_media_rows_and_vectors`, `test_retention_purge_expired`, `test_delete_single_frame` | Mobile Privacy, Dashboard Settings/Sessions | VERIFIED |
| REQ-018 | Test only with people who agree | Mandatory consent screen + `consent=true` required by API; consent timestamp stored | `test_consent_required`, mobile E2E consent gating | Mobile onboarding | VERIFIED (process for human tests documented in TEST_PLAN) |
| REQ-019 | Workflow STREAM → REMEMBER → ASK → ANSWER end to end | all of the above | `apps/mobile-pwa/e2e-integrated/` EN + FR: fake camera + fake mic → real models → "The sign says: “EXIT”." / « SORTIE DE SECOURS » (`e2e-integrated/results/*.json`) | Mobile + Dashboard | PARTIALLY VERIFIED — real phone MANUAL TEST REQUIRED |

① The proposal asks for a VLM-written answer. On a CPU-only laptop the default answer mode is the honest
deterministic evidence-only composer (the project specification requires it as the CPU fallback); the VLM adapter is implemented,
configurable (`WOL_VLM_BACKEND=smolvlm`) and fail-closed. Measured locally (notebook 04): SmolVLM-256M takes
≈9 s per answer on CPU and its outputs are mostly rejected by the verifier (1/15 accepted), so it adds little on CPU;
larger VLMs require a GPU and remain untested. This is a documented deviation, not a hidden gap.

## Bonus requirements

| ID | Requirement | Implementation | Evidence | Status |
|---|---|---|---|---|
| REQ-020 | Warnings without being asked (closed door in front of you) | `safety/proactive.py`, opt-in toggle (mobile Settings/Live), notices endpoint + event | `test_proactive_engine_threshold_cooldown_dedup`, `test_proactive_off_by_default_and_on_when_opted_in`, mobile speech-scheduler tests (never interrupts answers) | VERIFIED (logic); wording deliberately says "may be visible… can't tell if open or closed" |
| REQ-021 | Improve blurry or dark images before analysis | `enhance.py`, best-of OCR, motion-blur rejection | unit tests + vision eval (measured honestly) | VERIFIED |

## Deliverables

| ID | Deliverable | Location | Status |
|---|---|---|---|
| REQ-022 | Git repository + README | `README.md`, git history, private repo github.com/CharbelAY-01/world-out-loud | VERIFIED |
| REQ-023 | Short presentation | `docs/presentation/` | VERIFIED (content) |
| REQ-024 | Test results: speed, search quality, answer accuracy, feedback | `docs/qa/METRICS.md`, `docs/qa/results/` | speed/search/accuracy VERIFIED (synthetic); **user feedback MANUAL TEST REQUIRED** (feedback capture implemented: thumbs in dashboard/API) |
| REQ-025 | Live demo + Q&A per member | `docs/presentation/DEMO_SCRIPT.md`, `PROFESSOR_QA.md` | MANUAL TEST REQUIRED (rehearsal) |
| REQ-026 | Team responsibilities | `docs/TEAM_RESPONSIBILITIES.md` (template; contributions to be filled by the team) | template VERIFIED; content MANUAL |

## Engineering requirements (project specification)

| ID | Requirement | Evidence | Status |
|---|---|---|---|
| REQ-030 | Zero mandatory cost, CPU-only path | all models local; `docs/DEPLOYMENT_AND_COLAB_LIMITS.md` cost table | VERIFIED |
| REQ-031 | Auth: admin login, one-time pairing, device tokens, roles, signed media URLs, WS auth via first message | `auth/security.py`, `api/deps.py`; `test_security_privacy.py` (13 tests) | VERIFIED |
| REQ-032 | Session isolation between devices | `test_session_isolation_between_devices` | VERIFIED |
| REQ-033 | Input validation, size limits, path traversal, rate limits | `test_upload_validation`, `test_media_requires_valid_scoped_token`, `test_login_rate_limited`, chunk size limit | VERIFIED |
| REQ-034 | Bounded queues, backpressure, cleanup of ffmpeg on disconnect | `pipeline.py`, `manager.py`; `test_stream_*` (disconnect → interrupted, process gone; garbage bytes) | VERIFIED |
| REQ-035 | Reconnect with new epoch | `test_stream_ingest_to_hls_and_frames` (epoch+1), streamer backoff unit tests | VERIFIED (synthetic) |
| REQ-036 | Accessible mobile PWA (WCAG 2.2 AA-aligned) | axe 0 violations (36 scans), keyboard/focus tests, 320–844 px | automated VERIFIED; **screen-reader (TalkBack/VoiceOver/NVDA) MANUAL TEST REQUIRED** |
| REQ-037 | Installable PWA, offline shell | manifest + service worker served (`/m/manifest.webmanifest`, `/m/sw.js` 200 over HTTPS) | PARTIALLY VERIFIED — install on device MANUAL |
| REQ-038 | Colab notebooks for experiments (no serving) | `notebooks/` 00–06, `notebooks/tools/run_local.py` | PARTIALLY VERIFIED: 00, 01, 03, 04, 06 executed headlessly on this CPU laptop (results in `docs/qa/results/notebooks_local/`); 02, 05 not run; Colab/GPU cells NOT RUN (no Colab session available to the agent) |
| REQ-039 | CI: lint, types, tests, builds; heavy ML job manual | `.github/workflows/ci.yml`, `ml-tests.yml`; GitHub run 40588359108: backend 116 passed (84% coverage), pip-audit clean, frontend 30+58, mobile E2E 2/2 on Ubuntu | VERIFIED |
| REQ-040 | Prompt injection in signs treated as data | `test_prompt_injection_sign_is_read_as_data`, VLM `<ocr>` tagging + verifier | VERIFIED |
