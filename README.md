# World Out Loud — an AI that describes the world out loud

University proof of concept for *Multimedia Database and Image Processing* (Université Antonine, Fall 2026–2027).
A phone camera streams live video to a laptop over **WebRTC**; the server keeps the **useful** frames (sharp, new,
informative), reads signs (OCR), spots objects and stores everything in a multimedia database. The user asks
out loud — *"What does that sign say?"*, *"What was written on the door I just passed?"* — and hears a short,
evidence-based answer in **English or French**. A web dashboard shows the live stream, the memory timeline and
every question with the frames that justify the answer. A sighted helper at the dashboard can also **talk with the
user** (two-way WebRTC audio) — only after the user accepts.

> **Safety:** this is a helper, **not** a replacement for a white cane, guide dog or mobility training. It never
> says that anything is "safe", it says *"I'm not sure"* when evidence is weak, and it does not recognise faces.

| Phone (PWA) — real answer from the integrated test | Dashboard — stored frame with OCR + detection evidence |
|---|---|
| <img src="apps/mobile-pwa/e2e-integrated/results/en-answer.png" width="260" alt="Phone live screen answering: The sign says EXIT"> | <img src="apps/dashboard/e2e/screenshots/desktop-1440-04-frame-drawer.png" width="560" alt="Dashboard frame drawer with ROOM 204 OCR box and door detection"> |

Screenshots come from automated runs with Chromium's synthetic camera and synthetic scenes (no real people or places).

## What works (verified in this environment)
* **STREAM** — phone `getUserMedia` → **WebRTC** (aiortc server peer, DTLS-SRTP) → frames sampled at 2 fps for
  analysis + relayed live to the dashboard (measured with Chromium fake devices: phone live 0.9 s, dashboard ≈ 1.5 s,
  14–15 fps). Signaling over authenticated **WSS** (`/api/v1/rtc/signal`). The older MediaRecorder → ffmpeg → HLS
  path remains as a fallback.
* **TALK** — consented two-way call between the phone and the dashboard: call / accept / decline / mute / hang up;
  the phone microphone turns on only after the user accepts; no call audio is recorded.
* **BLIND-FIRST PHONE UX** — Start assistance, Ask AI (tap to start, tap to send), Speak to a person, Repeat last
  answer, Pause/Stop, accessible incoming-call dialog, spoken status (can be turned off for screen readers).
  See [docs/ux/BLIND_USER_JOURNEY.md](docs/ux/BLIND_USER_JOURNEY.md).
* **NATIVE ANDROID APP (Flutter)** — installable `dist/WorldOutLoud.apk` built by
  `scripts\windows\build-android.ps1`; same server and protocol; trusts the laptop through the bundled public CA
  (no certificate install on the phone). **Voice-only for blind users:** no reading, no typing, no button to
  find. First launch: the phone *says* a 3-digit number and the helper approves it on the dashboard (banner on
  every page; the 6-digit code stays as a fallback); then language, consent and obstacle warnings are asked and
  answered by voice; assistance then **starts by itself** every time the app opens (*"Ready. Ask me anything."*).
  Voice commands EN/FR include pause (still listens, only for *resume*), resume, stop assistance, switch
  language, speak slower/faster, erase my session (with a spoken yes/no), status, where am I. The phone finds the
  laptop again when its IP changes (saved → built-in → its own Wi-Fi /24, CA-verified `/health`). **Honest
  limits:** Android's permission dialogs need one tap (TalkBack double-tap or someone nearby); while paused, speech
  clips still go to the laptop to recognise *resume*; WebRTC fails when the phone itself is the hotspot.
  **Opt-in obstacle cue** (vibration + "Careful, something may be close ahead", never "safe").
  Installed once on a Samsung (Android 16); full real-phone test pending; iOS prepared, not built (needs a Mac) —
  see [docs/setup/ANDROID_APP_SETUP.md](docs/setup/ANDROID_APP_SETUP.md).
