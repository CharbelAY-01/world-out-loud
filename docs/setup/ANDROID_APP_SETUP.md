# Native phone app (Flutter) — build, install, test

The installable phone app lives in [`apps/mobile-flutter`](../../apps/mobile-flutter). It replaces the browser PWA
as the blind user's app (the PWA stays available at `/m/` as a fallback). It talks to the **same laptop server**:
REST `/api/v1`, WebRTC signaling over WSS `/api/v1/rtc/signal`, the phone always offers, the laptop answers.

| platform | status |
|---|---|
| Android 7.0+ (API 24+), APK sideload | built on this laptop; **real-phone test: MANUAL TEST REQUIRED** |
| iOS | project generated and configured (camera/mic permission texts); **not built** — needs a Mac with Xcode (see below) |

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
# download the three archives above into $env:USERPROFILE\dev, verify the checksums, unpack to devlutter,
# dev\jdk-21 and devndroid-sdk\cmdline-tools\latest, then:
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
3. Phone app: language → consent (tick + Accept) → *Laptop address* is pre-filled → type the code → **Pair phone**.
4. **Start assistance** → Android asks for the camera → allow. The phone says *"Camera connected…"*.
5. Dashboard *Live* shows the phone video. Point at a sign; tap **Ask AI**, speak, tap **Stop and send**
   (Android asks for the microphone the first time).
6. Dashboard **Call user** → phone dialog → **Accept** → talk both ways; **Mute my microphone**; **End call**.
7. Settings (gear) → **Erase my session**.
Record results in [WEBRTC_MANUAL_DEVICE_MATRIX.md](../qa/WEBRTC_MANUAL_DEVICE_MATRIX.md) (app rows N1–N8).

## When the phone cannot reach the laptop over Wi-Fi
Earlier tests showed some networks block phone→laptop traffic (client isolation, "secure Wi-Fi"/VPN on the phone).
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
does. Not built or tested by us: `MANUAL TEST REQUIRED`.

## Automated tests
```powershell
cd apps\mobile-flutter
flutter analyze            # 0 issues
flutter test               # 26 passed, 2 skipped (live-server tests)
# live server (real TLS + REST + WSS signaling, no media):
$env:WOL_IT_SERVER="https://127.0.0.1:8446"; $env:WOL_IT_CA="..\..\certs\share\WorldOutLoud-LocalDevCA.crt"; flutter test test\server_integration_test.dart
```
What the tests cannot prove: camera capture, WebRTC media, speakerphone routing, TalkBack behaviour, Android
microphone sharing between the call and an AI question — these need the physical phone.
