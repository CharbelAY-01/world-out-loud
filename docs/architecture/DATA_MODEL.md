# Multimedia database: data model

Relational metadata in SQLite ([orm.py](../../backend/app/models/orm.py), migration
[0001_initial_schema.py](../../backend/alembic/versions/0001_initial_schema.py)), images as JPEG files under
`data/media/<session_id>/<frame_id>_{orig|enh}.jpg`, vectors in FAISS (one index per modality + embedding
space) with the raw vectors also stored in `embeddings.vector`. All timestamps are stored as UTC.

```mermaid
erDiagram
  devices ||--o{ sessions : streams
  devices ||--o{ pairing_codes : "paired with"
  sessions ||--o{ frames : remembers
  sessions ||--o{ queries : asks
  sessions ||--o{ proactive_notices : "notifies"
  frames ||--o{ ocr_spans : "text read"
  frames ||--o{ detections : "objects seen"
  frames ||--o{ embeddings : "vectors (text, image)"
  queries ||--|| answers : "answered by"
  answers ||--o{ answer_evidence : cites
  frames |o--o{ answer_evidence : "evidence (SET NULL on delete)"
  answers ||--o{ feedback : rated
  sessions ||--o{ processing_jobs : logs

  devices { string id PK; string name; string token_hash; datetime last_seen_at; bool revoked }
  pairing_codes { string id PK; string code_hash; datetime expires_at; datetime used_at }
  admin_tokens { string id PK; string token_hash; datetime expires_at }
  sessions { string id PK; string device_id FK; string language; string status; datetime started_at; datetime consent_at; bool proactive_enabled; int stream_epoch; bool is_demo }
  frames { string id PK; string session_id FK; datetime captured_at; datetime last_seen_at; string source; float sharpness; float brightness; float contrast; float novelty; float text_score; string phash; json quality_flags; json enhancement_ops; string selection_reason; text text_content; text labels; int faces_blurred; json provenance }
  ocr_spans { int id PK; string frame_id FK; text text; text normalized; float confidence; json bbox; string language; string image_variant; string model }
  detections { int id PK; string frame_id FK; string label; float score; json bbox; string model }
  embeddings { int vector_id PK; string frame_id FK; string modality; string space; int dim; blob vector }
  queries { string id PK; string session_id FK; text text; text transcript_original; string language; string input_mode; float asr_ms }
  answers { string id PK; string query_id FK; text text; text spoken_text; string mode; string model; string intent; bool abstained; float confidence; json reasons; json timings }
  answer_evidence { int id PK; string answer_id FK; string frame_id FK; int rank; float score; json breakdown; datetime frame_time; text used_text }
  feedback { int id PK; string answer_id FK; int rating; string comment }
  proactive_notices { int id PK; string session_id FK; string frame_id FK; string kind; string key; text text; float confidence }
  processing_jobs { int id PK; string kind; string session_id FK; string status; text error; float duration_ms }
  app_settings { string key PK; json value }
  audit_log { int id PK; datetime ts; string actor; string action; string target; json detail }
```

## Indexes
`ix_frames_session_time (session_id, captured_at)` for timeline and temporal recall; FK indexes on all
child tables; `ocr_spans.normalized` and `detections.label` for keyword/object filters; unique
`(frame_id, modality, space)` on embeddings to prevent duplicate vectors; `queries.session_id`,
`processing_jobs.created_at`, `audit_log.ts`.

## What a frame row means
* `captured_at` — when the view was first kept; `last_seen_at` — refreshed whenever a near-duplicate of the
  same view is seen again (so "what's in front of me" knows the scene is still in view without storing
  duplicates).
* `selection_reason` — `first_view`, `novel_scene`, `new_text_candidate`, `new_text` (same layout, different
  OCR text), `sharper_text_view`, `on_demand` (current view analysed at question time).
* `quality_flags` — `blurry`, `motion_blur`, `dark`, `overexposed`, `low_contrast`; `enhancement_ops` lists the
  exact classical operations applied; `provenance` records model ids, which image variant OCR used and any
  detection post-processing.
* `text_content` / `labels` — normalised, searchable denormalisations of OCR spans / detection labels.

## Consistency rules
1. Deleting frames: collect paths + vector ids → delete rows (DB cascades) → commit → remove vectors from
   FAISS and files from disk ([retention/service.py](../../backend/app/services/retention/service.py)).
2. Vector spaces are never mixed: indices are keyed by `(modality, space)`; an index file whose metadata
   names a different space or dimension is ignored and rebuilt.
3. Startup reconciliation: for every `(modality, space)` in the DB, FAISS ids must equal DB vector ids,
   otherwise the index is rebuilt from stored vectors. `scripts/rebuild_vector_index.py` does the same on
   demand (`--reembed` recomputes text vectors with the active model).
4. Retention: a sweep every 5 min deletes frames whose `last_seen_at` is older than the retention window
   (default 24 h, editable in the dashboard), Q&A and notices older than the window, and ended sessions
   left empty; orphan JPEGs are removed.

## Migration path (future, not required)
The schema uses portable SQLAlchemy types (`UTCDateTime` maps to `timestamp`; JSON → `jsonb`), so moving
to PostgreSQL is `WOL_DATABASE_URL=postgresql+psycopg://...` + `alembic upgrade head`; media can move to
S3-compatible object storage behind `MediaStore`; FAISS can be replaced by pgvector using the stored vectors.
