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

## D-10 Hands-free voice mode in the native app (no Ask button)
**Context.** On the first real-phone install the user asked (2026-11-10) for no "Ask" button and no typed
question: "it will be always on the mic and he answers", like a voice assistant, while telling noise apart.
**Options.** (a) wake word ("Hey …") — needs an on-device keyword model per language; (b) push-to-talk (the old
design); (c) always-listening with on-device voice-activity detection and server-side noise rejection.
**Decision.** (c). An energy VAD on the phone (minimum-statistics noise floor, 300 ms calibration, onset 120 ms,
hang-over 750 ms, ≥ 350 ms of voiced audio, 12 s cap) sends only utterances, as in-memory WAV clips, to the
laptop's faster-whisper; the server marks clips without speech or with known Whisper hallucinations as
`noise_only`; the phone drops transcripts that repeat what the app or the screen reader just said; the
microphone input is discarded while the app speaks (+ 600 ms tail). Short spoken commands are handled on the phone.
During a helper call the listener releases the microphone before the call microphone opens.
**Consequences.** Consent text changed (asked again via a new store key). Other people's speech near the user
cannot be told apart from the user's (no speaker identification by design — it would be biometric) — documented,
with *pause* as the remedy. More transcription requests (rate limit raised to 60/min per device). Real-room
behaviour depends on the phone's echo canceller and AGC — MANUAL TEST REQUIRED.

## D-11 Obstacle cue from optical-flow looming (not a depth model, not object detection)
**Context.** Same request: "signal if I am moving toward an obstacle without asking".
**Options.** (a) object detection boxes growing (misses walls, doors without a class, slow: detector runs on
selected frames only); (b) monocular depth model (Depth-Anything-class) — too slow on the CPU-only laptop at
several fps, and absolute scale is unreliable; (c) time-to-contact from optical-flow divergence (looming) on
160×120 grey frames at 5 fps.
**Decision.** (c), opt-in and off by default, with "may be" wording, two agreeing samples, 4 s cooldown, texture
and shake gating, upper/middle rows only. Details and limits: [OBSTACLE_CUE.md](OBSTACLE_CUE.md).
**Consequences.** Cheap (~2–4 ms/sample) and class-agnostic, but misses textureless surfaces and low obstacles and
can fire falsely; it is presented as an extra attention signal, never as collision avoidance (the project specification:
no safety claims). Accuracy while walking is unmeasured until the phone test.

## D-12 Walking questions get careful guidance, not a refusal (policy change requested by the user)
**Context.** 2026-11-10, first hands-free use: the user asked to be told whether they can pass what is in front
of them and to stop getting "I'm not sure" / "I can't make that judgement" to "can I pass?" or "what can I do?".
**Options.** (a) keep the refusal (useless to the user); (b) answer yes/no (violates the project specification: never claim a path
is safe, no guaranteed navigation guidance); (c) describe the live view in walking terms and end with a careful,
non-guaranteed suggestion.
**Decision.** (c). Intent `navigate` replaces `safety`. The answer uses the live frame (≤ 3 s old): detections
with a side and a rough distance (typical object height + phone field of view), the opt-in looming state, and the
VLM asked for *facts only* in five fixed lines (Ahead / Left / Right / Way / Door). The app composes the sentence
itself: "Careful: a chair straight ahead, about 1 meter away… The left side looks more open. Move slowly and check
with your cane." Words such as safe / clear / "you can walk" are never produced (exhaustive test) and any VLM text
containing them is dropped; "is it safe…?" starts with "I can only tell you what the camera shows"; street
crossings add "I can't judge traffic or crossing lights".
**Consequences.** Much more useful answers; residual risk that the VLM misses or invents an object — the
answer always keeps the cane/guide dog primary and the wording at "looks". VLM enabled on the laptop CPU
(Qwen3-VL-2B, bf16): 6.4–7.9 s per walking answer with background frame analysis paused during the question.
A faster runtime on the Intel Arc iGPU (llama.cpp Vulkan / OpenVINO, larger Qwen3-VL 4B/8B) was prepared but
needs the user's permission to download and run that external program.

