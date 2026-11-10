# World Out Loud — native phone app (Flutter)

Accessible, voice-first phone app for blind and visually impaired users. Same laptop server and protocol as the
web app in `apps/mobile-pwa` (REST `/api/v1`, WebRTC signaling over WSS, phone offers, server answers).

* Build, install, test, iOS notes: [docs/setup/ANDROID_APP_SETUP.md](../../docs/setup/ANDROID_APP_SETUP.md)
* Build for this laptop: `powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1 [-Install]`

| file | role |
|---|---|
| `lib/main.dart` | wiring: secure storage, bundled CA, flutter_webrtc media, TTS, recorder, camera preview |
| `lib/src/app_state.dart` | onboarding, pairing, assistance, Ask AI (tap/tap), calls, announcements, erase/unpair |
| `lib/src/rtc/rtc_controller.dart` | signaling + call/consent rules (port of `apps/mobile-pwa/src/lib/rtcClient.ts`), no plugin imports |
| `lib/src/rtc/webrtc_media.dart` | flutter_webrtc: back camera (no audio), track-less audio transceiver, call mic on consent, WSS channel |
| `lib/src/net/api.dart` | REST client; TLS = system roots + bundled laptop CA (checks never disabled) |
| `lib/src/speech.dart` | flutter_tts output; AAC question recorder (deleted after upload) |
| `lib/src/ui/` | screens (Semantics, 64 dp targets, live announcements, focused incoming-call dialog), theme tokens |
| `lib/src/l10n.dart` | EN / FR strings (same wording as the PWA) |

Tests: `flutter analyze` · `flutter test` (controller rules, screens, French, call dialog, erase, tap targets,
contrast) · `test/server_integration_test.dart` against a live HTTPS backend (`WOL_IT_SERVER`).

Rules kept from the project: camera only after *Start assistance*; microphone only for an AI question or a call
the user accepted/requested; helper audio muted outside calls; no recording of calls; never says "safe"; no face
recognition (server-side rules unchanged).
