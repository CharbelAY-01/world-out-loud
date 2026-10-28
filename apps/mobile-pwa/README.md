# World Out Loud — mobile PWA

Installable, accessibility-first **mobile web app** (a PWA, not a native Android/iOS binary). The phone sends its
back camera to the laptop server over **WebRTC**, the user asks the AI questions by voice or text, can **speak to a
person** (the helper at the laptop dashboard) over a two-way WebRTC audio call they request or accept, and hears
answers through the browser's speech synthesis. It is a helper, **not a mobility aid**: it never says that anything
is "safe".

Base path: `/m/`. Stack: Vite 5, React 18, TypeScript (strict), Tailwind 3 with the shared `@wol/ui` tokens,
TanStack Query, React Router, `vite-plugin-pwa` (service worker caches the app *shell* only; no offline AI).

## Run (Windows, from the repo root)

```powershell
# 1. backend (see backend/README); default port 8000
cd backend; .venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000

# 2. phone app dev server (proxies /api, /health and WebSockets to $env:WOL_BACKEND)
cd apps\mobile-pwa
$env:WOL_BACKEND = "http://127.0.0.1:8000"
npx vite                    # http://localhost:5173/m/  (desktop browser only: localhost counts as secure)
```

A real phone needs a **trusted HTTPS** origin: `http://<laptop-LAN-IP>` is not a secure context, so the browser
blocks camera, microphone and WebRTC. Use the mkcert + Caddy setup in `docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md`
(owned by the lead; one HTTPS origin for the app, the API and `wss://` signaling). If the page is opened insecurely
the app shows a dedicated **"Open the secure address"** screen instead of failing silently; it never suggests
bypassing certificate warnings. Behind a dev proxy that rewrites `Host` (Vite does), the page origin must be listed
in the backend's `WOL_CORS_ORIGINS`, or signaling is refused with close code 4403.

Pairing: on the dashboard create a pairing code (QR code pointing at `/m/?pair=123456`, an optional aid for a
sighted helper), or type the 6-digit code on **Pair this phone** (the non-QR path). The device token is kept in
`localStorage`.

## Flow and screens

Secure-context check → language (EN / FR, optional **Hear instructions**) → consent (helper-not-cane, exactly what
is shared — camera video to the laptop where a signed-in helper can watch it; microphone only for an AI question or
a call you accept; only selected frames kept per retention — and how to stop; optional **Hear instructions**; box
must be ticked) → pairing → permission check (nothing requested until a button is pressed) → **Home** (one huge
**Start assistance**) → **Assistance** (live screen, below) → **Session ended** (summary + erase). Also **History**,
**Settings** (theme, text size, rate, voice, speak answers aloud, *spoken status messages*, auto-submit, notices,
vibration, device capability report incl. WebRTC) and **Privacy** (retention, erase, unpair, terms). Offline /
server-unreachable banner with *Retry* is global.

### Assistance screen (reading / swipe order)

1. **Status** list (always visible, plain text): *Connection: Live / Connecting to the laptop / Reconnecting
   (attempt 2 of 8)*, *Camera: on/off*, *Microphone: off / on for call / muted (call) / on for AI question*, and
   during a call *Helper: <name>, on the call*.
2. Error + recovery (Retry, Check permissions, Go to home) — never an endless spinner.
3. **Ask AI** (≥ 104 px, `aria-pressed`, tap to start / tap to stop — never hold-to-talk), phase line
   (Listening → Transcribing → Finding evidence → Preparing → Speaking), transcript review, answer card.
4. **Speak to a person** / **Cancel call**, **Repeat last answer**, **Pause assistance** (camera off, session
   kept) and **Stop assistance** (confirmation, ends the session).
5. Disclosure **Type a question instead** (text fallback).
6. Disclosure **More options**: Repeat last announcement, camera preview on/off, spoken notices + mute, measured
   connection details (fps, bitrate, RTT, resolution, frames analysed by the server — "not available" when the
   browser does not report a value), links to Settings / History / Privacy.

Calls are global (any screen): the **incoming-call alertdialog** and the **call bar** in the header
(*Speaking with your helper 0:42* · **Mute my microphone** · **End call**, plus **Enable sound** if autoplay was
blocked).

## WebRTC on the phone side

