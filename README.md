# World Out Loud — an AI that describes the world out loud

[![CI](https://github.com/CharbelAY-01/world-out-loud/actions/workflows/ci.yml/badge.svg)](https://github.com/CharbelAY-01/world-out-loud/actions/workflows/ci.yml)

University proof of concept for *Multimedia Database and Image Processing* (Université Antonine, Fall 2026/2027).
A phone camera streams live video to a laptop. The user asks questions out loud in English or French and hears a
short answer based only on what the camera saw. The laptop also remembers recent frames, so "What was written on
the door I just passed?" works. A web dashboard shows the live stream, the stored frames and every answer with its
evidence.

> **Safety:** this is a helper, not a replacement for a white cane, guide dog or mobility training. It never says
> that anything is "safe", it says "I'm not sure" when the evidence is weak, and it does not recognise faces.

The full report (requirements, design, database, AI, tests, demo, team) is in
**[docs/PROJECT_REPORT.md](docs/PROJECT_REPORT.md)**.

## Key features
- **Stream:** WebRTC live video from the phone to the laptop (aiortc), relayed to the dashboard; HLS fallback for
  the web client.
- **Remember:** only sharp, new and informative frames are kept (Laplacian variance, exposure, pHash + SSIM
  novelty, text likelihood). Dark or blurred frames are enhanced (gamma, CLAHE, denoise, unsharp) and the original
  is kept. EasyOCR (EN/FR) reads text, RT-DETR + OWL-ViT find objects, and faces are blurred (detection only).
- **Multimedia database:** PostgreSQL 17 + pgvector holds frames, OCR, objects, timestamps (`timestamptz`), JSONB
  metadata, full-text (`tsvector`) and trigram indexes, and the embedding vectors, in one transactional store.
- **Ask:** a voice-operated Android app (Flutter) with on-phone voice detection and EN/FR voice commands;
  faster-whisper transcribes questions on the laptop.
- **Answer:** hybrid retrieval (time + text + objects + meaning), then Qwen3-VL-8B (llama.cpp, Vulkan, Intel Arc
  iGPU) or a deterministic evidence-only composer. A verifier, abstention rules and a safety filter check every
  answer. The phone speaks the answer.
- **Helper:** pairing by helper approval (the phone speaks a 3-digit number), and consent-gated two-way calls.
- **Bonus:** opt-in proactive notices and an opt-in obstacle cue ("Careful, something may be close ahead.").
- **Privacy:** local only, $0, 24 h retention by default, "Erase my session" removes media, rows and vectors.

## Quick start

### Docker (any network)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\start-docker.ps1   # after joining a Wi-Fi or hotspot
```
One command: it renews the certificate when the laptop is on a new network, opens the firewall once, starts the
GPU model if installed, then the database (pgvector/pgvector:0.8.0-pg17) and the server. Open
`https://localhost:8443/dashboard/` (admin password: `WOL_ADMIN_PASSWORD` in `.env`). The phone app finds the
laptop by itself, live video and calls included (WebRTC on UDP 40000-40019). Details: `docs/setup/DOCKER.md`.

### Native Windows
Prerequisites: Python 3.11, Node.js 20+, Docker Desktop (for the database), Git. No paid service.
```powershell
powershell -ExecutionPolicy Bypass -File scripts\bootstrap_windows.ps1        # once: venv, CPU torch, npm, .env, models
powershell -ExecutionPolicy Bypass -File scripts\windows\setup-https.ps1      # once per laptop address
powershell -ExecutionPolicy Bypass -File scripts\windows\start-vlm-gpu.ps1    # optional: Qwen3-VL-8B on the GPU
powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1     # starts the database, builds, HTTPS :8443
```
Without the GPU model, answers use the evidence-only mode (OCR + objects). Dashboard:
`https://<laptop-ip>:8443/dashboard/`; web phone client: `https://<laptop-ip>:8443/m/`.

## Phone app (Android)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\build-android.ps1 -Server https://<laptop-ip>:8443 -Install
```
This builds `dist\WorldOutLoud.apk` with the laptop's public CA certificate inside (the CA private key is never
copied) and installs it over USB. Open the app. It speaks a number; press **Approve** on the dashboard banner that
shows the same number. Then answer its spoken questions (language, consent, obstacle warnings). Assistance starts
by itself, so you just ask. Say "help" to hear the commands.

Known limits: Android's permission dialog needs one tap; WebRTC fails when the test phone itself is the hotspot
(use another hotspot or a router); iOS is not built.

## Tests
```powershell
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1                    # lint, types, backend, frontend, builds
powershell -ExecutionPolicy Bypass -File scripts\run_checks.ps1 -WithMl -WithE2E   # + real models + Playwright E2E
cd apps\mobile-flutter; flutter analyze; flutter test                              # Android app
backend\.venv\Scripts\python scripts\evaluate.py all                               # quality metrics
```
Results and metrics: [docs/PROJECT_REPORT.md, section 10](docs/PROJECT_REPORT.md#10-test-results).

## Documentation
- [docs/PROJECT_REPORT.md](docs/PROJECT_REPORT.md): the complete project report
- [docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md](docs/setup/WINDOWS_HTTPS_PHONE_SETUP.md): HTTPS, firewall, phone trust
- [docs/setup/ANDROID_APP_SETUP.md](docs/setup/ANDROID_APP_SETUP.md): Android toolchain, build, install
- [docs/setup/GPU_VLM_SETUP.md](docs/setup/GPU_VLM_SETUP.md): llama.cpp + Qwen3-VL on the integrated GPU
- [docs/setup/DOCKER.md](docs/setup/DOCKER.md): containers, volumes, limits
- [docs/presentation/WorldOutLoud-Presentation.pptx](docs/presentation/WorldOutLoud-Presentation.pptx): presentation
- [notebooks/README.md](notebooks/README.md): evaluation notebooks (CPU or Colab; they never serve the app)

## Licence
Not chosen yet; the repository is private until the course's ownership rules are confirmed. See
[LICENSE_DECISION.md](LICENSE_DECISION.md).

## Team
Charbel Abou Younes (Mobile App & Streaming, AI Assistant) and Mohammad Hassouna (Images & Multimedia Database,
Web Dashboard). Integration, testing and documentation were shared.
