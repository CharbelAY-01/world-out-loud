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
