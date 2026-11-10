# Obstacle cue ("Careful, something may be close ahead")

**Status:** implemented, unit- and integration-tested with synthetic video; **real-world accuracy NOT measured**
(walking tests on the phone are `MANUAL TEST REQUIRED`). It is an *attention cue*, not collision avoidance, and
it never says that a path is clear or safe. The user turns it on explicitly (off by default).

## What the user experiences
* Setup offers it once (*Obstacle warnings*: *Turn on* / *Not now*), stating the limits before the choice. It can
  be changed in Settings or by voice (*"obstacle warnings on/off"*, *"active / désactive les alertes
  d'obstacles"*).
* When triggered: three strong vibration pulses (Android vibrator, not a UI "tick") **and** a short spoken phrase —
  *"Careful, something may be close ahead."* / *"…on your left."* / *"…on your right."* — also sent to the screen
  reader as an assertive announcement and shown as an amber banner for low-vision users. Vibration is never the
  only signal.
* It interrupts the app's own speech (not the helper's voice in a call) and repeats at most every 3 s on the
  phone (server cooldown 4 s).

## How it works (server, `backend/app/services/safety/obstacle.py`)
When you walk toward something, it grows in the image: the optical flow inside it **expands**. For a surface
approached at constant speed, the local expansion rate `s` (1/second) gives the time-to-contact `TTC ≈ 1/s` —
no depth sensor, no object classes (walls, doors, poles and people all count).

1. While the phone user has opted in, the WebRTC media pump samples the live phone video at **5 fps**
   (`obstacle_fps`), converts to grey and resizes to **160×120**.
2. Dense **Farneback** optical flow between consecutive samples; the **median flow** is subtracted (removes the
   hand-held phone's pan/tilt).
3. **Divergence** `∂u/∂x + ∂v/∂y` of the smoothed residual flow, averaged in three vertical bands (left 30 %,
   ahead 40 %, right 30 %) over rows 10–70 % of the image (the floor at the bottom expands while walking even
   when nothing is in the way). `s = divergence / 2 / dt`, `TTC = 1/s`.
4. A band is only judged with enough **texture** (mean gradient ≥ 6 grey levels/pixel); frames with violent
   **shake** (median flow > 12 px) are skipped; gaps > 0.8 s restart the reference frame.
5. A cue needs **TTC < 2.0 s in two consecutive samples** in the same band, then a **4 s cooldown**. The phone
   receives `{"type": "obstacle", "position": "left|ahead|right", "ttc_s": …}` on the signaling socket.

Cost: ~2–4 ms per sample on the laptop CPU (run in a worker thread). Nothing is stored: the cue keeps only the
previous 160×120 grey frame in memory.

## Protocol and rules
* Phone → server `{"type": "obstacle_cues", "enabled": true|false}`; server acknowledges with the same type.
  Only the **phone** participant may switch it (a dashboard helper gets `forbidden`). The opt-in is forgotten
  when the phone disconnects; the app sends it again after every reconnect.
* The dashboard event bus receives `obstacle_cue` (admin audience) for diagnostics only.

## Known limitations (stated to the user)
* **Misses:** textureless surfaces (plain walls, glass doors), low obstacles (kerbs, steps) and overhanging ones
  outside the rows used, anything outside the camera view, darkness/motion blur, objects approached very slowly
  (TTC threshold), an obstacle moving *with* the user.
* **False alarms:** camera tilted down toward the floor, rotating the phone quickly toward a near surface, walking
  close past a wall, a person or vehicle approaching a stationary user (this one is arguably useful).
* Video reaches the laptop with network delay (typically 100–300 ms on LAN): at 1.2 m/s walking speed the warning
  corresponds to roughly 1.5–2.4 m.

## Tests
* `backend/tests/test_obstacle.py` (14): expansion rate matches a known zoom (±20 %); fast approach → one cue
  "ahead" with cooldown; needs two agreeing samples; slow approach, moving away, still camera, panning → quiet;
  blank wall not judged (documented miss); shake does not fire; long gap restarts; approach on the left →
  "left"; colour frames accepted.
* `backend/tests/test_webrtc.py::test_obstacle_cue_is_opt_in_phone_only_and_reaches_the_phone` — real aiortc
  peers: no cue while off, a helper cannot enable it, the cue reaches the phone with position and TTC < 2 s,
  opting out stops cues.
* App: `test/rtc_controller_test.dart` (opt-in sent and re-sent after reconnect, ignored when off) and
  `test/app_test.dart` (vibration + "may be" wording, throttling, off by voice, no "safe"/"clear").
* **Manual (phone):** walk slowly toward a textured wall, a door, a person; walk along a corridor; point at the
  floor; record hits, misses and false alarms in `docs/qa/WEBRTC_MANUAL_DEVICE_MATRIX.md` (rows N12–N13).
