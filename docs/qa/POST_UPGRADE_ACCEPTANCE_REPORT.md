# Post-upgrade acceptance report — WebRTC, two-way audio, blind-first UX, trusted HTTPS

Date: 2026-10-29 · Branch `feat/webrtc-bidirectional-audio-accessibility-https` · Hardware: Windows 11 Pro laptop,
CPU only (8 threads, 32 GB), no GPU · Browsers: Playwright Chromium + branded Chrome (dashboard E2E).

**Verdict: NOT fully QA-signed-off.** Every automated gate passes, but the brief's real-device matrix (physical
phone, call audio over Wi-Fi, CA trust on Android/iOS, TalkBack/VoiceOver) has **not** been executed:
`MANUAL TEST REQUIRED`. Earlier attempts to reach the laptop from the user's phone failed on all three networks
tried (see [UPGRADE_STATUS.md](../UPGRADE_STATUS.md)).

## 1. Automated results (executed in this environment)
| suite | command | result |
|---|---|---|
| Backend all tests incl. real models (EasyOCR, RT-DETR/OWL-ViT, embeddings, Whisper) and WebRTC/HTTPS | `pytest -q -o addopts=""` (HF offline) | 142 passed (0 failed, 0 skipped) |
| Backend static | `ruff check`, `ruff format --check`, `mypy app` (Windows + `--platform linux`) | pass, 0 issues |
| WebRTC (real aiortc peers over UDP) | `pytest tests/test_webrtc.py` | 7 passed |
| HTTPS CA | `pytest tests/test_https_ca.py` | 4 passed |
| HTTPS live checks (TLS server) | `scripts/https_check.py` | 12 / 12 PASS |
| Mobile unit | `npm test` (apps/mobile-pwa) | 103 passed |
| Dashboard unit | `npm test` (apps/dashboard) | 48 passed |
| Frontend typecheck / lint / build | `npm run typecheck && npm run lint && npm run build` (both apps) | pass |
| Mobile E2E (320 / 390 / landscape, axe) | `npx playwright test` | 10 passed, 2 skipped (by design) |
| Dashboard E2E (1440 / 1024, axe, WebRTC with synthetic aiortc phone) | `npx playwright test` | 11 passed, 1 skipped (by design); WebRTC spec additionally 3 consecutive clean runs |
| Integrated real-model EN + FR voice E2E | `playwright.integrated.config.ts` | passed (twice, after BUG-028) |
| HTTPS academic demo E2E (real models, TLS) | `playwright.demo.config.ts` | 1 / 1 passed |
| Dependency advisories | `pip-audit` | no known vulnerabilities |

Skipped tests are deliberate (one-viewport-only checks), not hidden failures.

## 2. Measured (Chromium fake devices, localhost — not a phone over Wi-Fi)
From `apps/mobile-pwa/e2e-integrated/results/demo.json` and the dashboard stats panel:

| metric | value |
|---|---|
| phone "Start assistance" → stream live | 909 ms |
| first stored frame containing OCR text ("exit") | 2.96 s after test start (incl. onboarding) |
| dashboard decoded video | 14 fps (cap 15); packet loss 0; RTT ≈ 1 ms |
| call audio | energy rises in both directions after Accept; no audio sender before Accept / while ringing / after End |
| post-hang-up audio at the (synthetic) phone | tail ≤ 68 / 32767 within 0.5 s (jitter buffer); 0 afterwards; real phone also mutes locally |
| voice question during call: Whisper base ASR | 1317 ms; answer "The sign says: “EXIT”." (transcript duplicated because the fake mic loops its file) |
| whole demo E2E | 12.8 s |

Not measured: real Wi-Fi latency, mouth-to-ear audio delay, echo, phone battery, iOS behaviour.

## 3. Security / privacy checks
See [HTTPS_SECURITY_CHECKLIST.md](HTTPS_SECURITY_CHECKLIST.md) (23 controls). Highlights verified by tests:
token required on signaling (4401), session ownership (4404), origin policy (4403; LAN same-origin allowed,
loopback dev origins only in dev/test), message size (1009) and rate (`rate_limited`), SDP/ICE validation,
**revocation closes open sockets on a fixed 10 s schedule even while the client keeps sending (BUG-038)**, phone
microphone only after consent, operator cannot start phone camera/mic, no call/session recording, erase closes
WebRTC and deletes media/rows/vectors, CA private key never exported, no mixed content.

## 4. Accessibility
Automated: axe 0 violations on all phone and dashboard states; focus/semantics unit tests. Manual screen-reader
testing: **not done** — [ACCESSIBILITY_MANUAL_REPORT.md](ACCESSIBILITY_MANUAL_REPORT.md).

## 5. Requirement status
[REQUIREMENTS_TRACEABILITY.md](../REQUIREMENTS_TRACEABILITY.md) REQ-041…REQ-060. Summary: VERIFIED (automated)
— call state machine, consent gating, signaling security, SDP/ICE validation, secure-context gate, CA key
handling, audio arbitration, regression of professor scope. PARTIALLY VERIFIED (fake devices only) — WebRTC
video/audio, dashboard viewer, reconnect, trusted HTTPS on phones, blind-first UX. MANUAL TEST REQUIRED —
everything in [WEBRTC_MANUAL_DEVICE_MATRIX.md](WEBRTC_MANUAL_DEVICE_MATRIX.md) and the A1–A10 accessibility tests.

## 6. Known limitations / open items
* Phone → laptop reachability on the user's networks never confirmed (client isolation / VPN / "secure Wi-Fi"
  features suspected). Next step for the user: follow `WINDOWS_HTTPS_PHONE_SETUP.md` → Troubleshooting, run
  `check-https.ps1`, try the laptop's own Mobile Hotspot.
* No STUN/TURN by default (LAN only). Streaming stops when the phone locks or backgrounds the browser.
* iOS: element volume ducking is ignored by Safari; audio may need an "Enable sound" tap. Untested on iPhone.
* Packet-loss / throttled-network behaviour is not automated (no network emulator).
* Video frame rate during simultaneous AI inference is not separately measured.
* Fallback HLS path is still present and tested by the older journey E2E.
* No open High/Critical bug known ([BUGS_FIXED.md](BUGS_FIXED.md)).
