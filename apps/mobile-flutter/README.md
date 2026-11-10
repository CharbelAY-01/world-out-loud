# World Out Loud — native phone app (Flutter)

Accessible, voice-first phone app for blind and visually impaired users. Same laptop server and protocol as the
web app in `apps/mobile-pwa` (REST `/api/v1`, WebRTC signaling over WSS, phone offers, server answers).

* Build, install, test, iOS notes: [docs/setup/ANDROID_APP_SETUP.md](../../docs/setup/ANDROID_APP_SETUP.md)
* Build for this laptop: `powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1 [-Install]`

| file | role |
|---|---|
| `lib/main.dart` | wiring: secure storage, bundled CA, flutter_webrtc media, TTS, microphone stream, vibration (native channel), camera preview |
| `lib/src/app_state.dart` | onboarding (incl. obstacle opt-in), pairing, assistance, hands-free voice state machine (listen → think → speak), commands, calls + mic hand-over, obstacle warnings, announcements, erase/unpair |
| `lib/src/voice.dart` | voice-activity detector, WAV encoding, `RecordMicStream` (16 kHz PCM, echo cancel), EN/FR spoken commands, self-echo filter |
| `lib/src/rtc/rtc_controller.dart` | signaling + call/consent rules (port of `apps/mobile-pwa/src/lib/rtcClient.ts`), no plugin imports |
| `lib/src/rtc/webrtc_media.dart` | flutter_webrtc: back camera (no audio), track-less audio transceiver, call mic on consent, WSS channel |
| `lib/src/net/api.dart` | REST client; TLS = system roots + bundled laptop CA (checks never disabled) |
| `lib/src/speech.dart` | flutter_tts output (loudspeaker) |
| `lib/src/ui/` | screens: one giant context button (pause / listen again / stop talking / cancel), status banner, 64–76 dp targets, live announcements, focused incoming-call dialog, obstacle banner; theme tokens |
| `android/.../MainActivity.kt` | `org.worldoutloud/vibrate` channel: real vibration pattern for the obstacle cue |
| `lib/src/l10n.dart` | EN / FR strings (same wording as the PWA) |

Tests: `flutter analyze` · `flutter test` (81: VAD, commands, echo filter, controller rules, hands-free flows,
French, call hand-over, obstacle cue, layout 320/412 dp, tap targets, contrast) · `test/server_integration_test.dart`
against a live HTTPS backend (`WOL_IT_SERVER`).

Rules kept from the project: camera and microphone only after *Start assistance* (consent screen explains the
listening microphone); only short speech clips leave the phone, they are not stored; the call microphone only for a
call the user accepted/requested; helper audio muted outside calls; no recording of calls; obstacle cue opt-in and
worded "may be"; never says "safe"; no face recognition (server-side rules unchanged).
