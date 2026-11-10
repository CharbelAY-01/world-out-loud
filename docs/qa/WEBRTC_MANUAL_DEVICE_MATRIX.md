# WebRTC manual real-device matrix (MANUAL TEST REQUIRED — cannot be faked)

Automated tests use Chromium's fake camera/mic and Python WebRTC peers. They prove the protocol and the server,
not a real phone. Fill this table while testing; record device model, OS and browser versions, network, and
**measured** numbers (dashboard Live page shows `getStats()` values labelled "measured").

Preparation: `docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md` steps 1–5 (`check-https.ps1` must report 12/12 and both
firewall PASS lines). Use headphones on the laptop.

| # | scenario | steps | expected | result (PASS/FAIL + notes) |
|---|---|---|---|---|
| 1 | Android Chrome, trusted CA, same Wi-Fi/hotspot | open `https://<ip>:8443/m/`, onboard, pair, **Start assistance** | lock icon, no warning; phone says/announces camera connected; dashboard Live = "live" with moving video; server timeline gains frames | |
| 2 | Operator → phone voice | dashboard **Call user** → phone Accept | phone hears laptop mic clearly; delay (speak "now", time it) ____ ms | |
| 3 | Phone → operator voice | during call, speak on phone | laptop hears phone; no echo loop with headphones | |
| 4 | Mute / unmute both sides; hang up from each side | — | audio stops/resumes; both UIs show state; mic indicators off after hang-up | |
| 5 | Phone requests a person | phone **Speak to a person** → dashboard Accept/Decline | ringing shown accessibly; decline/no-answer announced on phone | |
| 6 | Reconnect | toggle phone Wi-Fi off 10 s, on | phone announces reconnecting, recovers; dashboard video resumes (placeholder meanwhile) | |
| 7 | Permissions | deny camera, then mic; revoke in site settings | clear recovery instructions; nothing starts silently | |
| 8 | Untrusted CA / wrong IP | remove CA or open another IP | app shows "page is not secure" guidance, never proceeds | |
| 9 | Screen lock / background | lock phone 30 s during assistance | document behaviour (stream likely stops); app recovers on unlock | |
| 10 | AI during call | in a call, tap **Ask AI**, ask about a sign | call mic muted while recording; answer spoken; operator voice ducked; helper's voice not transcribed | |
| 11 | iPhone Safari (if available) | repeat 1–10 | iOS: certificate trust switch needed; autoplay requires tap ("Enable sound") | |
| 12 | Laptop without microphone / mic denied | dashboard Call user | clear error, no call audio | |
| 13 | Slow AI / no GPU | ask while models load | "processing" status, no endless spinner | |
| 14 | Full academic demo | see `docs/presentation/DEMO_SCRIPT.md` (WebRTC version) | all steps pass, session deleted at the end | |

Measurements to record: video startup (tap → dashboard shows video) ____ s; dashboard video delay ____ ms (clap
test); call audio mouth-to-ear ____ ms each way; packet loss/jitter from the dashboard stats panel; phone battery
drop over 10 min ____ %.

## Native Android app (`apps/mobile-flutter`, `dist/WorldOutLoud.apk`) — MANUAL TEST REQUIRED
Setup: [ANDROID_APP_SETUP.md](../setup/ANDROID_APP_SETUP.md). Record phone model, Android version, APK SHA-256.

| # | scenario | expected | result |
|---|---|---|---|
| N1 | Install APK (adb or file), open | app named "World Out Loud"; language screen; TalkBack reads the heading | |
| N2 | Onboarding eyes-closed with TalkBack | language → consent (checkbox state read) → typed 6-digit code → paired, no certificate installed in Android settings | |
| N3 | Start assistance | camera permission prompt only now; "Camera connected…" spoken once; dashboard Live shows video | |
| N4 | Ask AI (tap / tap) about a sign | mic permission prompt first time; answer spoken once; Repeat works | |
| N5 | Dashboard Call user → Accept | dialog focused and read; helper audible on loudspeaker; phone audible on laptop; mute; End call | |
| N6 | Ask AI during a call | call mic released while recording (helper hears nothing), question transcribed (not silent), call mic back after | |
| N7 | Wi-Fi off 10 s / on | "Connection lost. Reconnecting, attempt n of 8." then "Connection restored." | |
| N8 | Stop assistance; Erase my session; Unpair | camera indicator off; counts announced; dashboard session gone | |