```
getUserMedia({video:{facingMode:{ideal:"environment"},1280x720,15-24 fps}, audio:false})
        │ camera track (contentHint "detail")
        ▼
RTCPeerConnection ── addTrack(video) + addTransceiver("audio", sendrecv) WITHOUT a track
        │   offer ──► wss /api/v1/rtc/signal ──► aiortc server ──► answer
        │   trickle ICE: {type:"candidate", candidate: e.candidate.toJSON()}
        ▼
DTLS-SRTP media ⇄ server  (video → frame analysis + dashboard relay; helper voice ← server, only while a call is active)
```

| What | How (`src/lib/rtcClient.ts`, `src/state/LiveContext.tsx`) |
| --- | --- |
| Signaling | WebSocket `wsUrl('/api/v1/rtc/signal')` (wss on https pages). First message `{token, session_id}` (token never in a URL). `ready` gives `ice_servers` (empty on a LAN), `operator_name`, call state. The phone **always offers**; the server answers. Signaling carries SDP/ICE/call control only, never media. |
| Sender cap | after the answer: `RTCRtpSender.setParameters` → `maxBitrate 900 kbps`, `maxFramerate 15` (reported as applied / not supported). |
| Reconnect | WebSocket loss, ICE `failed`, `disconnected` > 4 s, no `connected` within 20 s, or a silent socket (no pong for 30 s) → exponential backoff 0.5 s → 15 s cap (±10 % jitter), **8 attempts**, a fresh RTCPeerConnection + new offer that re-uses the same camera track (camera is not re-opened). The attempt number is shown and announced; after the last attempt: "Could not connect to the laptop. Check both are on the same Wi-Fi." Fatal close codes 4401 / 4403 / 4404 / 4409 / 4429 and `closed` (session ended, replaced) stop retrying with a specific message. |
| Human call | `call_request` (Speak to a person), `call_accept` / `call_decline` (incoming dialog), `call_end`, `mute`. The call microphone `getUserMedia({audio:{echoCancellation, noiseSuppression, autoGainControl}})` (fallback `audio:true`) is opened only when the server says `active` **and** the phone user requested or accepted, then `audioTransceiver.sender.replaceTrack(mic)`. End / decline / disconnect → `replaceTrack(null)` + `track.stop()` immediately. The operator can never turn the phone camera or microphone on. Mute = `track.enabled=false` + `{type:"mute"}`. |
| Helper voice | remote audio track → a persistent `<audio>` element on `<body>` (survives route changes). `play()` is called inside the Accept / Speak-to-a-person tap; if it is still rejected an **Enable sound** button appears. |
| Audio arbitration | during a call proactive notices are suppressed; while the app speaks (answers / statuses) the helper's voice is ducked to 25 % (iOS ignores element volume); tapping **Ask AI** during a call disables the call mic and sends `mute:true`, restored afterwards (the user's own mute is preserved). ASR only ever gets the separate, intentional Ask-AI recording — never operator audio. |
| Announcements | polite / assertive live regions + optional short app speech ("Camera connected. You can ask a question or request a person.", "Your helper wants to talk. Accept or decline.", "You are now speaking to your helper.", "The call has ended.", "Connection lost. Reconnecting, attempt n of 8."). Critical ones interrupt app speech and are kept for **Repeat last announcement**. Long answers are never announced twice: the live region reads the answer only when the app does not speak it. |
| Stats | `getStats()` every 2 s: outbound video fps / bitrate / resolution, candidate-pair RTT; server-side counters from `GET /sessions/{id}/stream` (`transport:"webrtc"`, `rtc.frames_sampled`, `analysis.kept`). |
| Wake lock | Screen Wake Lock while assisting (where supported), re-acquired on visibility. **Streaming may stop if the screen locks or the app is backgrounded** — the app says so. |
| Fallback | only when `RTCPeerConnection` does not exist: the legacy `MediaRecorder` → `/api/v1/stream/ingest` streamer (`src/lib/streamer.ts`), labelled "fallback upload" in *More options*; calls are unavailable there. |
| Test hook | dev builds only: read-only `window.__wolRtc` (`state`, `call`, `callMic`, `stats()` → connectionState, framesEncoded, inbound audio packets/energy, audio sender track). The peer connection itself is not exposed. |

