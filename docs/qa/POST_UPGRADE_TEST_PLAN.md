# Post-upgrade test plan — WebRTC, two-way audio, blind-first UX, trusted HTTPS

Scope: the upgrade brief the WebRTC/accessibility/HTTPS upgrade specification plus full regression
of the original professor scope ([TEST_PLAN.md](TEST_PLAN.md) stays valid for the original features).
Results: [POST_UPGRADE_ACCEPTANCE_REPORT.md](POST_UPGRADE_ACCEPTANCE_REPORT.md).

## Test levels and commands (Windows PowerShell, repo root)
| level | what it proves | command |
|---|---|---|
| Backend unit + integration (deterministic doubles) | API, PostgreSQL + pgvector (vector ranking, transactional deletes), frame selection, answers/safety, retention, **WebRTC signaling + real aiortc peers**, call gating, HTTPS CA | `cd backend; .venv\Scripts\python -m pytest -q` |
| Backend real models | EasyOCR, RT-DETR/OWL-ViT, embeddings, Whisper on CPU | `cd backend; $env:HF_HUB_OFFLINE=1; .venv\Scripts\python -m pytest -q -o addopts=""` |
| Static | lint, format, types (Windows + Linux targets) | `ruff check app tests ..\scripts; ruff format --check app tests; mypy app; mypy app --platform linux` |
| WebRTC only | `test_webrtc.py` (7 tests, ~18 s, real UDP between Python peers) | `.venv\Scripts\python -m pytest tests\test_webrtc.py -q` |
| HTTPS | CA/leaf structure, SAN, TLS handshake trusted only via local CA | `.venv\Scripts\python -m pytest tests\test_https_ca.py -q` |
| HTTPS live checks | 12 checks against the running TLS server (+ firewall rules) | `powershell -File scripts\windows\check-https.ps1` |
| Mobile unit | screens, call UI, rtcClient state machine, ask machine, speech arbitration | `cd apps\mobile-pwa; npm test` |
| Dashboard unit | OperatorRtc, call panel, badges, pages | `cd apps\dashboard; npm test` |
| Mobile E2E | onboarding → stream → ask → stop → erase; **WebRTC call** (fake cam/mic), secure-context gate; axe | `cd apps\mobile-pwa; npx playwright test` |
| Dashboard E2E | all pages, WebRTC live viewer, ringing/active/mic-denied, axe, screenshots | `cd apps\dashboard; npx playwright test` |
| Integrated real-model E2E (EN + FR voice) | fake camera of a sign + recorded question → real Whisper/EasyOCR → spoken answer | `npx playwright test -c playwright.integrated.config.ts` |
| **HTTPS academic demo E2E** | over TLS: phone WebRTC → dashboard video → two-way call → AI question during call → recall → delete | start `start-secure.ps1 -Port 8445`, then `npx playwright test -c playwright.demo.config.ts` |
| Synthetic phone | a Python WebRTC "phone" for manual dashboard testing without a phone | `.venv\Scripts\python scripts\rtc_phone_sim.py --help` |
| Manual real-device | everything that cannot be faked | [WEBRTC_MANUAL_DEVICE_MATRIX.md](WEBRTC_MANUAL_DEVICE_MATRIX.md), [ACCESSIBILITY_MANUAL_REPORT.md](ACCESSIBILITY_MANUAL_REPORT.md) |

## Brief §6 requirement → test mapping
| brief requirement | automated test | manual |
|---|---|---|
| Signaling auth/authorization, unauthenticated observers forbidden, wrong-room access, replay/expired tokens | `test_signaling_authorization_and_validation` (no token 4401, other session 4404/4403, phone ↔ foreign session, bad origin 4403, oversize 1009, > 300 messages / 10 s → `rate_limited`, bad SDP/candidate/JSON errors), `test_revoked_device_signaling_socket_is_closed`, `test_revoked_device_is_closed_even_while_it_keeps_sending`, `test_signaling_origin_policy` | — |
| ICE/SDP validation | same (malformed SDP, missing m=video, >64 KB, bad candidate) | — |
| Real negotiation with real tracks (Python peers + Chromium fake devices) | `test_webrtc_ingest_relay_and_consented_two_way_audio`; mobile `e2e/call.spec.ts`; dashboard `e2e/webrtc.spec.ts`; HTTPS `demo.spec.ts` | matrix #1 |
| Successive distinct frames sampled and stored with timestamps, while forwarded to dashboard | WebRTC ingest test (scene changes → stored frames), demo E2E (OCR text frame + dashboard decoding > 10 frames / 3 s) | matrix #1 |
| Audio both directions, consent, mute, hang-up, disconnect, no audio when not in a call, nothing persisted | ingest test (tone energy only while active, mute gating, hang-up, erase), dashboard `webrtc.spec.ts` (synthetic phone hears exact silence before the call and nothing later than 0.5 s after hang-up), `call.spec.ts`, phone mutes helper audio locally outside a call (`src/call.test.tsx`), demo E2E (`audioSender` null before/while ringing, energy both ways after Accept, null after End) | matrix #2–4 |
| UI semantics, focus, incoming call, repeat answer, push-to-talk without hold, decline, stop/delete/restart | `src/call.test.tsx`, `src/app.test.tsx`, journey/call E2E + axe | A1–A7 |
| HTTPS/WSS: SAN, chain, WSS upgrade, mixed content, origins | `test_https_ca.py`, `https_check.py` (12), `test_signaling_origin_policy` | matrix #8 |
| Reconnect cycles, queue bounds, cleanup | `test_reconnecting_phone_replaces_and_closes_old_socket`, `rtcClient.test.ts` (back-off, max attempts, ICE restart), drop-oldest queues in `tracks.py` | matrix #6 |
| Packet loss / throttling | **not automated** (no network emulator in CI); dashboard shows measured loss/jitter | matrix #6 + measurement row |
| AI inference while video/audio stays responsive | demo E2E asks AI (real Whisper) during an active call and then verifies call audio resumes; video FPS during inference not separately measured | matrix #10 |
| Regression of the original scope | full backend suite, integrated EN/FR, journey E2E, dashboard E2E | — |

## Entry / exit
Entry: branch builds; `.env` present; models downloaded for real-model levels.
Exit: all automated levels pass; no open High/Critical bug; manual items recorded honestly as
`MANUAL TEST REQUIRED` until run on a physical phone.