* **TRUSTED HTTPS on the LAN** — local development CA + SAN certificate (no browser warning once the CA is
  installed on the test phone); see [docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md](docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md).
* **REMEMBER** — frame selection (blur incl. motion blur, darkness, pHash+SSIM novelty, text likelihood, OCR
  new-text check), classical enhancement (bonus), EasyOCR EN/FR, RT-DETR + OWL-ViT objects (incl. doors),
  multilingual text + CLIP image embeddings, all in one **PostgreSQL 17 + pgvector** multimedia database (rows,
  JSONB, full-text + trigram OCR search, vectors, `timestamptz`), faces blurred in stored frames.
* **ASK** — push-to-talk or typed questions; local Whisper (faster-whisper base, CPU).
* **ANSWER** — hybrid retrieval (time scope + OCR keywords + objects + semantic text/image + recency + quality),
  grounded answer (deterministic evidence-only by default; optional VLM behind a fail-closed verifier),
  spoken by the phone in EN/FR. Proactive "door-like object may be visible" notices (bonus, opt-in).
* Measured on synthetic data: retrieval Recall@3 = 1.00, MRR 0.93; answers 27/27 correct, abstentions 15/15,
  refusals 9/9, **0/51 fabricated or unsafe claims**; EN ASR WER 0.00 (clean). Details: [docs/qa/METRICS.md](docs/qa/METRICS.md).

**Not yet verified:** a real phone (Android/iOS) end to end (WebRTC, call audio, CA trust), TalkBack/VoiceOver,
real signs/voices, user feedback — see [docs/qa/POST_UPGRADE_ACCEPTANCE_REPORT.md](docs/qa/POST_UPGRADE_ACCEPTANCE_REPORT.md)
and [docs/qa/ACCEPTANCE_REPORT.md](docs/qa/ACCEPTANCE_REPORT.md). The project is therefore *not* QA-signed-off yet.

## Architecture
```mermaid
flowchart LR
  P[Phone PWA] -- "WebRTC video (+ call audio)" --> B[FastAPI + aiortc hub]
  P -- "WSS signaling · HTTPS question" --> B
  B -- "WebRTC video (+ call audio)" --> D[Dashboard]
  D -- "WebRTC operator mic (call only)" --> B
  B -- "frames 2 fps" --> W[Frame worker: select → enhance → OCR → detect → blur faces → embed]
  W --> S[(PostgreSQL + pgvector · frame JPEGs)]
  B -- "retrieve → grounded answer → safety" --> P
  P -- "speechSynthesis" --> U((User))
```
More: [architecture](docs/architecture/ARCHITECTURE.md) · [data model / ERD](docs/architecture/DATA_MODEL.md) ·
[AI pipeline, thresholds, prompts](docs/architecture/AI_PIPELINE.md) · [OpenAPI](docs/architecture/openapi.json) ·
[decisions](docs/ADR.md) · [design system](docs/ux/DESIGN_SYSTEM.md) · [UX spec](docs/ux/UX_SPEC.md) ·
[accessibility](docs/ux/ACCESSIBILITY.md) · **[why each technology](docs/architecture/WHY_EACH_TECHNOLOGY.md)** ·
[WebRTC/TLS decisions](docs/architecture/DECISIONS.md)

## Stack
Backend: Python 3.11, FastAPI, aiortc 1.15 (WebRTC), Pydantic v2, SQLAlchemy 2 + Alembic, PostgreSQL 17 + pgvector
(psycopg 3, Docker), OpenCV, imagehash, ffmpeg
(bundled `imageio-ffmpeg`), EasyOCR, transformers (RT-DETR, OWL-ViT, SmolVLM/Qwen3-VL optional),
sentence-transformers, faster-whisper. Frontend: React 18, TypeScript (strict), Vite 5, Tailwind 3, TanStack
Query, React Router, Radix, hls.js, vite-plugin-pwa. Tests: pytest, Vitest + Testing Library, Playwright + axe,
Ruff, mypy, ESLint (jsx-a11y). Everything is free/open source; **no paid service is needed**.

