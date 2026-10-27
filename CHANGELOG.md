# Changelog

## [Unreleased] — 0.1.0-poc (not tagged: real-phone acceptance pending)
### Added
- FastAPI backend: devices/pairing, sessions, WebSocket video ingest → ffmpeg → HLS + 2 fps frame sampling.
- Frame selection (sharpness, motion blur, exposure, pHash+SSIM novelty, MSER text likelihood, OCR new-text check).
- Classical enhancement (gamma, CLAHE, NLM, unsharp) with best-of OCR; face blurring of stored frames.
- EasyOCR (EN/FR), RT-DETR + OWL-ViT detection, MiniLM + CLIP embeddings, FAISS indices with DB-backed rebuild.
- EN/FR question parsing, hybrid retrieval with score fusion, deterministic evidence-only answers, optional VLM with verifier.
- Safety policy (no "safe" claims, identity/emotion refusals, prompt-injection handling), proactive notices (opt-in).
- Retention sweep, Erase My Session, audit log, signed media URLs, rate limits.
- Mobile PWA (accessible, EN/FR) and dashboard; Playwright E2E incl. integrated real-model voice test.
- Evaluation harness and metrics; Colab notebook series; Windows scripts; CI.
