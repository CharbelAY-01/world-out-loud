# Changelog

## [Unreleased] — 0.1.0-poc (not tagged: real-phone acceptance pending)
### Changed
- The multimedia database is now PostgreSQL 17 + pgvector (Docker service `db`, `127.0.0.1:15432`) instead of
  SQLite + FAISS index files: JSONB, `timestamptz`, generated full-text `tsvector` + trigram OCR search, vectors in
  SQL; erase/retention delete rows and vectors in one transaction (ADR-013). `faiss-cpu` removed.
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
