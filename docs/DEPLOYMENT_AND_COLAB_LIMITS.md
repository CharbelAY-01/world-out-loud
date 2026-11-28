# Deployment, cost and Colab limits

## Cost breakdown (mandatory stack = $0)
| component | what we use | cost | caveat |
|---|---|---|---|
| Server | the team's own laptop (Windows, CPU) | $0 | must stay on during the demo |
| Models | open weights from the Hugging Face Hub (Apache-2.0 / MIT), run locally | $0 | ~5–9 GB disk with optional VLMs; no HF token needed |
| ffmpeg | `imageio-ffmpeg` bundled static build | $0 | GPL build — fine for local use; see LICENSE_DECISION.md |
| Database / search | PostgreSQL 17 + pgvector in Docker (`docker compose up -d db`) | $0 | single machine; needs Docker Desktop (free for personal/education use) running |
| TTS | phone's built-in voices (Web Speech API) | $0 | voices differ by device; may be missing for French on some phones |
| Hosting / TLS | self-signed certificate on the LAN | $0 | one-time browser warning on the phone |
| CI | GitHub Actions (free minutes for private repos are limited) | $0 within quota | heavy ML job is manual-only |
| Colab | free tier, optional | $0 | GPU not guaranteed, sessions time out |
No credit card, paid API, paid tunnel or paid speech service is required at any point.

## Running the live demo (LAN)
1. Laptop and phone on the same Wi-Fi (a phone hotspot also works). Avoid networks with client isolation
   (many university/guest networks) — use a hotspot instead.
2. `powershell -ExecutionPolicy Bypass -File scripts\demo_setup.ps1 -Seed` → prints the phone URL
   `https://<laptop-ip>:8443/m/` and dashboard URL.
3. Windows Firewall: allow Python on **private** networks only.
4. Phone: open the URL, accept the certificate warning (your own laptop only), follow onboarding, pair with the
   code shown in the dashboard (Devices → Pair a phone; the QR code encodes the URL + code).
5. Nothing is exposed to the internet. A temporary tunnel is **not** used or needed; if a network makes LAN access
   impossible, prefer a phone hotspot over any tunnel.

Known device caveats (to be confirmed on real devices): iOS Safari records fragmented MP4 (H.264) — supported by
the server path but untested on a device; iOS requires a user tap before speech can play (the app speaks a
silent utterance on the first tap); some Android phones lack an offline French TTS voice (the app shows the
answer text and says so).

## Google Colab: what it is for and what it is not
* **Use it for:** model comparisons (OCR/detection, ASR sizes, SmolVLM/Qwen3-VL grounded-QA experiments), batch
  evaluation, benchmarks; export CSV/JSON/PNG and copy them manually into `docs/qa/results/colab/`.
* **Do not:** serve the API or app from Colab, open tunnels/public URLs, run keep-alive scripts, or rely on a GPU
  being available. The local app never calls Colab.
* Free-tier limits change without notice: GPU availability, session length (~hours, idle disconnects) and RAM
  are not guaranteed. Notebooks detect the runtime and fall back to CPU with smaller models.
* Data: only synthetic or consented data; Drive mounting is optional and off by default.

## Production-like hosting (future, not done)
Container image for the backend, PostgreSQL + pgvector, object storage for frames, a real certificate and
identity provider, TURN/WebRTC for lower latency, per-user encryption at rest. None of this is needed for the
course PoC and none is claimed.
