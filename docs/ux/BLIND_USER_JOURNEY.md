# Blind user journey — phone app (World Out Loud)

Written from the point of view of a blind or visually impaired person using the phone with **TalkBack**
(Android Chrome) or **VoiceOver** (iPhone Safari). Every quoted phrase below is copied from
`apps/mobile-pwa/src/i18n/strings.ts` (English; French equivalents exist for every key). Quoted *spoken*
phrases are produced by the app's own speech (Web Speech API) or announced by the screen reader from
`role="status"` / `role="alert"` regions.

> The app is a helper, not a mobility aid. It never says a path is "safe" and does not recognise faces.

> **Two phone apps.** Sections 1–6 describe the **browser app** (`apps/mobile-pwa`, Ask AI button). The
> installable **Android app** (`apps/mobile-flutter`) is **voice-only** — see
> [Native Android app: voice-only journey](#native-android-app-voice-only-journey) at the end.

**Status of evidence.** All journeys below are exercised by automated tests with Chromium's fake camera and
microphone (`apps/mobile-pwa/e2e/journey.spec.ts`, `e2e/call.spec.ts`, `e2e-integrated/demo.spec.ts`) and by
unit tests (`src/call.test.tsx`, `src/**/*.test.tsx`). **They have not yet been performed with TalkBack or
VoiceOver on a physical phone** — that is `MANUAL TEST REQUIRED` (see
[ACCESSIBILITY_MANUAL_REPORT.md](../qa/ACCESSIBILITY_MANUAL_REPORT.md)).

## Design rules the journeys rely on
* One action per large button, native `<button>` with a spoken name. No gestures beyond the screen reader's
  normal swipe/double-tap; no long-press, no "hold to talk" (Ask AI is *tap to start, tap to finish*).
* Focus moves only on screen changes, on an incoming-call dialog, and on destructive confirmations. Answers and
  status changes are announced through live regions; focus is never stolen while you are navigating.
* An answer is spoken **once**: if "Speak answers aloud" is on, the app speaks it and the answer region is not
  re-announced; if you turn it off (Settings), the screen reader reads it instead. "Spoken status messages" can
  also be turned off if your screen reader already reads them.
* The microphone is used **only** while you ask a question, or during a call you accepted. The status list
  always says what is on: "Connection", "Camera", "Microphone" ("off", "on for AI question", "on for call",
  "muted (call)") and "Helper".

## 1. First-time use
1. Open the secure address given by the person who set up the laptop (it starts with `https://`). If the page
   is not secure, you hear/read **"Open the secure address"** and a **"Hear instructions"** button says:
   *"This page must be opened at the secure address that starts with https. Ask the person who set up the laptop
   for that address, and to install the laptop's certificate on this phone. Do not bypass security warnings."*
2. **Choose your language** — heading "Choose your language". Swipe to "English" or "Français", double-tap,
   then "Continue". "Hear instructions" speaks: *"Welcome to World Out Loud. Choose English or French, then
   press Continue. Next you will hear what the app shares and how to stop it."*
3. **Before you start** (consent). "Hear instructions" speaks the whole consent summary, starting *"Before you
   start. World Out Loud is a helper, not a mobility aid: keep using your cane or guide dog…"* and ending *"To
   agree, tick the box, then press Accept and continue."* Tick "I understand and agree to these terms", then
   "Accept and continue". Without the tick: *"Please tick the box to agree before continuing."* (alert).
4. **Pair this phone** — a sighted helper gives you the 6-digit code from the dashboard (*Devices & Sessions →
   Pair a phone*). You type it in "Pairing code" (number keypad); **no QR code is needed** (the QR is optional
   help for sighted setup and only pre-fills the same field: *"A pairing code was received from the QR code.
   Check it, then press Pair phone."*). Errors are announced: *"The code must be exactly 6 digits."*, *"That
   code is invalid or has expired. Ask for a new code on the dashboard."*
5. Success: *"Phone paired."* → "Continue to home".
6. Camera and microphone permission: the browser asks only when you press **Start assistance** (never before).

## 2. Returning user
Open the app (installed icon or bookmark). Focus starts on the page heading "Home"; the first button is
**"Start assistance"** (hint: *"Turns on the back camera and connects to the laptop. Keep the screen on and this
app open."*). If a session is already running, the button is "Continue assistance". When live you hear:
*"Camera connected. You can ask a question or request a person."*

## 3. Asking the AI (no helper needed)
1. On the Assistance screen, swipe to **"Ask AI"**, double-tap. Status: *"Listening… tap again to finish"*.
2. Speak, e.g. "What does that sign say?", then double-tap the same button, now named **"Stop and send"**.
3. Phases are announced briefly: "Transcribing your question…", "Finding evidence…", "Preparing the answer…",
   "Speaking the answer".
4. The answer is spoken, e.g. *"The sign says: “EXIT”."* If the evidence is weak you hear "I'm not sure…" plus
   a tip such as *"Move the camera closer to the text and hold it steady for two seconds."*
5. **"Repeat last answer"** replays it; "Pause" / "Resume" / "Stop speaking" control playback.
6. Memory: "What did the sign I just passed say?" answers from the stored, time-stamped frame, not the current
   view. Typed questions work too (More options → text field).
7. No voice for the language on this phone: *"No English voice is installed on this device; the answer is shown
   as text."* — the screen reader reads the text instead.

## 4. Speaking with a helper (two-way call)
* **You call:** "Speak to a person" (hint: *"Calls your helper at the laptop. Your microphone turns on only once
  the call starts."*). You hear *"Calling your helper…"*; "Cancel call" stops it. If nobody is at the
  dashboard: *"No helper is online right now."*
* **Helper calls you:** an alert dialog takes focus and is announced: *"your helper wants to talk. Accept or
  decline. Your microphone turns on only if you accept."* Two buttons: "Accept", "Decline". Focus stays inside
  the dialog until you choose; nothing is ever accepted automatically. If you do not answer: *"You missed a call
  from your helper."*
* **During the call:** *"You are now speaking to your helper."* The "Call" region has "Mute my microphone" and
  "End call" plus "Call time". The status says "Microphone: on for call" / "muted (call)" and "Helper: your
  helper, on the call".
* **Asking the AI during a call:** press "Ask AI" as usual. Your call microphone is paused while the question
  is recorded (the helper does not hear the question), the helper's voice is turned down while the answer is
  spoken, and the call resumes afterwards. Spoken notices about new things are not played during a call.
* **Ending:** "End call" → *"The call has ended."* Other endings: *"Your helper cannot talk right now. The call
  has ended."*, *"Your helper left. The call has ended."*, *"The connection was lost. The call has ended."*
* Microphone blocked by the browser: *"Microphone blocked: your helper cannot hear you, but you can still hear
  them."*

## 5. Lost Wi-Fi / server unreachable
* Stream drop: *"Connection lost. Reconnecting, attempt 1 of 8."* … then *"Connection restored."* (exponential
  back-off). A call in progress ends: *"The connection was lost. The call has ended."*
* Phone offline: "You are offline — Answers need the server. Reconnect to the network."
* Laptop down: "Server unreachable — The laptop server is not responding. Check it is running and on the same
  network."
* Screen lock: phones may stop the camera when the screen locks or you switch app. The app keeps the screen
  awake where the browser allows ("Screen kept awake") and says: *"Keep the screen on and this app open:
  streaming may stop if the screen locks or you switch apps."* Continuous streaming with the screen locked is
  **not** promised.

## 6. Emergency stop and privacy
* **"Stop assistance"** is always on the Assistance screen. Confirmation (focus on the safe "Cancel" button):
  *"Stop assistance and end this session? The camera turns off and any call ends."* Camera and microphone
  tracks are stopped, the WebRTC connection is closed and the server ends any call.
* "Pause assistance": *"Assistance is paused. The camera is off and nothing is being sent."*
* **Erase my session** (Privacy): confirmation *"This permanently deletes the stored frames, read text, detected
  objects, questions, answers and search vectors of this session. It cannot be undone."* → result announced,
  e.g. *"Session erased: 12 frames, 24 search vectors, 12 files and 2 questions deleted."*
* "Unpair this phone" forgets the phone's access token.

## Manual screen-reader test script (to run on a real phone)
**TalkBack (Android 13+, Chrome):** Settings → Accessibility → TalkBack → On. Swipe right/left = next/previous
item, double-tap = activate, swipe up-then-down = change reading control to *Headings*. Steps:
1. Open the https address; confirm the page title and "Choose your language" heading are read.
2. Complete language, consent (checkbox state "not checked/checked" is announced) and pairing by typing the
   code.
3. Start assistance; allow camera when Chrome asks; confirm *"Camera connected…"* is spoken once.
4. Ask AI by double-tap, speak, double-tap "Stop and send"; confirm the answer is spoken once (not twice by
   TalkBack + app). Repeat last answer.
5. From the laptop, press "Call user"; confirm focus lands on the dialog and its text is read; Accept; talk
   both ways; Mute; End call. Repeat with Decline.
6. Turn Wi-Fi off for 10 s and on; confirm reconnect announcements.
7. Stop assistance; confirm camera indicator in Android's status bar goes off. Erase the session.

**VoiceOver (iOS 16.4+, Safari):** Settings → Accessibility → VoiceOver → On (or triple-click side button if
set). Swipe right/left, double-tap, rotor (two-finger rotate) → Headings. Same steps 1–7. iOS-specific checks:
the speech after "Ask AI" starts only after a tap (Safari autoplay rule); camera stops when Safari goes to the
background.

Record results (device, OS, browser versions, pass/fail, notes) in
[WEBRTC_MANUAL_DEVICE_MATRIX.md](../qa/WEBRTC_MANUAL_DEVICE_MATRIX.md) and
[ACCESSIBILITY_MANUAL_REPORT.md](../qa/ACCESSIBILITY_MANUAL_REPORT.md).

## Native Android app: voice-only journey
Phrases quoted from `apps/mobile-flutter/lib/src/l10n.dart` (English; French for every key). The user never has
to read the screen, find a button or type. Evidence: `apps/mobile-flutter/test/voice_flow_test.dart`,
`test/app_test.dart` and `test/voice_test.dart` with a fake microphone, speaker and laptop — **not yet performed
with TalkBack or by a blind tester on the physical phone** (`MANUAL TEST REQUIRED`, matrix rows N1–N14).

### 1. First launch: the helper approves the phone (no typing, nothing listened to)
* The laptop address is built into the app (`build-android.ps1 -Server …`). The phone sends only a pairing
  *request* with a name — no audio, no camera. It speaks, in English **and** French (each with its own voice,
  because no language has been chosen yet): *"Hello, this is World Out Loud. Your helper needs to approve this
  phone on the laptop. The number is 4 2 7."* / *"Bonjour, ici World Out Loud. …"*
* Every ~20 s: *"Still waiting for your helper to approve this phone. The number is 4 2 7."*
* On the laptop, **every dashboard page** shows a banner (it also rings and flashes the tab title):
  *"New phone wants to connect — number 427 (My phone). Approve only if the phone says the same number."*
  with **Approve** / **Deny**. Approving issues the device token (the same code path as code pairing); the phone
  picks it up once: *"Your helper approved this phone."* Denied: *"Your helper did not approve this phone. Open the
  app again to ask again."* After 10 minutes a request expires and the phone asks again with a new number.
* Fallback (TalkBack users, a sighted helper, a build without the laptop address): *Use a pairing code instead*
  shows the old 6-digit code form.

### 2. Spoken setup (after approval; each question spoken and answered by voice; buttons still work)
1. **Permissions** (first, because the microphone is needed to hear the answers): *"… Android will now ask to
   allow them. If you use TalkBack, double-tap Allow; otherwise ask someone nearby."* Camera, microphone and
   location are requested in one go. **Honest limit:** Android's permission dialogs need a tap — the app cannot
   answer them by voice. If the microphone is refused: *"The microphone is not allowed, so I cannot hear your
   answers. …"*
2. **Language:** *"Say English,"* (English voice) *"ou dites Français."* (French voice). "English", "Français",
   or simply answering in French ("Bonjour") chooses it.
3. **Consent:** a short spoken summary — camera video and speech go to the helper's laptop; speech is turned
   into text and not kept; some pictures are kept for a limited time; *"say erase my session at any time"*;
   *"When paused, I still listen, but only for the word resume"*; not a replacement for the cane or guide dog;
   never says something is safe — then *"Say I agree to start, or no to close."* "No" → *"All right. Nothing has
   been shared. Goodbye. Open the app again if you change your mind."* (the microphone turns off).
4. **Obstacle warnings:** *"Do you want spoken warnings when something may be close ahead? Say yes or no."*
* An answer that is not understood: *"Sorry, I did not catch that."* + the short question again. Silence: the
  question is repeated every ~20 s (a few times, then it waits quietly). "Repeat" / "help" repeat the question.
* The screen shows the question being asked in large text (*"Listening for your answer"*) for a sighted helper.

### 3. Every time the app opens: assistance starts by itself
When the app opens or comes back to the foreground, assistance starts without a tap and says *"Ready. Ask me
anything."* (the large *Start assistance* button remains as a fallback). Then just speak: *"What does that sign
say?"* — a short vibration means "I heard you", the answer is spoken once.

### 4. Voice commands (EN / FR)
| Say | French | What happens |
|---|---|---|
| help, what can I say | aide | short list of commands |
| repeat | répète | last answer again |
| pause, stop listening | pause, arrête d'écouter | stops answering; **still listens, only for "resume"** |
| resume, continue, I'm back, wake up, listen again | reprends, continue, je suis là, réveille-toi | listening again |
| stop assistance, goodbye, close the app | arrête l'assistance, au revoir | camera + microphone off; *"Open the app again to restart."* Nothing listens while stopped |
| speak French / in English please | parle français / parle anglais | switches, confirmed in the new language |
| speak slower / faster | parle plus lentement / plus vite | speech rate within the app's bounds |
| erase my session, delete my data | efface ma session, efface mes données | *"Say yes to erase everything from this session, or no."* |
| status, what's happening | état, qu'est-ce qui se passe | one sentence: connection, listening, warnings, call, language |
| where am I, where is my location, my position | où suis-je, c'est où ici, ma position | street / area with honest GPS accuracy, then one sentence of what the camera sees |
| call my helper · accept / decline · end call | appelle mon aide · accepte / refuse · raccroche | calls |
| obstacle warnings on / off | active / désactive les alertes d'obstacles | |
| keep checking, stop | continue de vérifier, arrête | re-checks the way for a minute |
Whole-sentence matching keeps questions with the AI: *"what's in front of me"*, *"read the sign"*, *"where is the
door"* still go to the AI.

### 5. Every state change is heard
Connection lost / restored, microphone blocked or lost, calls (incoming, connected, ended, missed), pause and
resume, stop, language and speed changes, settings switches, erase results, *"Found the laptop again."* when the
laptop's address changed. Status messages can be turned off in Settings only if the screen reader already reads
them.

### 6. Privacy notes (honest)
* **Pause is not "microphone off".** While paused the phone still sends short speech clips to the laptop to be
  transcribed, only to recognise *resume* / *stop assistance*; nothing else is answered and nothing is stored.
  To turn the microphone off, say *stop assistance*.
* Nothing is listened to before the helper approves the phone, and nothing listens after *stop assistance* or
  a "no" to the consent.

### 7. When the laptop's address changes (hotspots)
On start, and when the laptop does not answer, the phone tries the saved address, then the built-in one, then
every address of its own Wi-Fi network (/24) on port 8443, accepting only a server whose certificate is signed by
the bundled local CA and whose `/health` answers. It keeps its token and says *"Found the laptop again."*
**Known limit:** WebRTC video does not work when the test phone **itself** is the hotspot (Android only offers the
mobile-data ICE candidate); use another phone's hotspot or a Wi-Fi router.

### 8. Still true
Calls use the microphone exclusively; obstacle warnings (three vibrations, *"Careful, something may be close
ahead."*) can miss things and never say the way is clear; in a conversation with someone nearby, say *pause*.
