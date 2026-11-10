# Requirements traceability matrix

Source: professor's proposal *"An AI That Describes the World Out Loud"* (`docs/source/…2026 - 2027.pdf`) plus
engineering requirements from the project specification. Status vocabulary: **VERIFIED** (demonstrated by an executed test or
measurement in this environment) · **PARTIALLY VERIFIED** (works with substitutes, e.g. Chromium's fake camera;
real-device confirmation outstanding) · **MANUAL TEST REQUIRED** (needs a human, a real phone or real users) ·
**NOT VERIFIED**. Evidence paths are relative to the repo root. Last updated: 2026-10-29 (WebRTC / accessibility / HTTPS upgrade: REQ-041…REQ-060).

## Professor's mandatory requirements

| ID | Requirement (proposal wording) | Implementation | Tests / evidence | UI location | Status |
|---|---|---|---|---|---|
| REQ-001 | Multimedia database that stores and searches images with text, objects and time | `backend/app/models/orm.py`, Alembic `0001`, `services/embeddings/vector_store.py` (FAISS), `services/retrieval/hybrid.py` | `tests/test_vectors_streaming.py` (migrations, FAISS add/remove/rebuild/reconcile, restart persistence), `tests/test_answers.py::test_search_hybrid_by_text_and_object`, `docs/qa/results/memory_eval.md` | Dashboard Timeline, Search | VERIFIED |
| REQ-002 | Image processing picks good frames (sharp, new, informative) | `services/image_processing/quality.py`, `services/frame_selection/selector.py`, new-text check in `workers/frame_processor.py` | `tests/test_image_processing.py` (16 tests incl. featureless-wall and motion-blur regressions); stream test keeps 2–5 of ~30 sampled frames for 3 scenes | Timeline badges (reason, flags); Live counters | VERIFIED |
| REQ-003 | Improve poor frames | `services/image_processing/enhance.py`; best-of OCR in `frame_processor.py` | `test_enhancement_*`; `docs/qa/results/vision_eval.md` (honest: no OCR gain on synthetic set; used for display/detection) | Frame drawer: original vs enhanced | VERIFIED (effect on OCR not shown) |
| REQ-004 | Read text (OCR) on signs and labels | `services/ocr/engine.py` (EasyOCR en+fr) | `tests/test_ml_models.py::test_easyocr_reads_signs` (4 signs EN/FR), vision eval CER 0.000 on clean signs | Drawer OCR overlay + list | VERIFIED (synthetic signs); real signs MANUAL TEST REQUIRED |
| REQ-005 | Spot objects in each frame | `services/detection/engine.py` (RT-DETR + OWL-ViT) | `test_ml_models.py::test_detector_finds_door…`; vision eval: door recall 21/21, FP 0/42 (synthetic) | Drawer detection boxes | VERIFIED (synthetic); real scenes MANUAL TEST REQUIRED |
| REQ-006 | Stores frames with text, objects and time; finds them by time or by meaning | `frames`, `ocr_spans`, `detections`, `embeddings`; temporal scopes + semantic signals | `test_answers.py` (just-passed, explicit "5 minutes ago", stale view), memory eval Recall@1 0.85 / @3 1.00, MRR 0.93 | Timeline filters (time, label, text), Search | VERIFIED |
| REQ-007 | Stream the phone camera live to the server (WebRTC, RTSP or **HLS**) — *since the upgrade WebRTC is primary (REQ-041); this HLS path is the fallback* | `apps/mobile-pwa/src/lib/streamer.ts` (MediaRecorder → WSS), `api/routes_system.py::ingest_ws`, `services/streaming/*` (ffmpeg → HLS) | `test_vectors_streaming.py::test_stream_ingest_to_hls_and_frames` (real ffmpeg, playlist + MPEG-TS segment), mobile E2E (fake camera → `frames_out>0`, HTTPS/WSS run), integrated E2E | Mobile Live screen; Dashboard Live | PARTIALLY VERIFIED — real phone MANUAL TEST REQUIRED |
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
| REQ-039 | CI: lint, types, tests, builds; heavy ML job manual | `.github/workflows/ci.yml`, `ml-tests.yml`; GitHub run 40592163562: backend 122 passed (84% coverage), pip-audit clean, frontend 30+58, mobile E2E 2/2 on Ubuntu | VERIFIED |
| REQ-040 | Prompt injection in signs treated as data | `test_prompt_injection_sign_is_read_as_data`, VLM `<ocr>` tagging + verifier | VERIFIED |

## WebRTC / accessibility / HTTPS upgrade (the WebRTC/accessibility/HTTPS upgrade specification)
"Fake devices" = Chromium `--use-fake-device-for-media-stream` or Python aiortc peers. Results:
[docs/qa/POST_UPGRADE_ACCEPTANCE_REPORT.md](qa/POST_UPGRADE_ACCEPTANCE_REPORT.md).

