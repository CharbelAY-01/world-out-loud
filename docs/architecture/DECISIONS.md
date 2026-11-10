# Upgrade decisions (WebRTC, TLS, blind UX, audio arbitration)

Earlier decisions remain in [../ADR.md](../ADR.md); where they conflict, these supersede them (notably ADR-002:
HLS is no longer the primary live transport).

## D-1 Streaming topology: the Python server is the WebRTC hub (phone ↔ server ↔ dashboard)
**Context.** The professor requires the *server* to receive the phone stream (to remember frames) and the
dashboard to show it live; the upgrade adds two-way human voice. **Options.** (A) server hub with aiortc for
video and audio; (B) server ingests video, phone↔dashboard audio peer-to-peer; (C) a separate SFU
(Janus/mediasoup/LiveKit) plus a server subscriber; (D) keep MediaRecorder→HLS (rejected: not WebRTC, seconds of
delay, no voice). **Decision: A.** One peer connection per participant, browsers always offer, server answers.
**Why.** Single place for authorization (the server forwards audio only in an accepted call — a P2P call would
bypass it), no glare (only browsers offer), no extra service to install on Windows, one transport to debug.
**Costs.** The server decodes the phone video once and re-encodes it per viewer (VP8, capped at 15 fps) and
relays Opus audio (decode/encode adds ~20–60 ms); fine for one phone and ≤3 viewers (`WOL_RTC_MAX_VIEWERS`),
not for many. **Evidence.** `tests/test_webrtc.py` (real UDP peers).

## D-2 Media relay method: decoded frames + small drop-oldest queues (no MediaRelay)
The phone video track is read by one pump task: each frame is pushed to every viewer's `ForwardedVideoTrack`
(queue of 2, drop oldest) and every 1/`analysis_fps` s converted to BGR for the existing frame pipeline (drop-oldest
queue of 6). Viewers get a dark placeholder while the phone is offline, so the dashboard connection survives phone
reconnects without renegotiation. Audio uses `ForwardedAudioTrack`: paced 20 ms frames of silence unless frames
from the other party are queued (≤200 ms). **Why not aiortc `MediaRelay`:** we need per-viewer rate limiting,
placeholders and call gating anyway; one consumer per source keeps decode cost at one. **Never stored:** media
frames live only in these queues; only *selected still frames* enter the database, as before.

## D-3 TLS: our own mkcert-style local CA + uvicorn TLS on one origin (no Caddy)
**Options.** mkcert + Caddy (suggested by the brief); Caddy's internal CA; a self-signed leaf (rejected: browser
warnings, phones may refuse); a public ACME certificate (needs a domain and public exposure — out of scope).
**Decision.** `scripts/https_local_ca.py` implements the mkcert model with Python `cryptography` (already a
dependency): private root CA (3072-bit RSA, `CA:TRUE pathlen:0`, keyCertSign) that never leaves the laptop, and a
397-day server certificate (`serverAuth`, SAN = localhost, 127.0.0.1, chosen LAN IP(s), hostname). uvicorn serves
the built apps, REST API and WSS signaling on one HTTPS origin, so a reverse proxy adds nothing for one laptop.
**Why not mkcert/Caddy binaries:** downloading and running external executables was not permitted in our build
environment, and avoiding them keeps setup to "Python + Node" for every student. The trust model is identical;
if a team prefers mkcert, `mkcert -install` + `mkcert <ip> localhost` produces equivalent files for
`start-secure.ps1`. **Evidence.** `tests/test_https_ca.py`, `scripts/https_check.py` 12/12.

## D-4 Signaling: authenticated WSS, token in the first message, origin check
Tokens are never put in URLs (they end up in logs). Role comes from the token (device → `phone` of its own session
only; admin → `operator`). Origin must equal the serving host or a configured dev origin (cross-site WebSocket
hijacking). Messages ≤70 kB, ≤300 per 10 s per connection; invalid SDP/candidates get structured errors.
Trickle ICE client→server; the server's candidates are inside its answer (aiortc gathers before answering).
**Evidence.** `test_signaling_authorization_and_validation`.

## D-5 Human call consent and gating
States `idle → ringing → active → idle`; either side may request, only the other side accepts/declines, either may
end; ring timeout 30 s; operator disconnect or phone disconnect ends the call. The server forwards operator audio
to the phone and phone audio to the operator **only while active**, and phone audio only if the phone has not muted.
The phone microphone is captured by the phone app only after the user taps Accept or "Speak to a person"; the
operator has no message that can start it. No call audio is recorded. **Evidence.** call-state unit test; the
WebRTC test proves silence before acceptance even when both peers transmit tones.

## D-6 Blind-first UX and audio arbitration
One primary action per state (Start assistance → Ask AI / Speak to a person / Repeat last answer / Stop), native
buttons, focus moved only for dialogs (incoming call) and screen changes, `role=status` for phases, assertive only
for incoming call / call ended / connection lost. Arbitration: during an active call proactive notices are
suppressed, AI speech ducks the operator audio, and recording an AI question mutes the call microphone so the
helper's voice is never transcribed as a question. The OS screen reader is the primary interface; app speech is
optional and can be turned off. (Implementation: `apps/mobile-pwa`; see `docs/ux/BLIND_USER_JOURNEY.md`.)

## D-7 ICE servers: none by default
LAN host candidates are enough when phone and laptop share a network. STUN can be added via
`WOL_RTC_ICE_SERVERS`; STUN discovers addresses but does not relay. Cross-network use needs a TURN relay we would
have to run ourselves (e.g. coturn on a reachable host) — not provided, not claimed.

## D-8 Legacy MediaRecorder→HLS path kept as a fallback only
Kept (with its tests) for browsers without `RTCPeerConnection`; the dashboard shows "fallback" when used. It is no
longer the primary transport.

## D-9 Native phone app: Flutter (Android first), PWA kept as fallback
**Context.** The user asked (2026-11-10) for a downloadable Android/iOS app instead of a browser PWA.
**Options.** React Native + Expo (reuses TypeScript), Flutter (user's choice), Capacitor wrapper of the PWA.
**Decision.** Flutter 3.47 + `flutter_webrtc`, built locally (JDK 21 + Android SDK), Android APK sideloaded; iOS
project kept ready but not built (no Mac / no paid Apple account; $99/year would break the zero-cost rule).
**Consequences.** Same server protocol (no backend change). TLS trust via the bundled public CA instead of a
CA installed in phone settings. Native Android cannot share the microphone between the call and the AI recorder,
so the app releases the call mic while recording a question (browser version only disabled the track).
Business logic is plain Dart behind interfaces (`RtcController`, `AppState`) and unit/widget tested; media
behaviour needs the physical phone.