Questions (unchanged): tap-to-toggle recording with a separate `getUserMedia({audio})` released after each
question, auto-stop after 15 s → `POST /questions/transcribe` → `POST /questions`; typed questions use the same
endpoint. Speech: Web Speech `speechSynthesis` with a voice for `en`/`fr`; never a wrong-language voice.

## Accessibility

One `h1` per screen with focus moved to it on navigation (never stolen from a field being typed in), meaningful
`<title>`, skip link, landmarks, native buttons / labels / disclosures (`<details>`), `aria-pressed` toggles, real
radio groups, alertdialogs with focus trap (incoming call: focus moves to the dialog once, Escape declines, focus
returns), status never by colour alone, ≥ 48 px targets (primary ≥ 88 px), rem-based text scaling, `lang` on
`<html>` and on answers, `prefers-reduced-motion`, no horizontal scroll at 320 px, landscape two-column layout.
Haptics are optional extras only. Axe automation does **not** certify WCAG conformance; see the manual script.

## Tests

```powershell
cd apps\mobile-pwa
npx tsc -b --noEmit     # strict typecheck
npx eslint src          # incl. jsx-a11y
npx vitest run          # unit + component tests (jsdom; mocked RTCPeerConnection / WebSocket / getUserMedia)
npx vite build

# E2E against a REAL backend (real aiortc WebRTC). Start one first (bash syntax shown):
#   cd backend && WOL_DATA_DIR=../.dev-mobile2 WOL_ADMIN_PASSWORD=devpass WOL_OCR_BACKEND=none WOL_DETECTOR_BACKEND=none \
#     WOL_EMBEDDING_BACKEND=hashing WOL_ASR_BACKEND=none WOL_CORS_ORIGINS='["http://localhost:5196","https://localhost:5196"]' \
#     .venv/Scripts/python.exe -m uvicorn app.main:app --port 8032
$env:WOL_E2E_BACKEND = "http://127.0.0.1:8032"; $env:WOL_ADMIN_PASSWORD = "devpass"
npx playwright test     # Vite on :5196; viewports 320x640, 390x844, 844x390; axe on every screen/state
```

* `e2e/journey.spec.ts` — consent → pair → Start assistance → asserts `RTCPeerConnection.connectionState ===
  "connected"`, outbound `framesEncoded` increasing, no audio sender track, and the backend reporting
  `transport:"webrtc"` with `rtc.frames_sampled > 0`; typed + voice question; history; settings; stop (camera
  released); erase (server 404); French UI, themes, offline banner.
* `e2e/call.spec.ts` — an **operator** peer in a second browser context (own RTCPeerConnection, fake microphone,
  admin token) calls the phone: dialog is focused with name "Your helper wants to talk"; no mic while ringing;
  Accept → audio sender has a live track, inbound-rtp audio packets and energy on the phone, phone audio energy at
  the operator; mute disables the track; End call → sender track `null`; phone-initiated call with "No helper is
  online" first; plus the secure-context screen (simulated by overriding `isSecureContext`).

Chromium's `--use-fake-device-for-media-stream` provides a synthetic camera and a beeping microphone. This proves the
browser ↔ aiortc WebRTC path and the UI, **not** that a physical phone, TalkBack or VoiceOver works. Screenshots:
`e2e/screenshots/`, axe reports: `e2e/.results/axe/`.

## Manual real-device checklist (MANUAL TEST REQUIRED — not done by automation)

Prerequisites: laptop and phone on the same Wi-Fi; HTTPS setup from `docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md`
(local CA trusted on the phone); dashboard open and signed in; consenting participants only; headphones recommended.

