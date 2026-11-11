# Native phone app (Flutter) — build, install, test

The installable phone app lives in [`apps/mobile-flutter`](../../apps/mobile-flutter). It replaces the browser PWA
as the blind user's app (the PWA stays available at `/m/` as a fallback). It talks to the **same laptop server**:
REST `/api/v1`, WebRTC signaling over WSS `/api/v1/rtc/signal`, the phone always offers, the laptop answers.

| platform | status |
|---|---|
| Android 7.0+ (API 24+), APK sideload | built on this laptop; installed once on a Samsung SM-S948B (Android 16) — the language screen opened; **full real-phone test: MANUAL TEST REQUIRED** |
| iOS | project generated and configured (camera/mic permission texts); **not built** — needs a Mac with Xcode (see below) |

## How the app works for a blind user (hands-free)
1. **Start assistance** (one very large button). The back camera and the microphone turn on.
2. The app says *"Camera connected. I am listening: just ask your question. Say help to hear what you can say."*
3. The user simply **speaks**. There is no "Ask" button and no typed question. The phone's voice-activity
   detector cuts out the spoken question; the short clip goes to the laptop's Whisper; the answer is spoken from
   the **loudspeaker**. While the app talks, the microphone input is ignored, so it never answers itself.
4. Background noise is ignored silently: short sounds (cough, door) never leave the phone; clips that the laptop
   finds to contain no speech — or that Whisper turns into its typical invented phrases such as "Thank you." — are
   dropped (`noise_only`). Speech that repeats what the app or the screen reader just said is dropped too.
