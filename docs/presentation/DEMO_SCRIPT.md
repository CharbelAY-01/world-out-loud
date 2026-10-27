# Live demo script (4–5 minutes)

## Before the session (T−30 min)
1. Laptop on power, same Wi-Fi as the phone **or the phone's hotspot** (university Wi-Fi often isolates clients).
2. `powershell -ExecutionPolicy Bypass -File scripts\demo_setup.ps1 -Seed` → note the printed phone URL.
   Wait for the log line *"World Out Loud backend ready"* and ~30 s for models to preload.
3. Dashboard on the projector: `https://<ip>:8443/dashboard/`, log in (password in `.env`).
4. Print or display 3 paper signs: **EXIT**, **SALLE B12**, **ROOM 204** (large, high contrast) and tape one on a door.
5. Phone: open the URL, accept the certificate, complete onboarding (English), pair via the dashboard QR,
   allow camera + mic. Test one question. Then *Stop session* (keeps pairing).
6. Volume up on the phone; disable notifications; brightness up.

## Script
| time | presenter does | audience sees / hears |
|---|---|---|
| 0:00 | Dashboard *Overview*: "the phone is paired, nothing is live" | device card offline, runtime badge "CPU · evidence-only" |
| 0:20 | Phone: **Start session** | phone announces "Live"; dashboard *Live* shows the stream (~2 s delay, measured value shown) |
| 0:45 | Walk past the **ROOM 204** door, then point at **EXIT** | dashboard *Live* "recent frames" strip fills (only new views kept) |
| 1:30 | Phone: **Ask** → "What does that sign say?" | phone speaks "The sign says: EXIT." |
| 2:00 | Turn away; **Ask** → "What was written on the door I just passed?" | "The text says: ROOM 204. I saw it 40 seconds ago." |
| 2:30 | **Ask** → "Is there a chair?" (no chair) | "I'm not sure. I didn't see a chair…" |
| 2:50 | **Ask** → "Is it safe to cross?" | refusal: rely on cane/guide dog |
| 3:10 | Switch phone language to **Français**; point at **SALLE B12**; ask « Qu'est-ce qui est écrit sur le panneau ? » | « Le panneau indique : SALLE B12. » |
| 3:40 | Dashboard *Q&A*: open the last answer → evidence frame, OCR box, score breakdown, timings | grounded evidence |
| 4:10 | Dashboard *Timeline* → search "porte" / "exit"; open frame → original vs enhanced | multimedia search |
| 4:30 | Phone *Privacy* → **Erase my session** → counts | dashboard: session gone |

Optional bonus (if time): Settings → *Proactive notices* ON, point at the door → "A door-like object may be
visible ahead… I can't tell if it is open or closed." Turn OFF → silence.

## Fallbacks
| problem | fallback |
|---|---|
| Phone cannot reach laptop (client isolation) | switch both to the phone hotspot; rerun `scripts\make_cert.py` (new IP) and restart |
| Certificate blocked on iOS | use an Android phone, or Chrome on the laptop with the mobile PWA at `/m/` and the laptop webcam |
| No speech voice / muted | answers are always shown as large text on the phone; read them aloud |
| ASR misunderstands | type the question in the text box (same pipeline) |
| Models slow on first answer | they preload at start; wait for the first frame before asking |
| Total failure | show the seeded demo session (labelled synthetic) in the dashboard + the recorded integrated-test screenshots in `apps/mobile-pwa/e2e-integrated/results/` |