| runtime matrix | status |
|---|---|
| Windows 11, CPU only (8 threads, 32 GB) | ✅ verified (development machine) |
| Ubuntu CI runner, no models (deterministic doubles) | ✅ configured; core-only env verified locally (114/114) |
| Google Colab CPU / free GPU | notebooks provided; see [notebooks/README.md](notebooks/README.md) |
| Android Chrome / iOS Safari (real phone) | ⏳ manual test required |

## Setup (Windows, PowerShell)
Prerequisites (free): Python 3.11 (or [uv](https://docs.astral.sh/uv/)), Node.js 20+, Git, Docker Desktop (runs the
PostgreSQL + pgvector database). No GPU.
```powershell
git clone <your-private-repo-url> world-out-loud; cd world-out-loud
powershell -ExecutionPolicy Bypass -File scripts\bootstrap_windows.ps1      # venv, CPU torch, npm, .env, database, models (~3-6 GB)
```
`-CoreOnly` skips ML packages (deterministic fallbacks only); `-WithVlm` also fetches SmolVLM-256M.
The admin password is written to `.env` (`WOL_ADMIN_PASSWORD`, gitignored).

**Database.** `scripts\windows\start-db.ps1` (= `docker compose up -d db` + wait until healthy) starts
PostgreSQL 17 + pgvector in the container `world-out-loud-db`, published on `127.0.0.1:15432` only (volume
`world-out-loud_wol-pg`). Every start/check script below calls it. The server creates/upgrades the schema
(Alembic) on start. URL: `WOL_DATABASE_URL` (default `postgresql+psycopg://wol:wol@127.0.0.1:15432/wol`;
password `WOL_DB_PASSWORD`, see `.env.example`). Tests use the database `wol_test` on the same server
(`WOL_TEST_DATABASE_URL`, created automatically). Stop it with `docker compose stop db`.

### Run for development
```powershell
powershell -ExecutionPolicy Bypass -File scripts\dev_windows.ps1 -Seed
```
* API + docs: http://127.0.0.1:8000/docs · health: http://127.0.0.1:8000/health
* Phone app (desktop browser): http://localhost:5173/m/ · Dashboard: http://localhost:5174/dashboard/
`-Seed` adds a clearly-labelled synthetic demo session (never shown as live). Stop with Ctrl+C in each window.

### Run the live phone demo (trusted LAN HTTPS + WebRTC, one origin, no GPU)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1          # once: local CA + SAN cert for your LAN IP
powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1 -Seed   # builds both apps, TLS on :8443 (CPU models)
powershell -ExecutionPolicy Bypass -File scripts\windows\check-https.ps1          # 12 HTTPS checks + firewall TCP/UDP rules
```
`start-secure.ps1` prints `https://<laptop-ip>:8443/m/` (phone) and `/dashboard/`. Install **only the public** CA
certificate (`certs\share\WorldOutLoud-LocalDevCA.crt`) on the test phone — never `rootCA-key.pem` — and never click
through a certificate warning. Allow Python (TCP 8443 **and UDP** for WebRTC) on the private network. Dashboard →
*Devices & Sessions* → **Pair a phone** shows a 6-digit code (QR optional). Web phone app: language → consent →
type the code → **Start assistance** → **Ask AI** / **Speak to a person**; on the dashboard *Live* → **Call user**.
Android app: open it — it says a number; press **Approve** on the dashboard banner showing the same number; then
answer its spoken questions (full journey: [docs/ux/BLIND_USER_JOURNEY.md](docs/ux/BLIND_USER_JOURNEY.md)).
Step-by-step (Android / iPhone trust, firewall, troubleshooting, cleanup):
[docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md](docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md).

### Docker (optional)
`docker compose up -d --build`, then `https://localhost:8443/dashboard/`. Two containers: `world-out-loud-db`
(PostgreSQL + pgvector) and one CPU container with the server, dashboard, mobile web app and models; the GPU vision model stays on Windows, and the native Android app's WebRTC
video needs the native run. Details: [docs/setup/DOCKER.md](docs/setup/DOCKER.md).

## Tests and metrics
```powershell
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1             # lint, types, all unit/integration tests, builds
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1 -WithMl     # + real-model tests
backend\.venv\Scripts\python scripts\evaluate.py all                        # metrics -> docs/qa/results/
```
E2E instructions (mobile, dashboard, integrated real-model voice test): [docs/qa/TEST_PLAN.md](docs/qa/TEST_PLAN.md).
Latest results: backend 122 + 8 real-model tests, mobile 58, dashboard 30 unit tests, mobile/dashboard/integrated
Playwright suites passing, axe 0 violations — see [METRICS](docs/qa/METRICS.md) and
[BUG_LOG](docs/qa/BUG_LOG.md) (24 bugs found by testing and fixed).

## Colab notebooks (optional experiments)
`notebooks/00…06` — environment check, model smoke tests, OCR/detection benchmark, embedding/search ablations,
VLM grounded-QA experiments (SmolVLM / Qwen3-VL on a free GPU if available), multilingual ASR, export. They never
serve the app; results are copied back manually. See [notebooks/README.md](notebooks/README.md).

## Privacy and data retention
Consent is required before a session; only video is streamed (no ambient audio); only selected frames are
stored, with faces blurred; data is kept **24 h by default** (editable in the dashboard, swept every 5 min);
*Erase my session* deletes media files, database rows and their embedding vectors (one database transaction, tested). All processing
is local; nothing is sent to third parties; no telemetry. Test only with people who agree. No real images,
recordings or tokens are committed.

## Models and licences
RT-DETR R18 (Apache-2.0), OWL-ViT B/32 (Apache-2.0), EasyOCR (Apache-2.0), paraphrase-multilingual-MiniLM-L12-v2
(Apache-2.0), CLIP ViT-B/32 (MIT) + multilingual text tower (Apache-2.0), faster-whisper base/small (MIT),
SmolVLM / SmolVLM2 / Qwen3-VL (Apache-2.0, optional). Repository licence: pending — see
[LICENSE_DECISION.md](LICENSE_DECISION.md).

## Limitations (honest list)
* Real-phone streaming, real-world OCR/detection accuracy and real-voice ASR are **not yet measured**.
* Default answers are evidence-only (OCR + object labels): they cannot describe colours, layouts or actions; the
  optional VLM is slow on CPU (see notebooks for measured numbers).
* French ASR is weaker than English on our synthetic voices (base WER 0.21 vs 0.00 clean; small 0.13).
* Object detection misses things; "not seen" is reported as "I'm not sure … that doesn't mean there isn't one".
* Dashboard delay ≈ 1.5 s over WebRTC on localhost (≈ 2 s on the HLS fallback); not measured on a real phone/Wi-Fi.
  Not suitable for anything time-critical — and it is not a navigation aid.
* No STUN/TURN by default: phone and laptop must reach each other on the LAN (no internet relay). Streaming stops
  when the phone screen locks or the browser goes to the background.
* Single laptop, single admin; not production hosting.

## Repository layout
```
apps/mobile-flutter  native phone app (Flutter, Android)   apps/mobile-pwa    accessible web phone app (fallback)
apps/dashboard       operator dashboard
packages/ui          design tokens + primitives           packages/shared-types  typed API client
backend/app          FastAPI app (api, auth, core, database, models, services/*, workers)
backend/alembic      migrations                            backend/tests      pytest suites
datasets/            synthetic scene + speech fixture generators     notebooks/  Colab series
scripts/             bootstrap/dev/demo/checks, seed, evaluate, cleanup, rebuild index, certs
docs/                architecture, ux, qa, presentation, traceability, ADRs, status
```

## Team
See [docs/TEAM_RESPONSIBILITIES.md](docs/TEAM_RESPONSIBILITIES.md) (to be filled by the team with real contributions).
Presentation, demo script and expected questions: [docs/presentation/](docs/presentation/).
