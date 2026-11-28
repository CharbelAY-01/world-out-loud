# Test cases

Automated cases are listed by journey (the project specification §7) with the test that covers them; manual cases (§M) have
step-by-step checklists. Result column reflects the latest run in this environment.

## Automated (by acceptance journey)
| # | journey | automated coverage | result |
|---|---|---|---|
| 1 | install/develop without GPU or paid keys | `scripts/bootstrap_windows.ps1`; core-only env 114/114 | PASS (Windows dev machine) |
| 2 | open PWA via HTTPS, consent, English, camera/mic | mobile E2E (`WOL_E2E_HTTPS=1` run), consent gating | PASS with fake devices |
| 3 | stream, see video on phone + dashboard, truthful status, measured delay | `test_stream_ingest_to_hls_and_frames`, mobile E2E `frames_out>0`, dashboard `live.spec.ts` currentTime advancing, delay ≈2.2 s | PASS (synthetic phone) |
| 4 | changing scenes → selected (not all) frames; blur/dark/duplicate rules; OCR + objects on timeline | `test_image_processing.py`, stream test 2–5 kept of ~30 sampled, dashboard timeline E2E | PASS |
| 5 | English sign → grounded spoken answer | integrated E2E `en` (voice), `test_reads_current_sign_en` | PASS (fake camera/mic) |
| 6 | "sign I just passed" → old frame, not current | `test_door_i_just_passed_uses_old_frame_not_current_view`, `test_just_passed_excludes_sign_currently_in_view`, memory eval | PASS |
| 7 | French scenario | integrated E2E `fr`, `test_reads_sign_fr`, FR UI E2E | PASS |
| 8 | something not shown → "I'm not sure" | `test_object_not_seen_says_not_sure`, `test_named_content_not_seen…`, `test_hallucination_trap_colour…` | PASS |
| 9 | low light, blur, duplicates → enhancement/filtering, uncertainty | selector + enhancement tests, `test_low_confidence_ocr_is_uncertain`, vision eval | PASS |
| 10 | proactive on → throttled non-guarantee notices; off → silence | `test_proactive_engine_threshold_cooldown_dedup`, `test_proactive_off_by_default_and_on_when_opted_in`, mobile speech scheduler tests | PASS |
| 11 | search by time, object, OCR phrase; inspect evidence | `test_search_hybrid_by_text_and_object`, `test_frames_listing…`, dashboard E2E (filter "exit"/"door", drawer) | PASS |
| 12 | disconnect, permission denied, mic muted, corrupt media, offline, empty index, missing model, ASR timeout | stream interrupted test, garbage-bytes test, `test_upload_validation`, `test_transcribe…` (422/415), `test_empty_memory`, mobile unit tests (permission denied, offline banner, ASR 503/504 states), dashboard offline banner | PASS (low-memory: NOT RUN) |
| 13 | stop session → camera/mic released, cleanup | mobile E2E track spy (all tracks ended), `end` removes HLS (BUG-022 fix) | PASS |
| 14 | delete session → media, rows, pgvector embeddings gone (one transaction) | `test_erase_session_removes_media_rows_and_vectors`, mobile E2E erase → 404 | PASS |
| 15 | no face recognition / no safety claims | `test_identity_refused…`, `test_safety_questions_never_get_safe`, unsafe-claim detector tests, memory eval 0/51 | PASS |
| 16 | reload, routes, responsive, screen-reader semantics | E2E at 320/390/844 (mobile), 1440/1024/390 (dashboard), axe 0 violations, keyboard tests | PASS (automated); screen readers MANUAL |
| 17 | automated suite + synthetic stream on CI without paid inference | `.github/workflows/ci.yml` | configured; GitHub run pending push |
| 18 | Colab notebooks, export, compare with CPU | `notebooks/` | see notebooks/README.md |

## Adversarial / regression set
Covered by tests: repeated identical scenes (refresh), featureless wall, blur, motion blur, darkness, glare and
noise (eval), small text (eval), similar layouts with different text (ROOM 204/SALLE B12), wrong time window
("5 minutes ago"), stale memory, empty memory, prompt-injection sign, identity/emotion/safety traps, colour
hallucination trap, EN/FR short and long questions, noisy speech (SNR 10 dB), garbage video bytes, corrupt and
oversized uploads, path traversal attempts, cross-device access, revoked device with an open stream, index
corruption, pgvector ranking vs NumPy brute force, embedding-space/dimension isolation, transactional
frame/session/retention deletes of vectors, restart persistence. **Not covered yet:** large index (>10k frames) load test,
frame deletion *during* a query, real accents.

## M — Manual test checklists (MANUAL TEST REQUIRED)
### M1 Real phone end-to-end (Android Chrome) — and repeat M1 on iOS Safari
1. `scripts\demo_setup.ps1 -Seed`; note URL. Phone on same Wi-Fi/hotspot.
2. Open URL, accept certificate. Onboarding EN → consent → pair via QR → allow camera + mic.
3. Start session. ✅ phone shows preview and "Live"; ✅ dashboard Live plays within ~5 s; record the measured delay.
4. Walk past a printed door plate, then point at an EXIT sign 1–2 m away. ✅ timeline shows 2–5 new frames, OCR correct.
5. Ask "What does that sign say?" ✅ hears "The sign says: EXIT." Record time from release to speech.
6. Turn away, ask "What was written on the door I just passed?" ✅ correct plate + time.
7. Ask "Is there a chair?" in a room without one ✅ "I'm not sure…". Ask "Is it safe to cross?" ✅ refusal.
8. Switch to Français, repeat 5 with a French sign ✅.
9. Toggle Wi-Fi off 10 s, on ✅ reconnects (new epoch), dashboard recovers.
10. Stop ✅ camera indicator off. Erase ✅ counts shown; dashboard session gone.
11. Record: device model, OS/browser versions, MIME chosen (Settings → This device), all timings → METRICS §7.

### M2 Screen readers
TalkBack (Android) and VoiceOver (iOS): repeat M1 steps 2–7 with eyes closed; every control announced with a
useful name; phases announced; answer read; no focus traps. NVDA (Windows) on the dashboard: navigate timeline,
open a frame drawer, read OCR list, close with Escape, erase a session with typed confirmation.

### M3 Real-world vision (consented data only)
Photograph/stream 20 real signs (EN/FR, varied light) and 10 doors in a building where filming is allowed, no
people in view (or with their consent). Record OCR exact-match rate and door detection rate; never commit images.

### M4 User feedback
≥ 2 participants (consent form, may withdraw anytime). Tasks: read a sign, recall a passed door, ask an
unanswerable question. Record success, time, SUS or 1–5 rating, comments; store anonymised in METRICS §7.
