# Running World Out Loud in Docker

Two containers: `world-out-loud-db` (PostgreSQL 17 + pgvector, the multimedia database) and `world-out-loud`,
which runs the server, the operator dashboard (`/dashboard/`) and the mobile web app (`/m/`), with the AI models
on the CPU (OCR, object detection, depth, speech recognition, search). The server waits until the database is
healthy and creates/upgrades the schema on start. Everything stays on this
computer; no paid service is used. The native Windows run (`scripts/windows/start-secure.ps1`) is unchanged
and remains the reference setup for live phone demos.

## Start / stop
```powershell
# once, if not done yet: HTTPS certificate for this laptop (phones need HTTPS for camera and microphone)
powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1

docker compose up -d --build     # first start downloads the AI models into the wol-models volume
docker compose logs -f server    # wait for "Application startup complete"
docker compose up -d db          # database only (for the native Windows server and the tests)
docker compose down              # stop (database, frames and models are kept in volumes)
docker compose down -v           # stop AND delete the database, remembered frames and downloaded models
```
In Docker Desktop the app appears as **world-out-loud** (Containers tab): after the first `up`, it can be
started and stopped from there (`docker compose stop` keeps the container; `down` removes it).
Open `https://localhost:8443/dashboard/` (or `https://<laptop LAN IP>:8443/` from the phone). The admin
password comes from `.env` (`WOL_ADMIN_PASSWORD`); without `.env` a random one is generated in the data
volume: `docker compose exec server cat /data/ADMIN_PASSWORD.txt`.

## What runs where
| Part | In the container | Notes |
|---|---|---|
| Server API, dashboard, mobile web app | yes | port 8443, HTTPS when the certificate is mounted |
| OCR, detection, depth, Whisper, embeddings | yes, CPU | downloaded once into the `wol-models` volume (Hugging Face cache and EasyOCR models), kept when the container is recreated |
| GPU vision model (Qwen3-VL, llama.cpp) | no, Windows host | start `scripts\windows\start-vlm-gpu.ps1`; the container calls `http://host.docker.internal:8090`. Without it, answers use the evidence-only mode |
| Database (PostgreSQL 17 + pgvector) | yes, `db` service | `wol-pg` volume; published on `127.0.0.1:15432` only so a native Windows server can share it; password `WOL_DB_PASSWORD` (`.env`, default `wol`, applied when the volume is first created) |
| Remembered frames (JPEGs), HLS segments | yes | `wol-data` volume; retention and "Erase my session" work as usual (rows and vectors in one database transaction, then the files) |
| Live video, mobile web app | yes | the HTTP streaming fallback works through the published port |
| Live video, native Android app (WebRTC) | limited | see below |

## Security
- No secret is baked into the image: `.env` is read at start, the server certificate and key are mounted
  read-only file by file. The local CA private key (`certs/ca/rootCA-key.pem`) is never mounted or copied
  (`.dockerignore` excludes `certs/` and every `*.pem`).
- The container runs as a non-root user (uid 10001).

## Known limitation: WebRTC from the phone into Docker Desktop
WebRTC sends the video peer-to-peer over UDP. Inside Docker Desktop the server only knows its internal
container address, which the phone cannot reach, so the native Android app's live video (and the voice call)
may not connect to the containerised server. Use the native Windows run for live phone demos, or add a TURN
relay in future (needs TURN credentials in the server, dashboard and both phone apps).
Real-phone test of the Docker setup: MANUAL TEST REQUIRED.