| # | Android Chrome | iOS Safari | Check |
|---|---|---|---|
| 1 | ☐ | ☐ | `https://<laptop>/m/` opens without a certificate warning; opening `http://` shows *Open the secure address* |
| 2 | ☐ | ☐ | Language → consent → pair (typed code and `?pair=`) → permissions: browser prompts appear only after pressing a button |
| 3 | ☐ | ☐ | *Start assistance*: back camera, status *Connection: Live*, *Camera: on*, *Microphone: off*; dashboard shows the live WebRTC video; *More options* shows measured fps / bitrate / RTT |
| 4 | ☐ | ☐ | Frames-remembered counter increases while pointing at signs; Ask AI → "What does that sign say?" → spoken English answer |
| 5 | ☐ | ☐ | Français: French question, French answer and voice (or the honest "no French voice" notice) |
| 6 | ☐ | ☐ | Dashboard calls the phone: dialog appears and is read; Decline → no mic indicator; call again → Accept → OS mic indicator on, both sides hear each other, echo acceptable with headphones |
| 7 | ☐ | ☐ | Mute my microphone (dashboard hears nothing), Ask AI during a call (helper is told you are muted; answer is spoken with the helper ducked — iOS may not duck), End call → OS mic indicator off, "The call has ended" |
| 8 | ☐ | ☐ | *Speak to a person* with the dashboard closed → "No helper is online right now"; with it open → dashboard rings → accepted → talk |
| 9 | ☐ | ☐ | Wi-Fi off ~10 s → "Connection lost. Reconnecting, attempt 1 of 8" → recovers, dashboard video resumes; Wi-Fi off > 1 min → "Could not connect to the laptop…" with Retry |
| 10 | ☐ | ☐ | Lock the screen / switch apps: record what happens to video and calls (expected: may stop); Wake Lock keeps the screen on while assisting |
| 11 | ☐ | ☐ | If the helper's voice is silent after Accept, *Enable sound* appears and fixes it |
| 12 | ☐ | ☐ | Pause assistance → camera indicator off; Resume; Stop assistance → everything off; Privacy → Erase my session |
| 13 | ☐ | ☐ | Add to Home Screen: opens standalone at `/m/`; repeat 3 and 6 in the installed app |

### TalkBack / VoiceOver script (MANUAL TEST REQUIRED)

Turn on TalkBack (Android: Settings › Accessibility › TalkBack) or VoiceOver (iOS: Settings › Accessibility ›
VoiceOver). Use only swipe-right / swipe-left and double-tap. Record pass/fail and exact speech per step.

1. Open the app: the page title and heading "Choose your language" are read. Swipe to *Hear instructions*, *English*,
   *Français* (radio buttons, selected state read), *Continue*.
2. Consent: each section heading is reachable with the headings rotor / heading navigation; the checkbox reads its
   label and state; pressing *Accept and continue* unchecked announces "Please tick the box…".
3. Pairing: the code field reads "Pairing code, 6 digits"; an invalid code error is announced.
4. Home: *Start assistance* is the first control after the heading. Double-tap: the screen changes to
   "Assistance" (heading focused) and within a few seconds "Camera connected. You can ask a question or request a
   person." is announced (and spoken if *Spoken status messages* is on — turn it off in Settings and confirm the
   screen reader alone still announces it).
5. Swipe through the status list: "Connection: Live", "Camera: on", "Microphone: off".
6. *Ask AI*: reads as a toggle button, not pressed, with the hint. Double-tap, speak, double-tap again: "Listening",
   "Transcribing…", "Finding evidence…" are announced once each; the answer is spoken once (not also read by the
   live region while *Speak answers aloud* is on). Turn *Speak answers aloud* off: the screen reader reads the answer.
7. *Type a question instead*: expands (state read), the text field and *Send* work with the on-screen keyboard.
8. Incoming call from the dashboard: focus jumps to the dialog, "Your helper wants to talk. Accept or decline. Your
   microphone turns on only if you accept." is read; only *Accept* and *Decline* are reachable. Accept →
   "You are now speaking to your helper." The call bar (*Mute my microphone* toggle, *End call*) is reachable right
   after the app name on every screen (try History).
9. End call → "The call has ended." Focus is not moved unexpectedly afterwards.
10. Wi-Fi off → "Connection lost. Reconnecting, attempt 1 of 8." is announced once (not every second).
11. *More options* → *Repeat last announcement* repeats the last critical message.
12. *Stop assistance* → confirmation dialog, *Cancel* focused first; confirm → "Session ended".
13. 200 % system font size / zoom at 320 px width: no horizontal scrolling, nothing cut off.

Known platform caveats: iOS Safari may block speech synthesis or remote-audio playback not started from a user
gesture (the app primes both in the relevant taps; *Replay* and *Enable sound* remain as recovery). Browser voices
differ by device. Element volume (ducking) is ignored on iOS. Background / locked-screen streaming is not promised.
STUN/TURN are optional and off on a LAN; cross-network use is not guaranteed without reachable TURN.
