# World Out Loud — mobile PWA

Installable, accessibility-first **mobile web app** (a PWA, not a native Android/iOS binary). The phone streams
its back camera to the laptop server, the user asks questions by voice or text, and the answer is shown large and
spoken with the browser's speech synthesis. It is a helper, **not a mobility aid**: it never says that anything is
"safe".

Base path: `/m/`. Stack: Vite 5, React 18, TypeScript (strict), Tailwind 3 with the shared `@wol/ui` tokens,
TanStack Query, React Router, `vite-plugin-pwa` (service worker caches the app *shell* only; no offline AI).

## Run (Windows, from the repo root)

```powershell
# 1. backend (see backend/README); default port 8000
cd backend; .venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000

# 2. phone app dev server (proxies /api, /health and WebSockets to $env:WOL_BACKEND)
cd apps\mobile-pwa
$env:WOL_BACKEND = "http://127.0.0.1:8000"
npx vite                    # http://localhost:5173/m/  (desktop browser only: camera needs HTTPS elsewhere)

# on a real phone over the LAN, HTTPS is required for getUserMedia:
$env:WOL_HTTPS = "1"; npx vite --host
# open https://<laptop-LAN-IP>:5173/m/ on the phone and accept the self-signed certificate warning
```

Pairing: on the dashboard create a pairing code (it shows a QR code pointing at `/m/?pair=123456`), or type the
6-digit code on the phone's **Pair this phone** screen. The device token is kept in `localStorage`.

Production build: `npm run build -w @wol/mobile-pwa` → `apps/mobile-pwa/dist` (serve under `/m/` behind HTTPS).

## Flow and screens

Language (EN / FR) → consent & privacy explainer (must tick a box) → pairing → camera/microphone permission check
(nothing is requested until a button is pressed) → **Home** (huge *Start session*) → **Live** (camera preview,
stream state, frames remembered, very large push-to-talk **Ask** toggle, text question box, answer card with
replay / pause / stop / feedback, opt-in spoken notices + mute, *Stop session*) → **Session ended** (summary +
erase). Also **History**, **Settings** (theme system/light/dark/high-contrast, text size 100–150 %, speech rate,
voice, auto-submit transcript, notices, vibration, device capability report) and **Privacy** (retention period
from the server, *Erase my session* with confirmation and deletion counts, per-session erase, unpair, review terms).
An offline / server-unreachable banner (navigator.onLine + `/health` polling every 10 s) with *Retry* is global.

## How it talks to the server

| What | How |
| --- | --- |
| Live video | `getUserMedia({video, audio:false})` (ambient sound is never streamed) → `MediaRecorder` (first supported of `video/webm;codecs=vp8`, `…vp9`, `video/webm`, `video/mp4;codecs=avc1`, `video/mp4`), 500 ms chunks → WebSocket `/api/v1/stream/ingest`. Token sent as the first message (never in the URL). |
| Reconnect | exponential backoff 0.5 s → 15 s cap (±10 % jitter); a **new MediaRecorder** per connection so every connection starts with a fresh container header. Fatal close codes (4401/4404/4409/4415) stop retrying and explain why; 4422/1013/network errors retry. If the socket send buffer exceeds 4 MB the connection is recycled instead of growing latency. |
| Clock / lag | heartbeat every 2 s `{type:"ping", t, capture_ms, offset_ms}`; offset = `server_ms − (t + rtt/2)` using the lowest-RTT samples. |
| Feedback | `ack` messages → "N frames remembered · M skipped". |
| Wake lock | Screen Wake Lock while streaming when supported; re-acquired when the page becomes visible. |
| Release | camera tracks are stopped on *Stop session*, unmount, `pagehide`, unpair and erase. |
| Questions | push-to-talk **toggle** (tap to start, tap to stop; never hold-only), separate `getUserMedia({audio:true})` released after each question, auto-stop after 15 s → `POST /questions/transcribe` → `POST /questions`. Auto-submit is on by default; when off the transcript is editable before sending. Typed questions use the same endpoint. |
| Speech | Web Speech `speechSynthesis` with a voice whose `lang` starts with `en`/`fr`. If the browser lists voices but none for the language, the answer is **not** spoken with a wrong-language voice; the text is shown and announced instead. |
| Live events | `/api/v1/events` (`watch` the session): `answer_stage` updates the phase, `proactive_notice` is spoken only if the user opted in (OFF by default). Notices never interrupt an answer or the user speaking: they are queued (newest only, 10 s expiry) or dropped; duplicates within 30 s are dropped; mute is one tap. |

## Accessibility