## D-13 VLM on the integrated Intel Arc GPU via llama.cpp (Vulkan), Qwen3-VL-8B by default
**Context.** the project specification assumed a CPU-only laptop; this laptop (Core Ultra 7 258V) has an Intel Arc 140V iGPU.
The user asked for "the max model" and approved (2026-11-10) downloading and running llama.cpp.
**Options.** PyTorch XPU (heavy reinstall), OpenVINO GenAI (Python packages + model conversion), llama.cpp Vulkan
(one 36 MB official binary + official Qwen GGUF files).
**Decision.** llama.cpp b12244 Vulkan build (checksum = GitHub digest) serving `Qwen/Qwen3-VL-8B-Instruct-GGUF`
Q4_K_M on 127.0.0.1:8090; `WOL_VLM_BACKEND=llamacpp`. 4B kept as the faster option. French facts are asked in
English and translated by a short second text-only call (French prompting was unreliable: English answers, "rien"
everywhere or template echoes). Colours and quoted sign text from the VLM are not spoken in walking answers.
**Consequences.** Walking answers 2.6–3.0 s (EN) instead of 6.4–9.6 s on the CPU, with a 4× larger model. One more
process to start (`start-vlm-gpu.ps1`); if it is down the backend retries every 15 s and answers from detections
meanwhile. Accuracy on real scenes still has to be measured on the phone.

## D-14 Short, factual speech: answer only what is asked, only when asked
**Context.** Live test 2026-11-16: in about 10 minutes the assistant answered 25 sentences that were not meant
for it (a conversation in the room: "I'm a DJ", "Give me your hand"), and answers carried filler ("I'm here if
you need anything", "The image is completely black. There is nothing visible to describe."). The user: "it talks
too much ... reply in a very straightforward, very informative way ... don't miss information."
**Decision.**
- Phone: a sentence is answered only if it is a question or a request (`isForAssistant`: ends with "?", starts
  with a question word / request verb in EN or FR, mentions "in front of me" etc., or starts with "Assistant");
  commands and call answers are checked first and always work. Everything else is ignored silently (counted).
- Navigation answers: ahead (+ distance, + door width when measurable) -> advice; sides only when something is
  near there or the way is not open; framing hints only when the state is unclear; no per-answer cane reminder
  (said when obstacle warnings are turned on); "camera view only" only when safety is asked.
- Model answers: one sentence for chat, at most two (~25 words) otherwise, answer first; `concise()` removes
  politeness sentences and "the image shows"; a black/covered camera is answered "Camera covered or too dark."
  without a model call.
- Automatic messages shortened (welcome, call connected, keep-checking, location, tilt); "still looking" is a
  vibration; tilt hints at most once a minute.
**Consequences.** Much less speech. Risk: a real request phrased as a statement ("I wonder what this is") is
ignored; the user can say "Assistant, ..." or ask as a question. Safety wording is unchanged in substance (never
"safe"/"clear"; the safety filter caught two shortened phrases containing "the way is open" / "nothing ...
ahead", which were reworded).

## D-15 Distances from a metric depth model calibrated by known-size objects (no LiDAR on this phone)
**Context.** The user asked to "always rely on the LiDAR / laser" for accurate 3D dimensions. The phone's camera
probe reports no depth (ToF/LiDAR) camera to apps (`capabilities.tof = false`), so a laser cannot be relied on.
**Options.** (a) Typical-height guesses only (previous; e.g. a seated person was put at 10 m); (b) ARCore Depth
(needs exclusive camera access, conflicts with the WebRTC stream); (c) a monocular metric depth model on the
laptop.
**Decision.** (c) Depth Anything V2 Metric Indoor **Small** (`depth-anything/Depth-Anything-V2-Metric-Indoor-
Small-hf`, revision 8078d68a, Apache-2.0 per the upstream README for the Small model; Base/Large are CC-BY-NC and
not used), 252-px input, ~130-165 ms per frame on this CPU. Used for: each detected object's distance, a door's
width (only seen face-on and 0.6-1.5 m, else not said), close surfaces with no detected object (walls, poles) in
the obstacle warning, and which side is more open.
**Calibration.** On 44 whole known-size objects in real phone frames (2026-11-16) the model's metres were ~1.8x
too large (median ratio 0.56, IQR 0.46-0.62). Each picture is rescaled from the whole known-size objects in view
(chair, door, backpack, ...; people, beds and windows are excluded because their height varies); a running scale
(prior 0.6) is used when none is visible.
**Consequences.** Seated person: 3.4-3.7 m instead of 10 m; chairs ~3.3-3.6 m, consistent with the floor tiles.
Still an estimate (always "about"); glass, mirrors and darkness are weak spots; door width from an edge-on door
leaf is never spoken (measured 29-47 cm on real frames). Accuracy against a tape measure: MANUAL TEST REQUIRED.
If a phone exposes a real depth camera in future, it should replace the model as the source of metres.
