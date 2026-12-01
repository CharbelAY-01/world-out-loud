# Running World Out Loud in Docker

Two containers: `world-out-loud-db` (PostgreSQL 17 + pgvector, the multimedia database) and `world-out-loud`,
which runs the server, the operator dashboard (`/dashboard/`) and the mobile web app (`/m/`), with the AI models
on the CPU (OCR, object detection, depth, speech recognition, search). The server waits until the database is
healthy and creates/upgrades the schema on start. Everything stays on this computer; no paid service is used.
The native Android app connects to it, live video and voice calls included, on any Wi-Fi or hotspot.

## Start (one command, on any network)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\start-docker.ps1          # after joining a network
powershell -ExecutionPolicy Bypass -File scripts\windows\start-docker.ps1 -Build   # after a code change
```
Run it again whenever the laptop joins another network. It:
1. finds the laptop's current address(es);
2. renews the server certificate if an address is new: same local CA, so the installed phone app keeps
   trusting it; the last few networks stay covered, so going back to one needs no renewal;
3. adds a Windows firewall rule once (TCP 8443, UDP 40000-40019; Windows asks to confirm);
4. starts the GPU vision model in its own window if it is installed and not running (`-NoVlm` to skip);
5. runs `docker compose up -d` and waits until the server answers.

Then open the phone app: it finds the laptop by itself (it scans the local network for this server's
certificate). The phone must be on the same network as the laptop. A phone that is itself the hotspot for the
laptop is a known limit of WebRTC (it only offers its mobile-data address); use another phone's hotspot or a Wi-Fi.

Other commands:
```powershell
docker compose logs -f server    # wait for "Application startup complete"
docker compose up -d db          # database only (for the native Windows server and the tests)
docker compose stop server       # stop the server, keep the database running
docker compose down              # stop (database, frames and models are kept in volumes)
docker compose down -v           # stop AND delete the database, remembered frames and downloaded models
```
In Docker Desktop the app appears as **world-out-loud** (Containers tab). Open `https://localhost:8443/dashboard/`
on the laptop. The admin password comes from `.env` (`WOL_ADMIN_PASSWORD`); without `.env` a random one is
generated in the data volume: `docker compose exec server cat /data/ADMIN_PASSWORD.txt`.

## How live video reaches a container
WebRTC sends video and call audio over UDP, directly between the phone and the server. Inside Docker the server
only knows its private container address and would pick random ports, which the phone cannot reach. Two settings
fix this (`compose.yaml`, code in `backend/app/services/webrtc/nat.py`):

| Setting | Effect |
|---|---|
| `WOL_RTC_UDP_PORTS=40000-40019` | the server binds its WebRTC sockets only in this range; compose publishes the same ports on the laptop |
| (automatic) laptop address | in its answer the server replaces the container address by the address the phone used to reach it (the IP in the HTTPS request), so no per-network setting is needed |
| `WOL_RTC_ADVERTISE_IP` (optional) | forces one address instead, e.g. behind a reverse proxy |

20 ports allow 20 simultaneous connections (one phone + its helpers per session). The native run leaves
`WOL_RTC_UDP_PORTS` empty and is unaffected.

## What runs where
| Part | In the container | Notes |
|---|---|---|
| Server API, dashboard, mobile web app | yes | port 8443, HTTPS with the mounted certificate |
| Live video and calls, native Android app (WebRTC) | yes | UDP 40000-40019, see above |
| OCR, detection, depth, Whisper, embeddings | yes, CPU | downloaded once into the `wol-models` volume, kept when the container is recreated |
| GPU vision model (Qwen3-VL, llama.cpp) | no, Windows host | started by `start-docker.ps1` (or `scripts\windows\start-vlm-gpu.ps1`); the container calls `http://host.docker.internal:8090`. Without it, answers use the evidence-only mode |
| Database (PostgreSQL 17 + pgvector) | yes, `db` service | `wol-pg` volume; published on `127.0.0.1:15432` only, so a native Windows server can share it; password `WOL_DB_PASSWORD` (`.env`, default `wol`, applied when the volume is first created) |
| Remembered frames (JPEGs), HLS segments | yes | `wol-data` volume; retention and "Erase my session" work as usual |

## Security
- No secret is baked into the image: `.env` is read at start, and the server certificate and key are mounted
  read-only, file by file. The local CA private key (`certs/ca/rootCA-key.pem`) is never mounted or copied
  (`.dockerignore` excludes `certs/` and every `*.pem`); certificates are issued on the laptop by the launcher.
- The container runs as a non-root user (uid 10001).
- The firewall rule opens only TCP 8443 and UDP 40000-40019; the database port stays on `127.0.0.1`.