One `h1` per screen, focus moves to it on navigation (without stealing focus from a field being typed in), skip
link, landmarks (`header`, `main`, `nav`), every async phase announced through `aria-live` (listening →
transcribing → finding evidence → answering → speaking; stream connecting / live / reconnecting / error),
`aria-pressed` on every toggle, real radio groups for segmented choices, an `alertdialog` with focus trap / Escape
for destructive confirmations, ≥ 48 px targets (Ask / Start ≥ 96 px), status never by colour alone, rem-based text
scaling, `lang` on `<html>` follows the selected language, `prefers-reduced-motion` honoured, no horizontal scroll at
320 px, landscape two-column layout with compact chrome. Haptics are an optional extra, never the only feedback.

## Tests

```powershell
cd apps\mobile-pwa
npx vitest run          # unit + component tests (jsdom, deterministic test doubles)
npx tsc -b --noEmit     # strict typecheck
npx eslint src          # incl. jsx-a11y
npx vite build

# E2E against a REAL backend (start one first; tests create a pairing code with the admin password)
#   cd backend; $env:WOL_DATA_DIR="../.dev-mobile"; $env:WOL_ADMIN_PASSWORD="devpass"; .venv\Scripts\python.exe -m uvicorn app.main:app --port 8012
$env:WOL_E2E_BACKEND = "http://127.0.0.1:8012"; $env:WOL_ADMIN_PASSWORD = "devpass"
npx playwright test                       # 320x640, 390x844, 844x390 landscape; axe on every screen
$env:WOL_E2E_HTTPS = "1"; npx playwright test --project=phone-390   # same journey over https + wss
```

The E2E journey uses Chromium's `--use-fake-device-for-media-stream` synthetic camera/microphone. It proves the
browser → WebSocket → ffmpeg path and the UI, **not** that a physical phone works. Screenshots are written to
`e2e/screenshots/`, axe reports to `e2e/.results/axe/`.

## Manual real-device checklist (MANUAL TEST REQUIRED — not done by automation)

Prerequisites: laptop and phone on the same Wi-Fi; backend on `0.0.0.0`; `WOL_HTTPS=1 npx vite --host`; Windows
firewall allows the Vite port; consenting participants only.

| # | Android Chrome | iOS Safari (≥ 14.5) | Check |
|---|---|---|---|
| 1 | ☐ | ☐ | `https://<LAN-IP>:5173/m/?pair=<code>` opens after accepting the certificate warning; code is prefilled |
| 2 | ☐ | ☐ | Language → consent → pair → permissions: the browser prompt appears only after pressing *Allow camera* / *Allow microphone*; *Blocked* state shows recovery text |
| 3 | ☐ | ☐ | *Start session*: back camera preview moves; status becomes *Live*; dashboard shows the HLS stream; Settings shows the negotiated MIME (expect `video/webm;codecs=vp8` on Android, `video/mp4` on iOS) |
| 4 | ☐ | ☐ | Frames-remembered counter increases while pointing at new scenes / signs |
| 5 | ☐ | ☐ | *Ask* → speak "What does that sign say?" → tap again → transcript → answer is shown and spoken in English |
| 6 | ☐ | ☐ | Switch to Français, ask "Qu'est-ce qui est écrit sur le panneau ?" → French answer with a French voice (or the honest "no French voice installed" notice) |
| 7 | ☐ | ☐ | Toggle airplane mode for ~10 s: *Reconnecting* with countdown, banner shows offline, stream resumes and the dashboard player recovers |
| 8 | ☐ | ☐ | Lock / background the app: camera stops or resumes cleanly; screen stays awake while live (Wake Lock, Android Chrome ≥ 84, iOS ≥ 16.4) |
| 9 | ☐ | ☐ | Opt in to spoken notices: notices never cut an answer; *Mute notices* silences them; opting out → silence |
| 10 | ☐ | ☐ | *Stop session*: the OS camera indicator turns off; microphone indicator is off between questions |
| 11 | ☐ | ☐ | Privacy → *Erase my session* → confirmation → deletion counts; the session disappears from the dashboard |
| 12 | ☐ | ☐ | TalkBack / VoiceOver: every control is reachable and labelled, phases are announced, Ask works by double-tap |
| 13 | ☐ | ☐ | Add to Home Screen installs the app; it opens standalone at `/m/` |

Known platform caveats: iOS Safari records `video/mp4` fragments and may block speech synthesis that is not started
from a user gesture. The app speaks a silent utterance inside the *Ask* / *Send* tap to unlock it; whether that is
sufficient on a given iOS version is **not verified** — if the first answer is silent, press *Replay*. Browser voices
differ by device and are not guaranteed; a self-signed certificate must be accepted on every new device.
