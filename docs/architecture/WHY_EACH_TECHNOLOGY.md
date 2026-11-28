# Why each technology — what it is, where it is, why we chose it

Versions are the ones **actually installed** in this repository (audited 2026-10-28 from `backend\.venv` and
`node_modules`). "Evidence" points to a test or measurement that exercises the component. Everything listed is
free and open source; no paid service is required anywhere. Items marked **UNUSED** were considered and rejected.

## 1. Beginner explanation: HTTPS vs WebSocket vs WebRTC vs STUN vs TURN

| term | plain-English meaning | in our project |
|---|---|---|
| **HTTPS / TLS** | an encrypted, authenticated tunnel between a browser and a web server; the certificate proves "this really is the laptop" | every page, API call and the signaling socket, using our local CA certificate |
| **WebSocket / WSS** | a long-lived two-way message pipe over HTTP(S); WSS = WebSocket inside TLS | **signaling only**: offers/answers, ICE candidates, call requests, status — **never audio or video** |
| **WebRTC** | the browser's real-time media engine: captures, encodes, sends and plays audio/video with low delay | phone camera → server; server → dashboard video; call audio both ways |
| **RTCPeerConnection** | one WebRTC connection between two endpoints | phone↔server and dashboard↔server (server is the hub) |
| **SDP (offer/answer)** | a text "menu" describing which media, codecs and keys each side wants | browsers send an offer over WSS, the server answers |
| **ICE / candidate** | the procedure that tries network addresses until one path works | browser candidates are trickled over WSS; on the same Wi-Fi a direct "host" path works |
| **STUN** | a public helper that tells a device its public address (does **not** carry media) | **not configured** by default (LAN only); can be added in `WOL_RTC_ICE_SERVERS` |
| **TURN** | a relay server that forwards media when no direct path exists | **not used**; needed only for phones on other networks; would need your own server (e.g. coturn) |
| **DTLS-SRTP** | the mandatory encryption of WebRTC media (keys exchanged by DTLS, packets protected by SRTP) | always on in browsers and aiortc; independent of HTTPS |
| **secure context** | a page loaded over trusted HTTPS (or `localhost`); required for camera, microphone, WebRTC | why a trusted local CA is needed on the phone |

## 2. End-to-end sequences (as implemented)

### Camera stream (phone → server → dashboard + memory)
```mermaid
sequenceDiagram
  autonumber
  participant P as Phone PWA (browser)
  participant S as FastAPI + aiortc (laptop)
  participant D as Dashboard (browser)
  participant M as Frame pipeline (OCR/objects/DB)
  P->>S: WSS /api/v1/rtc/signal {token, session_id}
  S-->>P: ready {role: phone, ice_servers: []}
  P->>P: getUserMedia(video, rear camera) after "Start assistance"
  P->>S: offer (video sendonly + audio sendrecv without mic)
  P->>S: trickle ICE candidates
  S-->>P: answer (server candidates inside)
  P->>S: DTLS-SRTP video (VP8/H.264)
  S->>S: decode frames once
  S->>M: sample 2 fps -> select -> OCR/detect -> PostgreSQL + pgvector
  D->>S: WSS + offer (video recvonly + audio sendrecv without mic)
  S-->>D: answer
  S->>D: DTLS-SRTP video (re-encoded, <=15 fps; placeholder while phone offline)
```

### Human call (operator ↔ phone user, consent first)
```mermaid
sequenceDiagram
  participant D as Dashboard operator
  participant S as Server (call state)
  participant P as Phone user
  D->>S: call_request
  S-->>P: call_state ringing (initiator operator)
  P->>P: alertdialog "Your helper wants to talk. Accept / Decline" (focus + announcement)
  P->>S: call_accept  (user's own tap)
  P->>P: getUserMedia(audio, echoCancellation) -> sender.replaceTrack(mic)
  S-->>D: call_state active
  D->>D: getUserMedia(audio) -> replaceTrack(mic)
  D->>S: operator voice (SRTP)
  S->>P: forwarded ONLY while state == active
  P->>S: phone voice (SRTP)
  S->>D: forwarded ONLY while active and phone not muted
  P->>S: call_end (or D, or disconnect, or ring timeout)
  S-->>D: call_state idle; queues cleared; both sides replaceTrack(null) and stop mic
```

### AI question (separate from the human call)
```mermaid
sequenceDiagram
  participant P as Phone user
  participant S as Server
  P->>P: tap "Ask AI" (if in a call: call mic muted while recording)
  P->>S: POST /api/v1/questions/transcribe (recorded clip only)
  S-->>P: transcript (faster-whisper)
  P->>S: POST /api/v1/questions {text, language}
  S->>S: parse -> hybrid retrieval -> grounded answer -> safety filter
  S-->>P: answer + spoken_text
  P->>P: speechSynthesis (operator audio ducked meanwhile)
```