| ID | Requirement | Implementation | Tests / evidence | UI location | Status |
|---|---|---|---|---|---|
| REQ-041 | WebRTC phone → server live video (mandatory transport) | `apps/mobile-pwa/src/lib/rtcClient.ts`; `backend/app/services/webrtc/rooms.py` (`_negotiate`, `_pump_phone_video`); `api/routes_rtc.py` | `test_webrtc_ingest_relay_and_consented_two_way_audio`; mobile `e2e/call.spec.ts`; HTTPS `e2e-integrated/demo.spec.ts` (phone live 0.9 s) | Phone Assistance screen | PARTIALLY VERIFIED (fake devices; real phone MANUAL TEST REQUIRED) |
| REQ-042 | Server samples WebRTC frames into the existing memory pipeline (selection, OCR, objects, FAISS) | `main.py::on_rtc_frame` → `FrameProcessor`; `rooms.py` sampling at `analysis_fps` | ingest test (distinct scenes stored); demo E2E (real EasyOCR reads "EXIT" from WebRTC frames, 4 sampled); integrated EN/FR E2E | Dashboard timeline | VERIFIED (synthetic video) |
| REQ-043 | Dashboard live WebRTC video of the phone | `apps/dashboard/src/lib/rtc.ts`, `useRtc.ts`, `components/WebRtcLive.tsx`; server fan-out `ForwardedVideoTrack` (15 fps cap, drop-oldest) | dashboard `e2e/webrtc.spec.ts`; demo E2E (14 fps decoded, live ≈ 1.5 s) | Dashboard → Live | PARTIALLY VERIFIED |
| REQ-044 | Laptop mic → phone and phone mic → laptop (two-way call) | `rooms.py` `_pump_operator_audio` / `_pump_phone_audio`, `tracks.py::ForwardedAudioTrack`; CallPanel; phone `CallUi.tsx` | ingest test (tone energy both ways); `webrtc.spec.ts`; demo E2E (`totalAudioEnergy` rises both ways) | Dashboard call panel; phone Call region | PARTIALLY VERIFIED (real audio/echo MANUAL) |
| REQ-045 | Call request / accept / decline / cancel / end / ring timeout, mute | `services/webrtc/call.py` (`CallState`), `rooms.py::_call_action` | `test_call_state_machine_rules`; `src/call.test.tsx`; `rtcClient.test.ts`; `src/test/rtc.test.tsx` (dashboard) | both apps | VERIFIED (automated) |
| REQ-046 | Consent: phone mic only after the user accepts/requests; operator can never switch on the phone camera/mic; no audio outside calls | server gating in pumps (`call.active`, holder, mute); phone opens mic only after Accept; helper audio muted locally outside calls | ingest test (silence before/after); demo E2E (`audioSender` null before Accept / while ringing / after End); `rtcClient.test.ts` "active WITHOUT the user's accept never opens the microphone"; BUG-039 | status list "Microphone: …" | VERIFIED (automated) |
| REQ-047 | No recording of call audio / whole WebRTC session by default | audio frames only forwarded in memory (`tracks.py`), only sampled stills enter the pipeline | code path review + ingest test (no media files besides selected frames); `privacy.noAudio` text | Phone Privacy | VERIFIED (automated + review) |
| REQ-048 | Signaling over WSS with auth, session ownership, origin check, size/rate limits, revocation | `api/routes_rtc.py` (`origin_allowed`, fixed-schedule re-auth), `rooms.py::_check_rate` | `test_signaling_authorization_and_validation`, `test_signaling_origin_policy`, `test_revoked_device_signaling_socket_is_closed`, `test_revoked_device_is_closed_even_while_it_keeps_sending` | — | VERIFIED |
| REQ-049 | SDP / ICE validation | `rooms.py::_negotiate`, `_add_candidate` | authorization test (bad SDP, missing m=video, bad candidate) | — | VERIFIED |
| REQ-050 | Reconnect with back-off, ICE restart, replaced phone, cleanup on end/erase | `rtcClient.ts`; `rooms.py` (replace → close 4000, `close_room`); `routes_sessions.py::close_rtc` | `rtcClient.test.ts` (8 recovery tests); `test_reconnecting_phone_replaces_and_closes_old_socket`; ingest test (erase closes both peers) | phone announcements | PARTIALLY VERIFIED (real Wi-Fi loss MANUAL) |
| REQ-051 | Trusted HTTPS for LAN phones: local CA + SAN leaf, one TLS origin, WSS | `scripts/https_local_ca.py`, `scripts/windows/setup-https.ps1`, `start-secure.ps1` | `tests/test_https_ca.py` (4); `scripts/https_check.py` 12/12 against live TLS server; demo E2E over HTTPS | — | PARTIALLY VERIFIED (CA install on a real phone MANUAL) |
| REQ-052 | CA private key never shared; only the public CA exported | `https_local_ca.py export`; `.gitignore` (`/certs/`, `*.pem`); icacls ACL in `setup-https.ps1` | `test_https_ca.py` (public-only export); HTTPS_SECURITY_CHECKLIST | — | VERIFIED |
| REQ-053 | Secure-context detection and guidance (never bypass warnings) | `apps/mobile-pwa/src/screens/SecureContext.tsx` | `src/call.test.tsx` "http on a phone…"; `e2e/call.spec.ts` secure-context gate | phone gate screen | VERIFIED (automated) |
| REQ-054 | Windows setup, firewall (TCP + UDP for the base interpreter), checks, troubleshooting docs | `scripts/windows/check-https.ps1`; `docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md` | check script run on the dev laptop (firewall PASS lines) | — | PARTIALLY VERIFIED (phone reachability on user's networks never confirmed) |
| REQ-055 | Blind-first phone UX: Start assistance, Ask AI (tap/tap), Speak to a person, Repeat, Pause/Stop, More options, Hear instructions | `apps/mobile-pwa/src/screens/Live.tsx`, `components/CallUi.tsx`, `HearInstructions.tsx`, `i18n/strings.ts` (EN/FR) | `src/call.test.tsx`, `src/app.test.tsx`, journey + call E2E, axe 0 violations | phone | PARTIALLY VERIFIED (TalkBack/VoiceOver MANUAL) |
| REQ-056 | Accessible incoming-call dialog (focus, name, description, no auto-accept) | `CallUi.tsx` | `src/call.test.tsx`, `e2e/call.spec.ts`, demo E2E (`toBeFocused`) | phone | VERIFIED (automated) / screen reader MANUAL |
| REQ-057 | Audio arbitration: AI question pauses call mic; helper ducked during app speech; proactive notices suppressed in calls; answers not announced twice | `LiveContext.tsx`, `useAsk.ts`, `speech.ts`, `Live.tsx` (`ttsSpeaksAnswers`) | `src/call.test.tsx` "during a call…"; `rtcClient.test.ts` "AI question during a call…"; demo E2E (AI question during call, mic restored) | phone | VERIFIED (automated); iOS volume ducking not possible (documented) |
| REQ-058 | Technology rationale, decisions, glossary, sequence diagrams | `docs/architecture/WHY_EACH_TECHNOLOGY.md`, `docs/architecture/DECISIONS.md` | review against code (paths corrected 2026-10-29) | — | VERIFIED (docs) |
| REQ-059 | Blind user journey + manual device / accessibility matrices | `docs/ux/BLIND_USER_JOURNEY.md`, `docs/qa/WEBRTC_MANUAL_DEVICE_MATRIX.md`, `docs/qa/ACCESSIBILITY_MANUAL_REPORT.md` | documents | — | VERIFIED (docs); the tests themselves MANUAL TEST REQUIRED |
| REQ-060 | Original professor scope preserved (regression) | — | backend 142 tests incl. real models; integrated EN/FR E2E; mobile + dashboard E2E | — | VERIFIED |

## Native phone app (user request 2026-11-10: downloadable Android/iOS app, Flutter)
| ID | Requirement | Implementation | Tests / evidence | UI location | Status |
|---|---|---|---|---|---|
| REQ-061 | Installable Android app (Flutter) talking to the same server | `apps/mobile-flutter/`, `scripts/windows/build-android.ps1` → `dist/WorldOutLoud.apk` | release APK built (aapt: package `org.worldoutloud.world_out_loud`, minSdk 24, targetSdk 36); `flutter analyze` 0 issues | phone | PARTIALLY VERIFIED (not yet installed on a phone) |
| REQ-062 | WebRTC phone → server video + consented two-way call in the app | `lib/src/rtc/rtc_controller.dart`, `webrtc_media.dart` | `test/rtc_controller_test.dart` (14: offer without mic, mic only after Accept + active, decline, no-helper, mic denied, AI pause, fatal codes, reconnect, erase, stop) | phone | PARTIALLY VERIFIED (logic only; media MANUAL) |
| REQ-063 | TLS trust without installing a CA on the phone; checks never disabled | `lib/src/net/api.dart::buildSecurityContext`, bundled `assets/certs/laptop-ca.pem` | `test/server_integration_test.dart` against live HTTPS backend: without CA → rejected; with CA → pair, session, WSS ready, ping/pong, question, erase; APK scanned: 0 private-key fragments | — | VERIFIED (laptop) / MANUAL on phone |
| REQ-064 | Blind-first accessible screens in the app (EN/FR) | `lib/src/ui/screens.dart`, `l10n.dart` | `test/app_test.dart` (12: onboarding, pairing errors, French, answer spoken once, screen-reader mode, incoming call dialog, missed call, stop confirm, erase counts, mic denied, tap-target + contrast guidelines) | phone | PARTIALLY VERIFIED (TalkBack MANUAL) |
| REQ-065 | iOS app | `apps/mobile-flutter/ios` (Info.plist permission texts) | not built (no Mac) | — | BLOCKED (needs macOS + Xcode) |

