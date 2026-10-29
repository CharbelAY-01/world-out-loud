# Accessibility report — phone app and dashboard (post-upgrade)

**Bottom line:** automated and keyboard/semantic checks pass in Chromium. **No screen-reader session (TalkBack,
VoiceOver, NVDA) has been run by a person yet**, so WCAG 2.2 AA conformance is *not claimed*. The manual
sections below are a ready-to-run script with empty result columns.

## 1. Automated checks executed (2026-10-28, Windows 11, Chromium from Playwright)
| check | where | result |
|---|---|---|
| axe-core (WCAG 2.0/2.1/2.2 A+AA rules) on every phone screen and state: language, consent, pairing, home, assistance (idle/listening/answer/uncertain), incoming-call dialog, active call, secure-context gate, settings, privacy, offline | `apps/mobile-pwa/e2e/journey.spec.ts` (13 scans), `e2e/call.spec.ts` (3 scans) on 320×640, 390×844 and 844×390 landscape | **0 violations** (10 passed, 2 skipped by design: theme/language checks run on one viewport only) |
| axe on every dashboard page incl. WebRTC live, ringing, active call, mic denied, dark theme | `apps/dashboard/e2e/dashboard.spec.ts` (13), `webrtc.spec.ts` (4), `live.spec.ts` (1), 1440 and 1024 widths | **0 violations** (11 passed, 1 skipped by design), two consecutive clean runs after BUG-033 |
| Incoming call: `role="alertdialog"` named "… wants to talk", described "Accept or decline…", the dialog itself receives focus; microphone only after Accept; Decline announced; unanswered ring → missed call | `src/call.test.tsx` ("dialog takes focus with its name…", "Decline…", "an unanswered ring times out…"), `e2e/call.spec.ts`, `e2e-integrated/demo.spec.ts` | pass |
| Assistance screen is simple and labelled (status list, Ask AI toggle, person / repeat / pause / stop); Ask AI is tap-to-start / tap-to-finish, renamed "Stop and send" while listening (no hold gesture) | `src/call.test.tsx` "is simple and labelled…", `askMachine.test.ts`, journey + demo E2E | pass |
| Spoken status can be turned off for screen-reader users while the text is still announced; last critical announcement repeatable | `src/call.test.tsx` "spoken status can be turned off…", "the last critical announcement can be repeated" | pass |
| During a call: proactive notices suppressed, Ask AI pauses the call mic, app speech ducks the helper | `src/call.test.tsx` "during a call: …" | pass |
| No camera/mic request before the user acts; denial recovery explained; mic denial suggests typing | `src/app.test.tsx` "never requests devices on its own…", "microphone denial suggests typing instead" | pass |
| No-voice fallback: visible + announced text when `speechSynthesis` is missing | `src/app.test.tsx` "falls back to visible + announced text…" | pass |
| Destructive confirmation (erase) focuses "Cancel"; Escape closes without deleting | `src/app.test.tsx` "requires confirmation…", "Escape closes the dialog without deleting" | pass |
| Secure-context gate never suggests bypassing warnings; Hear instructions only after a tap | `src/call.test.tsx` "http on a phone: …", "Hear instructions speaks only after a tap…" | pass |
| Keyboard (dashboard): skip link, dialog focus/return, call controls reachable by Tab | `dashboard.spec.ts` "keyboard: skip link and dialog focus", `src/test/rtc.test.tsx` | pass |
| Themes and toggles expose state to assistive tech; French switches `<html lang>` | `src/app.test.tsx` "theme and toggles expose their state…", journey "French UI, themes and offline banner" | pass |
| Touch-target size, reduced motion, 200 % text | design tokens / CSS only (`packages/ui`, `docs/ux/DESIGN_SYSTEM.md`) — **no automated assertion** | not verified |

Automated tests cannot check: how TalkBack/VoiceOver actually phrase and order announcements, whether TTS and
the screen reader talk over each other on a real device, Safari autoplay behaviour, real microphone/echo,
200 % OS text size on a phone.

## 2. Manual tests — MANUAL TEST REQUIRED
Script: [docs/ux/BLIND_USER_JOURNEY.md → Manual screen-reader test script](../ux/BLIND_USER_JOURNEY.md).

| # | test | device / OS / browser / SR | result | notes |
|---|---|---|---|---|
| A1 | Complete onboarding (language, consent, pairing by typed code) eyes-closed | Android + Chrome + TalkBack | ⏳ not run | |
| A2 | Start assistance, camera permission prompt, "Camera connected…" spoken once | Android + TalkBack | ⏳ | |
| A3 | Ask AI, answer spoken once, Repeat last answer, Pause/Resume | Android + TalkBack | ⏳ | |
| A4 | Incoming call: focus on dialog, text read, Accept / Decline, Mute, End call | Android + TalkBack | ⏳ | |
| A5 | Wi-Fi off/on: reconnect announcements not repeated excessively | Android + TalkBack | ⏳ | |
| A6 | Stop assistance → camera indicator off; Erase my session announced | Android + TalkBack | ⏳ | |
| A7 | A1–A6 with VoiceOver | iPhone + Safari + VoiceOver | ⏳ (no iPhone available to the team so far) | |
| A8 | 200 % font size / display zoom, landscape | Android and iOS | ⏳ | |
| A9 | Dashboard with NVDA + Firefox/Chrome: live page, Call user, call panel, timeline drawer | Windows + NVDA | ⏳ | |
| A10 | Switch access / external keyboard on phone | Android | ⏳ | |

## 3. Known accessibility limitations
* Web Speech voices differ per device; if no voice exists for the language the answer is shown as text (and
  read by the screen reader) — tested by unit test, not on devices.
* iOS Safari requires a tap before audio plays; the app shows "Enable sound" for the call audio when playback
  is blocked. Not verified on an iPhone.
* Camera streaming stops when the screen locks or the app is backgrounded on most phones; this is announced,
  not worked around.