## 3. Technology table

Columns: **(a)** version · **(b)** what it does · **(c)** where (files) · **(d)** data in → out · **(e)** why vs
alternative · **(f)** if omitted · **(g)** requirements · **(h)** free/licence · **(i)** security/privacy ·
**(j)** evidence.

### Real-time media, signaling, TLS
| tech (a) | (b) | (c) | (d) | (e) | (f) | (g) | (h) | (i) | (j) |
|---|---|---|---|---|---|---|---|---|---|
| **WebRTC (browser)** — Chrome/Safari built-in | low-latency media capture/encode/send/play | `apps/mobile-pwa/src/lib/rtcClient.ts`, `apps/mobile-pwa/src/state/LiveContext.tsx`, `apps/dashboard/src/lib/rtc.ts`, `apps/dashboard/src/lib/useRtc.ts`, `apps/dashboard/src/components/WebRtcLive.tsx` | camera/mic tracks → SRTP; remote tracks → `<video>/<audio>` | only standard browser API for live two-way media; HLS adds seconds of delay and has no uplink voice; MediaRecorder chunks are not real-time | no live video to dashboard, no voice call | secure context; Android Chrome, iOS Safari 14.3+ | free, standard | DTLS-SRTP mandatory; camera/mic only after user action | Playwright WebRTC E2E (fake devices) |
| **aiortc 1.15.0** (+ aioice 0.10.2, pylibsrtp 1.0.0, PyAV 17.1.0) | WebRTC peer in Python: ICE, DTLS-SRTP, RTP, codec decode/encode | `backend/app/services/webrtc/rooms.py`, `tracks.py` | browser SRTP → decoded `av.VideoFrame`/`AudioFrame` → frame pipeline / forwarded tracks | lets the **server ingest real frames** (professor requirement) without a separate media server; alternatives: Janus/mediasoup/LiveKit (extra services, Node/C, more ops), GStreamer webrtcbin (hard on Windows) | server could not see the camera; would need an SFU + separate ingest | Python 3.11, CPU; UDP reachable | BSD-3 | no media stored; tracks closed on hangup/session end | `backend/tests/test_webrtc.py` (real UDP peers) |
| **WSS signaling** (Starlette WebSocket on uvicorn, `websockets` 17.3) | carries SDP, ICE candidates, call control | `backend/app/api/routes_rtc.py` | JSON messages ↔ `RtcManager.handle` | simple, already used for events; SSE is one-way; HTTP polling adds delay | WebRTC cannot start (no offer/answer exchange) | same HTTPS origin | BSD/MIT | token in first message (not URL), origin check, role from token, session ownership, size/rate limits | `test_signaling_authorization_and_validation` |
| **STUN/TURN** | discover public address / relay media | config `WOL_RTC_ICE_SERVERS` (default empty) | — | LAN POC needs neither; free public TURN is not reliable | cross-NAT (mobile data) calls impossible without TURN | — | coturn is free software but needs your own server | sending STUN to public servers leaks IP metadata, so off by default | **UNUSED** by default (documented) |
| **Local dev CA (Python `cryptography` 50.0.2)** — mkcert-style | creates a private root CA and SAN server certificates | `scripts/https_local_ca.py`, `scripts/windows/setup-https.ps1` | CA key (stays on laptop) → signed server cert; public CA cert → phone | same trust model as mkcert but no extra binary to download/install (blocked in our environment, and one less tool for students); alternative: self-signed leaf (browser warnings, not a secure setup) | phone gets no secure context → no camera/mic/WebRTC | Windows; phone must install the public CA | Apache-2.0/BSD | CA key ACL-restricted, gitignored, never exported; 397-day leaf | `tests/test_https_ca.py`, `scripts/https_check.py` (12/12) |
| **mkcert / Caddy** | local CA tool / HTTPS reverse proxy | — | — | uvicorn already serves one HTTPS origin (apps + API + WSS), so a proxy adds a process without benefit for one laptop | — | — | free | — | **UNUSED** (see DECISIONS D-3) |
| **uvicorn 0.54.0 (ASGI) + TLS** | async web server terminating HTTPS | `scripts/windows/start-secure.ps1`, `backend/app/main.py` | HTTPS requests/WSS → FastAPI | serves static apps, API and WSS on one origin; no proxy needed | no server | Python | BSD-3 | TLS 1.2+/1.3 from OpenSSL | `https_check.py` TLS + WSS checks |
| **Windows Firewall rules** | allow inbound TCP 8443 and UDP for Python | `docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md`, `check-https.ps1` | — | required for a phone to reach the laptop | phone cannot connect | admin once | built-in | scope to private networks, remove after testing | `check-https.ps1` PASS/WARN lines |

