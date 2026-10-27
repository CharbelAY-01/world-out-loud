# Acceptance report

Date: 2026-10-27 · Commit: see `git log -1` · Environment: Windows 11, CPU only (see METRICS.md).

## Verdict
**Core QA sign-off: NOT YET GRANTED.** Every professor requirement and both bonuses are implemented, traceable
and automatically verified with substitutes (Chromium fake camera/microphone, synthetic scenes and voices). The
gate in the project specification §8 additionally requires a **real phone** end-to-end run, which has not happened in this
environment (no phone available to the build agent). Until TEST_CASES §M1 is executed and recorded, the project is
"feature-complete, automatically verified, pending real-device acceptance".

## Gate checklist
| # | gate item | status | evidence |
|---|---|---|---|
| 1 | every mandatory + bonus item implemented and traceable | PASS | REQUIREMENTS_TRACEABILITY.md (REQ-001…021) |
| 2 | no open critical/high security, privacy or data-loss issue | PASS | BUG_LOG (22 fixed incl. BUG-022 privacy; OPEN-001 is performance/medium); pip-audit 0, npm prod audit 0 |
| 3 | required automated tests pass | PASS | backend 116 (+8 real-model), mobile 58, dashboard 30, Playwright mobile/dashboard/integrated, axe 0 |
| 4 | real phone ↔ dashboard ↔ server end to end | **MANUAL TEST REQUIRED** | substitute: integrated E2E (fake camera file + fake mic file, real models, EN+FR) |
| 5 | multilingual speech + OCR answers verified (≥2 languages) | PASS (synthetic voices/scenes) | asr_eval, integrated E2E `en` + `fr` |
| 6 | privacy/retention, no face recognition, no "safe", abstention | PASS | security/privacy + answer tests, memory eval 0/51 unsafe |
| 7 | README, setup, Colab notebooks, metrics, presentation, team template | PASS | README.md, scripts/, notebooks/, METRICS.md, docs/presentation/, TEAM_RESPONSIBILITIES.md |
| 8 | final report separates VERIFIED / PARTIAL / BLOCKED / NOT VERIFIED | PASS | below |

## Requirement status summary
* **VERIFIED:** REQ-001, 002, 003 (effect on OCR not shown), 006, 010, 012, 013, 014, 015, 016, 017, 018, 020, 021,
  and engineering REQ-030…036 (automated parts), 040.
* **PARTIALLY VERIFIED (substitute devices / synthetic data):** REQ-004, 005 (synthetic scenes), 007, 008, 009
  (streaming/voice with fake devices), 011 (VLM optional, evidence-only default), 019 (E2E with fake devices),
  REQ-037 (PWA install), REQ-039 (CI green locally; GitHub run status recorded in IMPLEMENTATION_STATUS.md).
* **MANUAL TEST REQUIRED:** real phone (Android/iOS), screen readers (TalkBack/VoiceOver/NVDA), real signs/doors,
  real voices/accents, user feedback (REQ-024 feedback part), demo rehearsal (REQ-025), team table (REQ-026).
* **BLOCKED:** none. **NOT VERIFIED:** iOS Safari fragmented-MP4 ingest path; load beyond ~10k frames.

## Security & privacy review (summary)
Auth on every REST/WS/media path (tests), device isolation (tests), signed short-lived media URLs, tokens hashed,
admin password scrypt-hashed in memory, WS tokens never in URLs, logs redact tokens/passwords, rate limits on
login/pair/ask/ASR, upload type/size validation, strict id/filename validation for media and HLS (path traversal
tests), bounded queues, revoked devices lose open streams within 10 s, consent required, faces blurred in stored
frames, retention + erase consistent across files/rows/vectors, no telemetry, no third-party calls at runtime
(model downloads only at setup). Dependency advisories: Python 0, npm production 0; dev-only tooling advisories
(Vite 5 dev server/esbuild, Vitest 2) remain and require major upgrades — accepted because the demo serves built
static files from FastAPI and the dev server is only run on trusted networks.

## What would change the verdict
Run TEST_CASES §M1 on a real Android phone (and ideally iOS), record the results in METRICS §7 and the evidence
in TRACEABILITY_EVIDENCE.md; if it passes with no critical/high findings, the core QA gate is met.
