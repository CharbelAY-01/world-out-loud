# Blind user journey — phone app (World Out Loud)

Written from the point of view of a blind or visually impaired person using the phone with **TalkBack**
(Android Chrome) or **VoiceOver** (iPhone Safari). Every quoted phrase below is copied from
`apps/mobile-pwa/src/i18n/strings.ts` (English; French equivalents exist for every key). Quoted *spoken*
phrases are produced by the app's own speech (Web Speech API) or announced by the screen reader from
`role="status"` / `role="alert"` regions.

> The app is a helper, not a mobility aid. It never says a path is "safe" and does not recognise faces.

> **Two phone apps.** Sections 1–6 describe the **browser app** (`apps/mobile-pwa`, Ask AI button). The
> installable **Android app** (`apps/mobile-flutter`) is **hands-free** — see
> [Native Android app: hands-free journey](#native-android-app-hands-free-journey) at the end.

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

## Native Android app: hands-free journey
Phrases quoted from `apps/mobile-flutter/lib/src/l10n.dart` (English; French for every key). Evidence:
`apps/mobile-flutter/test/app_test.dart` and `test/voice_test.dart` with a fake microphone and server —
**not yet performed with TalkBack on the physical phone** (`MANUAL TEST REQUIRED`, matrix rows N1–N14).

1. **Setup (once):** language → *"Before you start"* (tick, *Accept and continue*; it now says the microphone
   listens during assistance and that only short speech clips go to the laptop, not stored) → *"Obstacle
   warnings"* (limits read first; *Turn on obstacle warnings* or *Not now*) → pairing code.
2. **Start:** one very large *Start assistance* button. After the camera and microphone prompts the phone says
   *"Camera connected. I am listening: just ask your question. Say help to hear what you can say."*
3. **Asking:** just speak — *"What does that sign say?"*. A short vibration means "I heard you"; the status
   banner reads *Listening* → *Hearing you…* → *Thinking…* (*"Still looking."* if it takes long) → *Speaking*;
   the answer is spoken once from the loudspeaker. Coughs, claps and background noise are ignored without a word.
4. **The big button** in the middle always does the obvious thing and says so to TalkBack (*"Listening. Pause
   listening"*, *"Speaking. Stop talking"*, *"Thinking. Cancel"*, *"Listening paused. Listen again"*). Below it:
   *Repeat*, *Speak to a person*, *Stop assistance* (confirmation, Cancel first).
5. **By voice:** *repeat*, *pause*, *help*, *call my helper*, *accept* / *decline* (incoming call), *end call*,
   *obstacle warnings on* / *off* (French: *répète*, *pause*, *aide*, *appelle mon aide*, *accepte* / *refuse*,
   *raccroche*, *active* / *désactive les alertes d'obstacles*).
6. **Calls:** during a call the microphone belongs to the call (*"On a call with your helper"*); after *End call*
   the app listens again.
7. **Obstacle warnings (if turned on):** three strong vibrations and *"Careful, something may be close ahead."*
   (or *on your left / right*). They can miss things and can warn when nothing is there; they never say the way
   is clear — keep using the cane or guide dog.
8. **In a conversation with someone nearby,** say *pause* (or tap the big button): the app cannot tell your voice
   from other voices.