### Backend, AI and multimedia database (unchanged by this upgrade, still required)
| tech (a) | (b) | (c) | (d) | (e) | (f) | (g) | (h) | (i) | (j) |
|---|---|---|---|---|---|---|---|---|---|
| **FastAPI 0.162.0 / Starlette 1.10.0 / Pydantic 2.11.4** | REST + WebSocket API with typed models | `backend/app/api/*` | JSON ↔ services | async, typed, OpenAPI out of the box; Flask lacks native async/WS; Django is heavier | no API | Python 3.11 | MIT/BSD | bearer tokens, rate limits, validation | 130+ pytest tests |
| **Python asyncio + threads + bounded queues** | concurrency: media pumps on the event loop, CPU inference on a worker thread | `rooms.py`, `workers/frame_processor.py` | frames → drop-oldest queue → analysis | keeps WebRTC/WSS responsive while OCR/ASR use CPU | live media would stall during AI | — | stdlib | bounded memory | WebRTC test runs with analysis active |
| **OpenCV 4.10.0.84, Pillow 13.0.0, imagehash 4.3.2** | sharpness, motion blur, exposure, pHash/SSIM novelty, enhancement, face blur | `services/image_processing/*`, `frame_selection/selector.py` | BGR frame → metrics/flags/enhanced image | fast CPU classics; no GPU | no frame selection/enhancement | CPU | Apache/MIT-CMU/BSD | faces blurred in stored frames (Haar detection, no recognition) | `test_image_processing.py`, vision eval |
| **EasyOCR 1.7.2** (Latin model, EN+FR) | read sign text with boxes/confidence | `services/ocr/engine.py` | image → text spans | best EN/FR accuracy we measured on CPU without admin installs (Tesseract needed a system install) | no sign reading | CPU (torch 2.14.1+cpu) | Apache-2.0 | local only | `test_ml_models.py`, CER 0.000 clean |
| **RT-DETR R18 `PekingU/rtdetr_r18vd_coco_o365` + OWL-ViT `google/owlvit-base-patch32`** (transformers 5.21.0) | objects (COCO) + open-vocabulary door/sign/stairs | `services/detection/engine.py` | image → labelled boxes | RT-DETR fast on CPU; OWL-ViT adds "door" (absent from COCO) | no objects/doors | CPU | Apache-2.0 | people only as "person" | door recall 21/21 (synthetic) |
| **faster-whisper 1.1.1 (CTranslate2 4.8.4), `Systran/faster-whisper-base`** | speech → text EN/FR | `services/speech/asr.py` | recorded question clip → transcript | open weights, int8 CPU, ~0.4 s/question; cloud STT costs money and leaves the laptop | no voice questions (text fallback stays) | CPU | MIT | only the intentional "Ask AI" clip, never call audio | ASR eval (80 clips), integrated E2E |
| **Web Speech API (speechSynthesis)** | speak answers on the phone | `apps/mobile-pwa/src/lib/speech.ts` | answer text → audio | free, offline-capable on most phones, no server cost; voices vary by device | answers only as text (still shown) | phone browser voices | built-in | on device | unit tests (scheduler); manual listening test required |
| **sentence-transformers 6.2.0: MiniLM multilingual, CLIP ViT-B/32 (+ multilingual text)** | semantic text & image search | `services/embeddings/*` | frame text/image → vectors | EN/FR in one space; separate CLIP space for images | search by meaning lost | CPU | Apache-2.0/MIT | local | Recall@3 1.00 |
| **PostgreSQL 17 + pgvector 0.8.0 (Docker `pgvector/pgvector:0.8.0-pg17`), psycopg 3.3.9, pgvector-python 0.5.1, SQLAlchemy 2.0.40 + Alembic 1.15.2** | the multimedia database: relational rows, JSONB, `timestamptz`, full-text (`tsvector`) + trigram OCR search, embedding vectors (cosine `<=>`) + migrations | `services/embeddings/vector_store.py`, `models/orm.py`, `alembic/`, `compose.yaml` (`db`) | metadata/vectors ↔ queries | one ACID store; erase/retention removes rows and vectors in one transaction; concurrent writers; $0, open source (ADR-013) | no memory | Docker Desktop (local), CI service container | PostgreSQL licence (both) | erase removes files+rows+vectors; bound to 127.0.0.1 | `test_vectors_streaming.py` (SQL ranking = NumPy, space isolation, transactional deletes) |
| **Optional VLM: SmolVLM-256M / SmolVLM2-2.2B / Qwen3-VL-2B** | free-form description | `services/vlm/adapter.py` | frames + evidence → text (verified) | evaluated; on CPU SmolVLM-256M was slow and mostly rejected by the verifier, so **default is the deterministic evidence-only answer** | none (default path) | GPU recommended | Apache-2.0 | verifier fail-closed | notebook 04 results |
| **imageio-ffmpeg 0.6.0 + hls.js 1.5.17** | legacy MediaRecorder→HLS path | `services/streaming/*`, `HlsPlayer.tsx` | WebM chunks → HLS | kept only as a **fallback** when WebRTC is unavailable (requirement: WebRTC primary) | fallback lost | — | GPL binary (not redistributed) / Apache | same auth | existing stream tests |

