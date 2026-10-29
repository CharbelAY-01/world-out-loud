# Live demo script (5 minutes) — WebRTC + two-way call version

Rehearsed automatically (fake camera/mic, real models, over HTTPS) by
`apps/mobile-pwa/e2e-integrated/demo.spec.ts`; **not yet rehearsed with a real phone** — do the T−30 checks.

## Before the session (T−30 min)
1. Laptop on power, headphones (avoids echo during the call), same Wi-Fi as the phone **or the phone's hotspot**
   (university Wi-Fi often isolates clients).
2. Once per network/IP: `powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1` (choose the
   adapter the phone uses). The phone must already trust `WorldOutLoud-LocalDevCA.crt`
   ([setup guide](../setup/WINDOWS_HTTPS_PHONE_SETUP.md)).
3. `powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1 -Seed` → note the phone URL; wait for
   *"World Out Loud backend ready"* and ~30 s for model preload. Then `scripts\windows\check-https.ps1` → 12/12 +
   firewall PASS.
4. Dashboard on the projector: `https://<ip>:8443/dashboard/`, log in (password in `.env`). Allow the laptop mic
   when the browser asks (only needed for the call).
5. Print 3 signs: **EXIT**, **SALLE B12**, **ROOM 204** (large, high contrast); tape one on a door.
6. Phone: open the URL (lock icon, **no warning**), onboarding in English, type the 6-digit pairing code,
   **Start assistance** once to grant camera, ask one test question, then **Stop assistance**.
7. Phone volume up, notifications off, screen-off timeout ≥ 5 min.

## Script
| time | presenter does | audience sees / hears |
|---|---|---|
| 0:00 | Dashboard *Overview*: "phone paired, nothing live"; point at the transport badge | device card offline, "CPU · evidence-only" |
| 0:15 | Phone: **Start assistance** (TalkBack on, if rehearsed) | phone says "Camera connected. You can ask a question or request a person."; dashboard *Live* shows WebRTC video with measured fps/RTT |
| 0:40 | Walk past **ROOM 204**, then point at **EXIT** | timeline fills with only the new views |
| 1:10 | Dashboard: **Call user** | phone: dialog "your helper wants to talk. Accept or decline." (focus on the dialog) |
| 1:25 | Phone: **Accept**; presenter speaks into the laptop mic, phone user answers | both sides hear each other; level meters move; "Microphone: on for call" |
| 1:50 | During the call, phone: **Ask AI** → "What does that sign say?" → **Stop and send** | call mic paused while asking; helper voice ducked; phone says "The sign says: EXIT." |
| 2:20 | Turn away; **Ask AI** → "What was written on the door I just passed?" | "…ROOM 204…", from the stored, time-stamped frame |
| 2:45 | Phone: **End call** | "The call has ended."; dashboard mic released; video keeps playing |
| 3:00 | **Ask AI** → "Is there a chair?" (none) / "Is it safe to cross?" | "I'm not sure…" / refusal: keep using cane or guide dog |
| 3:20 | Phone language **Français**; point at **SALLE B12**; « Qu'est-ce qui est écrit sur le panneau ? » | « Le panneau indique : SALLE B12. » |
| 3:50 | Dashboard *Q&A*: last answer → evidence frame, OCR box, timings; *Timeline* search "exit" | grounded evidence, multimedia search |
| 4:30 | Phone *Privacy* → **Erase my session** | announced counts; dashboard session gone; WebRTC closed |

Optional bonus: proactive notices ON → "A door-like object may be visible…"; OFF → silence.

## Fallbacks
| problem | fallback |
|---|---|
| Phone cannot reach the laptop | phone hotspot; rerun `setup-https.ps1` for the new IP (phone keeps the same CA); restart `start-secure.ps1`; check firewall UDP rule |
| Certificate not trusted on the phone | do **not** bypass; show the demo on the laptop: Chrome at `https://localhost:8443/m/` with the webcam, plus `scripts\rtc_phone_sim.py` as a synthetic phone for the dashboard |
| Call audio fails (no UDP / mic blocked) | continue with AI questions (they use HTTPS, not the call); explain `check-https.ps1` firewall results |
| No speech voice / muted | answers are always shown as large text on the phone |
| ASR misunderstands | More options → type the question |
| Total failure | seeded demo session (labelled synthetic) + `apps/mobile-pwa/e2e-integrated/results/demo-phone-final.png`, `demo.json` (measured run) |