5. **Spoken commands** (EN / FR, whole utterance): *repeat · pause · help · call my helper · accept · decline ·
   end call · obstacle warnings on / off* (*répète · pause · aide · appelle mon aide · accepte · refuse · raccroche ·
   active / désactive les alertes d'obstacles*). A question that merely contains such a word ("can you help me read
   this sign?") still goes to the AI.
6. **The big button** does the obvious thing for the moment: *Pause listening* → *Listen again*; while the app
   talks: *Stop talking*; while it thinks: *Cancel*. Below it: **Repeat**, **Speak to a person**, **Stop
   assistance** (with a confirmation whose default is Cancel).
7. **Helper calls:** the incoming-call dialog can be answered by tapping or by saying *accept* / *decline*. During
   the call the microphone belongs to the call (the hands-free listener releases it first: Android cannot give the
   microphone to two recorders reliably) and listening resumes after the call.
8. **Obstacle warnings (opt-in, off by default).** Offered once during setup, with the limits stated before the
   choice; can be changed in Settings or by voice. When the laptop sees the image expand quickly (the camera is
   getting closer to something), the phone vibrates three times and says *"Careful, something may be close ahead"*
   (or *on your left / right*). It is an extra attention signal, **not** collision avoidance: it misses glass,
   plain walls, low objects, poor light and anything outside the camera view, it can warn when nothing is there,
   and it never says the way is clear. See [OBSTACLE_CUE.md](../architecture/OBSTACLE_CUE.md).

9. **Walking questions** — *"Can I pass?"*, *"What can I do?"*, *"Which way?"*, *"Is it safe…?"* (FR:
   *"Est-ce que je peux passer ?"*, *"Par où ?"*) — are answered from the live camera in walking terms:
   *"Careful: a chair straight ahead, about 1 meter away. On your right: a table. The left side looks more open.
   Move slowly and check with your cane."* or *"The door ahead looks closed. To go through, move slowly and
   reach forward to find it."* About 3 s with the GPU vision model (Qwen3-VL-8B on the Intel Arc, `docs/setup/GPU_VLM_SETUP.md`), 6–8 s
   on the CPU fallback (Qwen3-VL-2B). Never "safe" or
   "clear"; street crossings: *"I can't judge traffic or crossing lights."*

Known limitation: the app cannot tell the user's voice from other people talking nearby — speech from a person
next to the user is treated as a question (say *pause*, or tap the big button, in a conversation).

## Why a native app changes the HTTPS story
A browser on the phone only allows camera/microphone on a *trusted* `https://` page, so the local CA had to be
installed in Android/iOS settings. The native app needs no "secure context": it trusts the laptop's certificate
because the **public** CA certificate (`certs/share/WorldOutLoud-LocalDevCA.crt`) is bundled into the APK at
build time (`lib/src/net/api.dart` → `buildSecurityContext`). Certificate checking stays on — a client without
the CA is rejected (tested: `test/server_integration_test.dart`). The CA **private key** is never copied (the build
script refuses a file containing a private key; the APK was scanned for both private keys: 0 matches).
Consequence: an APK built on one laptop trusts only that laptop's CA. Rebuild after `setup-https.ps1 -NewCA`.

## One-time toolchain (free, ~6 GB, no admin rights)
Installed into `C:\Users\<you>\dev` (outside the repo) from official sources, checksums verified:

| tool | version | source |
|---|---|---|
| Flutter SDK (Dart 3.13.7) | 3.47.9 stable | storage.googleapis.com/flutter_infra_release (SHA-256 checked) |
| JDK | Temurin 21.0.13 LTS | github.com/adoptium (SHA-256 checked) |
| Android command-line tools | 23.0 (`commandlinetools-win-16111833`) | dl.google.com (SHA-1 checked) |
| Android SDK | platform-tools 37.0.1, platform android-36, build-tools 36.0.0, NDK 28.2.13676358 | `sdkmanager` |

```powershell
# download the three archives above into $env:USERPROFILE\dev, verify the checksums, unpack to dev\flutter,
# dev\jdk-21 and dev\android-sdk\cmdline-tools\latest, then:
$env:JAVA_HOME="$env:USERPROFILE\dev\jdk-21"; $env:ANDROID_HOME="$env:USERPROFILE\dev\android-sdk"
$env:PATH="$env:USERPROFILE\dev\flutter\bin;$env:PATH"
flutter --disable-analytics
flutter config --android-sdk "$env:ANDROID_HOME" --jdk-dir "$env:JAVA_HOME"
sdkmanager "platform-tools" "platforms/android-36" "build-tools/36.0.0" "ndk/28.2.13676358"
flutter doctor     # Android toolchain [√]
```
Note: the current `sdkmanager` uses `/` in package names (`platforms/android-36`); Gradle's automatic NDK
install with the old `ndk;…` name fails, which is why the NDK is installed explicitly.

## Build the APK for this laptop
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1          # once per network: cert for the laptop IP
powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1        # -> dist\WorldOutLoud.apk
```
The script bakes in `https://<first LAN IP in the server certificate>:8443` as the default address (editable in
the app's pairing screen) and prints the APK's SHA-256. The release APK is signed with Flutter's debug key: fine
for sideloading on test phones, **not** for the Play Store.

## Install on the phone (pick one)
**A. USB cable + adb (recommended).** Phone: Settings → About phone → tap *Build number* 7× → Developer options →
*USB debugging* on. Connect the cable, accept "Allow USB debugging?" on the phone, then:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1 -Install
```
**B. Copy the file.** Copy `dist\WorldOutLoud.apk` to the phone (USB file transfer, or your own cloud drive),
open it in the Files app, allow *Install unknown apps* for that app when Android asks, install. Turn the
permission off again afterwards.

## Run the test
1. Laptop: `scripts\windows\start-secure.ps1` (then `check-https.ps1` → 12/12 + both firewall PASS lines).
2. Laptop browser: `https://localhost:8443/dashboard/` → log in → *Devices & Sessions* → **Pair a phone** → note
   the 6-digit code.
3. Phone app: language → consent (tick + Accept) → obstacle warnings (**Turn on** or **Not now**) → *Laptop
   address* is pre-filled → type the code → **Pair phone**.
4. **Start assistance** → Android asks for the camera, then the microphone → allow both. The phone says
   *"Camera connected. I am listening…"*. Media volume up; the answer must come from the **loudspeaker**.
5. Dashboard *Live* shows the phone video. Point at a sign and just ask *"What does that sign say?"*. Then say
   *"repeat"*, *"pause"* (big button → *Listen again*), *"help"*. Make some noise (clap, cough, music): nothing
   should be said and no question should appear on the dashboard.
6. Dashboard **Call user** → phone dialog → say *"accept"* (or tap **Accept**) → talk both ways;
   **Mute my microphone**; **End call** → the app says it listens again.
7. With obstacle warnings on, hold the phone upright at chest height and walk slowly toward a wall or a door:
   expect vibration + *"Careful, something may be close ahead."* Stop and turn away: no repeated warnings.
8. Settings (gear) → **Erase my session**.
Record results in [WEBRTC_MANUAL_DEVICE_MATRIX.md](../qa/WEBRTC_MANUAL_DEVICE_MATRIX.md) (app rows N1–N14).

## When the phone cannot reach the laptop over Wi-Fi
Earlier tests showed some networks block phone→laptop traffic (client isolation, "secure Wi-Fi"/VPN on the phone).
On 2026-11-10 the Samsung test phone *could* reach `https://192.168.18.183:8443` over Wi-Fi (TCP 8443 open from the
phone; ping is blocked by the Windows firewall, which is normal).
**USB tethering** avoids Wi-Fi completely and keeps UDP working for WebRTC:
1. Phone: Settings → Connections → Mobile Hotspot and Tethering → **USB tethering** on (cable connected).
2. Laptop gets a new network adapter (often `192.168.42.x`): run `setup-https.ps1` and pick that address, then
   `build-android.ps1 -Install` (new default address) and restart `start-secure.ps1`.
3. Windows may classify the new adapter as *Public*: set it to *Private* (Settings → Network → the adapter) or the
   firewall rules will not apply.
`adb reverse tcp:8443 tcp:8443` would only tunnel TCP (pages, API, signaling) — WebRTC media needs UDP because the
server's ICE stack (aioice) gathers UDP host candidates only — so it is **not** a full fallback.

## iOS (later, needs a Mac)
`apps/mobile-flutter/ios` is generated; `Info.plist` has the camera and microphone usage texts. On a Mac with
Xcode and CocoaPods: `cd apps/mobile-flutter && flutter build ios --dart-define=WOL_SERVER=https://<ip>:8443`, open
`ios/Runner.xcworkspace`, set your (free) Apple ID team under *Signing & Capabilities*, run on the iPhone (free
provisioning expires after 7 days). Copy the public CA to `assets/certs/laptop-ca.pem` first, as the Windows script
does. The vibration channel in `MainActivity.kt` is Android-only (iOS falls back to `HapticFeedback`). Not built or
tested by us: `MANUAL TEST REQUIRED`.

## Automated tests
```powershell
cd apps\mobile-flutter
flutter analyze            # 0 issues
flutter test               # 81 passed, 2 skipped (live-server tests)
# live server (real TLS + REST + WSS signaling, no media):
$env:WOL_IT_SERVER="https://127.0.0.1:8446"; $env:WOL_IT_CA="..\..\certs\share\WorldOutLoud-LocalDevCA.crt"; flutter test test\server_integration_test.dart
```
* `test/voice_test.dart` — voice-activity detector (silence, one/two questions, breath inside a sentence, cough
  dropped, 12 s cap, steady hum adapts, passing bus ends < 6 s), WAV header, 23 EN/FR commands + 7 questions that
  must *not* be commands, self-echo rules (screen-reader readout vs the user saying "repeat").
* `test/app_test.dart` — onboarding incl. obstacle opt-in and consent re-ask, hands-free question → one spoken
  answer, noise ignored, own-voice echo ignored, mic input ignored while speaking + big button stops it, voice
  commands, French help, call handover (listener releases the mic before the call mic; voice "accept"), obstacle
  warning (vibration + "may be" wording, throttled, off by voice), mic denied + retry, stop releases camera + mic,
  erase, layout at 320 and 412 dp (giant button ≥ 160 dp, Android tap-target / label / contrast guidelines).
* Backend: `tests/test_obstacle.py` (14, synthetic camera motion) and a real-WebRTC test
  (`test_obstacle_cue_is_opt_in_phone_only_and_reaches_the_phone`): off by default, a helper cannot switch it on,
  cue reaches the phone, opting out stops cues.
* Real speech model (laptop, faster-whisper `base` int8, 2026-11-10): silence, white noise (−20/−35 dBFS), 50 Hz
  hum, clicks and a 440 Hz tone → all `noise_only` (≈20 ms each); Windows synthetic voice "What does the sign
  say?", "Repeat, please.", "Call my helper." → transcribed exactly (≈0.4 s each). No French synthetic voice is
  installed on the laptop, so French real-audio transcription is covered only by the earlier ASR evaluation.

What the tests cannot prove: camera capture, WebRTC media, loudspeaker routing, the phone's echo canceller, the
detector on real voices in real rooms, TalkBack behaviour, vibration strength, microphone hand-over between the
hands-free listener and a call, and the obstacle cue while really walking — these need the physical phone.

## Phone sensors (all optional; a missing sensor or a refused permission only turns that feature off)
| sensor | what the app does with it | status |
|---|---|---|
| GPS (opt-in: Settings or "location on") | "Where am I?" → street, area, city (phone's Android geocoder, i.e. Google's location service), facing direction, honest accuracy ("not precise enough for a narrow sidewalk or indoor turns"); position shared with the helper's dashboard (map link); **"Emergency"** shares the position once even if sharing is off and calls the helper | unit + widget + real-WebRTC tests; real GPS **MANUAL** |
| Compass (magnetometer + accelerometer) | heading of the back camera (tilt-compensated) for "where am I" / "which way am I facing?" | maths unit-tested; real **MANUAL** |
| Accelerometer / gyroscope | steps ("how many steps"), "camera points at the floor – raise the phone", turning on the spot → server suppresses optical-flow obstacle cues for 0.8 s (fewer false alarms) | maths unit-tested; real **MANUAL** |
| Barometer | "You seem to have gone up about 1 floor, probably by stairs / by lift" (≥ 2.6 m settled 3 s; stairs if ≥ 8 steps meanwhile; slow weather drift ignored) | unit-tested; real **MANUAL** |
| Depth camera (ToF) | **detected only** (Settings shows "found (not used yet)"): streaming DEPTH16 next to the WebRTC camera needs a native Camera2 pipeline – future work | probe only |
| Wi-Fi / BLE beacons, NaviLens | **not implemented**: beacons need installed + labelled tags; NaviLens is a licensed commercial SDK | – |

Battery: motion 25 Hz, compass 10 Hz, barometer 1 Hz, GPS every 10 m, all only while assistance runs; the speech
detector reads 20 ms frames straight from the microphone buffer (no per-sample list copies). Nothing is stored on the
laptop: the last position is kept in memory and forgotten when the phone disconnects.