### Frontend, PWA, tooling
| tech (a) | (b) | (c) | (d) | (e) | (f) | (g) | (h) | (i) | (j) |
|---|---|---|---|---|---|---|---|---|---|
| **React 18.3.1, TypeScript 5.6.3, Vite 5.4.21** | UI components, strict types, dev server/bundler | `apps/*` | — | mature accessibility ecosystem, fast builds | — | Node 20+ | MIT | — | builds, tsc |
| **Tailwind 3.4.15 + design tokens (`packages/ui`)** | contrast-checked themes (light/dark/high contrast) | `packages/ui/src/tokens.css` | — | consistent tokens, no runtime CSS-in-JS | — | — | MIT | — | axe 0 violations |
| **Radix Dialog, React Router 7.18.4, TanStack Query 5.59.20, lucide-react 0.460.0** | accessible dialogs, routing, data fetching, icons | `apps/*` | — | accessible primitives instead of hand-rolled focus traps | — | — | MIT/ISC | — | unit + E2E |
| **PWA: vite-plugin-pwa 0.21.0, service worker, manifest** | installable app shell | `apps/mobile-pwa/vite.config.ts` | — | install to home screen; offline *shell only* (AI needs the laptop) | not installable | secure context | MIT | API never cached | manifest/SW served over HTTPS |
| **MediaDevices.getUserMedia** | camera/mic access with permission prompts | phone + dashboard RTC libs | device → MediaStreamTrack | the only browser API; constraints `facingMode: environment`, echoCancellation | — | secure context | built-in | only after user action; tracks stopped on stop/hangup | E2E track-release asserts |
| **Pytest 9.1.1, Vitest 2.1.9, Playwright 1.64.1, axe-core, Ruff 0.11.8, mypy 1.15.0, ESLint 9.39.5 + jsx-a11y, pip-audit 2.9.0** | tests, accessibility scans, lint/types, dependency advisories | `backend/tests`, `apps/*/src/**/*.test.tsx`, `apps/*/e2e`, CI | — | free and scriptable in CI | regressions undetected | — | MIT/Apache/MPL | secret-free CI | CI runs |
| **Git 2.55, GitHub (private repo), GitHub Actions** | version control, CI | `.github/workflows/*` | — | — | — | — | free tier | private repo; no media/keys committed | green runs |
| **Google Colab + Hugging Face Hub** | optional experiments / model downloads | `notebooks/`, `scripts/download_models.py` | — | free GPU when available; never the live backend | experiments only | browser | free tiers, not guaranteed | synthetic data only | notebooks executed locally |

## 4. How to explain this to the professor (one sentence per layer)
* **Capture & transport:** "The phone uses standard WebRTC — the same technology as video calls — so the camera
  reaches our server in real time with mandatory DTLS-SRTP encryption; the WebSocket only exchanges the setup
  messages."
* **Server media:** "aiortc lets our Python server be a real WebRTC endpoint, so it decodes the actual frames for
  OCR and memory and forwards the live view to the dashboard."
* **Human call:** "Audio is forwarded by the server only while a call the phone user accepted is active; the
  operator can never switch on the phone's microphone."
* **Security:** "TLS protects pages, API and signaling; DTLS-SRTP protects media; tokens and session checks decide
  who may watch or speak."
* **Certificates:** "We act like mkcert: a private local certificate authority signs the laptop's certificate, and
  the test phone trusts only that CA — no warnings, no public exposure."
* **AI & database:** unchanged pipeline — selected frames, OCR, objects, embeddings, PostgreSQL + pgvector, grounded answers.

## 5. Glossary (with project examples)
**Track** — one audio or video stream (the rear-camera track). **Transceiver** — a send/receive slot in a peer
connection (the phone's audio slot exists from the start but carries no microphone until a call is accepted).
**Renegotiation** — exchanging a new offer/answer; we avoid it for calls by pre-creating the audio slot and using
`replaceTrack`. **ICE restart** — re-checking network paths after a Wi-Fi change; implemented as a fresh offer.
**Placeholder frame** — dark frame the server sends the dashboard while the phone is offline. **Gating** — the
server's rule that audio is forwarded only in the `active` call state. **SAN** — the list of names/IPs a
certificate is valid for (must include the laptop IP the phone opens). **Root CA** — the certificate a device
trusts in order to trust certificates it signs.
