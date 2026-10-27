# Architecture decision records

Each entry: context → decision → consequences. Status of all: accepted (2026-10).

**ADR-001 — Monorepo, Python backend + TypeScript frontends.** npm workspaces (`apps/*`, `packages/*`; pnpm was
not installed and npm workspaces suffice) and a single `backend/` Python project (pyproject with `ml` and `dev`
extras). Shared design tokens and the typed API client live in `packages/`. CI can install the backend without
ML extras.

**ADR-002 — Streaming protocol: HLS, with MediaRecorder chunks over an authenticated WebSocket as uplink.**
WebRTC needs STUN/TURN and an SFU/codec stack on the server; RTSP is not available in browsers. Browsers can
record (`MediaRecorder`, WebM on Android Chrome, fragmented MP4 on iOS Safari) and send chunks; ffmpeg
(bundled via `imageio-ffmpeg`, no admin install) re-encodes to H.264 HLS (1 s segments) and simultaneously
emits 2 fps JPEG samples for analysis. Consequences: ~2 s dashboard delay (measured), video only (we deliberately
do not stream ambient audio), each reconnect starts a new HLS *epoch* because a new recorder needs a fresh
container header. iOS Safari's fragmented-MP4 path is implemented but **not yet tested on a device**.

**ADR-003 — SQLite + files + FAISS, SQLite as the source of truth for vectors.** Zero-cost, local, transactional.
Vectors are stored in the DB so FAISS indices can be rebuilt/reconciled after crashes; separate indices per
`(modality, embedding space)` so incompatible vectors are never compared. Exact (flat inner-product) search is
fast enough at PoC scale (thousands of frames). PostgreSQL/pgvector is a documented future path only.

**ADR-004 — Default answers are deterministic and evidence-only; the VLM is optional and fail-closed.**
On a CPU-only laptop a 2 B VLM takes tens of seconds per answer and can hallucinate. The proposal's core promise
is *honest* answers, so the default composer answers only from OCR spans/detections with explicit uncertainty;
the VLM adapter (SmolVLM / Qwen3-VL) can be enabled and its output must pass a verifier, otherwise the
evidence answer is used. Deviation from "a VLM writes the answer" is documented in the traceability matrix.

**ADR-005 — Models.** EasyOCR (Latin, EN+FR) over Tesseract (not installable without admin here) and PaddleOCR
(heavier dependency stack); RT-DETR R18 for fast COCO objects plus OWL-ViT for classes COCO lacks (door, sign,
stairs) — measured door recall 21/21 on synthetic scenes; MiniLM multilingual for EN/FR text in one space; CLIP
B/32 with its multilingual text tower for image search; faster-whisper **base** by default (measured: 3× faster than small, identical on English;
small is better on French and is one setting away). All Apache-2.0/MIT.

**ADR-006 — Frame selection uses pHash OR thumbnail SSIM, plus an OCR-based text-change check.** Measured:
pHash alone kept 7 frames of one blank wall; SSIM alone misses exposure changes; neither detects "ROOM 204" vs
"SALLE B12". Motion blur needs a separate anisotropy detector (Laplacian variance stays high).

**ADR-007 — Windows OpenMP coexistence.** faiss-cpu wheels ship LLVM libomp and torch ships Intel libiomp5md;
using both aborts with OMP Error #15. Decision: on Windows set `KMP_DUPLICATE_LIB_OK=TRUE` at package import and
run FAISS single-threaded (`omp_set_num_threads(1)`), so only torch runs OpenMP parallel regions. Verified by
`test_faiss_matches_numpy_bruteforce` (exact agreement with NumPy after torch ran). Linux/macOS unaffected.

**ADR-008 — Auth model.** Single local admin (password from `.env`, scrypt-hashed in memory) → bearer token
(SHA-256 stored); phones pair via 6-digit one-time codes (5 min) → device tokens; devices see only their own
sessions; media (`<img>`, HLS) uses short-lived HMAC-signed URL tokens scoped to a session; WebSocket tokens are
sent as the first message, never in URLs. Bearer headers (no cookies) make CSRF inapplicable; CORS restricted
to the dev origins. Open streams are re-authorised every 10 s.

**ADR-009 — Privacy defaults.** Consent required to create a session; no audio streaming; frames stored only
when selected; faces blurred in *stored* images (Haar detection, no recognition — analysis uses the in-memory
frame); retention 24 h by default, editable, swept every 5 min; Erase My Session deletes files, rows and vectors;
no telemetry; models run locally (no third-party uploads).

**ADR-010 — One HTTPS origin for the phone demo.** Browsers require a secure context for camera/microphone. The
demo serves both built apps from FastAPI with a self-signed certificate for the laptop's LAN IP
(`scripts/demo_setup.ps1`). No public tunnel is used by default; if a tunnel is ever needed it must be temporary,
access-restricted and never presented as hosting.

**ADR-011 — Colab is for experiments only.** Notebooks run evaluations/VLM comparisons and export files; the
live app never depends on Colab (Colab's rules disallow using it as an app backend, and free GPUs are not
guaranteed).

**ADR-012 — Synthetic, licence-free test data.** Rendered scenes with ground truth, generated WebM walks and
TTS speech fixtures, so tests and metrics are reproducible without collecting images or voices of people.
Real-world validation is a separate, consent-based manual step.
