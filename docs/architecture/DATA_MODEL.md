# Multimedia database: data model

One **PostgreSQL 17 + pgvector** database holds the whole multimedia memory
([orm.py](../../backend/app/models/orm.py), migration
[0001_initial_schema.py](../../backend/alembic/versions/0001_initial_schema.py)): relational metadata, JSONB
metadata, `timestamptz` times, a generated full-text document over the OCR text and object labels, trigram
indexes for fuzzy OCR matching, and the embedding vectors themselves (pgvector `vector` column). Only the
image bytes stay outside, as JPEG files under `data/media/<session_id>/<frame_id>_{orig|enh}.jpg`.

Runs in Docker (`docker compose up -d db`, image `pgvector/pgvector:0.8.0-pg17`, container
`world-out-loud-db`, volume `wol-pg`, published on `127.0.0.1:15432` only). Extensions: `vector`, `pg_trgm`
(created by the migration). Driver: psycopg 3 (`postgresql+psycopg://`).

```mermaid
erDiagram
  devices ||--o{ sessions : streams
  devices ||--o{ pairing_codes : "paired with"
  sessions ||--o{ frames : remembers
  sessions ||--o{ queries : asks
  sessions ||--o{ proactive_notices : "notifies"
  frames ||--o{ ocr_spans : "text read"
  frames ||--o{ detections : "objects seen"
  frames ||--o{ embeddings : "vectors (text, image), ON DELETE CASCADE"
  queries ||--|| answers : "answered by"
  answers ||--o{ answer_evidence : cites
  frames |o--o{ answer_evidence : "evidence (SET NULL on delete)"
  answers ||--o{ feedback : rated
  sessions ||--o{ processing_jobs : logs

  devices { varchar id PK; varchar name; varchar token_hash; timestamptz last_seen_at; bool revoked }
  pairing_codes { varchar id PK; varchar code_hash; timestamptz expires_at; timestamptz used_at }
  admin_tokens { varchar id PK; varchar token_hash; timestamptz expires_at }
  sessions { varchar id PK; varchar device_id FK; varchar language; varchar status; timestamptz started_at; timestamptz consent_at; bool proactive_enabled; int stream_epoch; bool is_demo }
  frames { varchar id PK; varchar session_id FK; timestamptz captured_at; timestamptz last_seen_at; varchar source; float sharpness; float brightness; float contrast; float novelty; float text_score; varchar phash; jsonb quality_flags; jsonb enhancement_ops; varchar selection_reason; text text_content; text labels; tsvector search_tsv "generated, stored"; int faces_blurred; jsonb provenance }
  ocr_spans { int id PK; varchar frame_id FK; text text; text normalized; float confidence; jsonb bbox; varchar language; varchar image_variant; varchar model }
  detections { int id PK; varchar frame_id FK; varchar label; float score; jsonb bbox; varchar model }
  embeddings { int vector_id PK; varchar frame_id FK; varchar modality; varchar space; int dim; vector vector; timestamptz created_at }
  queries { varchar id PK; varchar session_id FK; text text; text transcript_original; varchar language; varchar input_mode; float asr_ms }
  answers { varchar id PK; varchar query_id FK; text text; text spoken_text; varchar mode; varchar model; varchar intent; bool abstained; float confidence; jsonb reasons; jsonb timings }
  answer_evidence { int id PK; varchar answer_id FK; varchar frame_id FK; int rank; float score; jsonb breakdown; timestamptz frame_time; text used_text }
  feedback { int id PK; varchar answer_id FK; int rating; varchar comment }
  proactive_notices { int id PK; varchar session_id FK; varchar frame_id FK; varchar kind; varchar key; text text; float confidence }
  processing_jobs { int id PK; varchar kind; varchar session_id FK; varchar status; text error; float duration_ms }
  app_settings { varchar key PK; jsonb value }
  audit_log { int id PK; timestamptz ts; varchar actor; varchar action; varchar target; jsonb detail }
```

## Indexes
| index | type | serves |
|---|---|---|
| `ix_frames_session_time (session_id, captured_at)` | btree | timeline, temporal recall ("the sign I passed a minute ago") |
| `ix_frames_last_seen_at` | btree | retrieval time window, retention purge |
| `ix_frames_search_tsv (search_tsv)` | GIN | full-text search over OCR text + labels (`GET /api/v1/frames?q=`) |
| `ix_frames_text_trgm (text_content gin_trgm_ops)` | GIN (pg_trgm) | substring (`LIKE`) and fuzzy OCR matching (`%>` word similarity) (`GET /api/v1/frames?text=`) |
| `ix_detections_label`, `ix_ocr_spans_normalized` | btree | object / keyword filters |
| `ix_embeddings_space (modality, space, dim)`, `ix_embeddings_frame_id` | btree | vector search filter, cascade deletes |
| unique `(frame_id, modality, space)` on embeddings | btree | one vector per frame and space |
| FK indexes on child tables; `queries.session_id`, `processing_jobs.created_at`, `audit_log.ts` | btree | |

`search_tsv` is `GENERATED ALWAYS AS (to_tsvector('simple', coalesce(text_content,'') || ' ' ||
coalesce(labels,''))) STORED`. The `simple` configuration is deliberate: the text is English *and* French OCR
output, so language-specific stemming would be wrong for half of it.

The answer pipeline's retrieval keeps its Python fuzzy keyword matching (tuned EN/FR synonyms and thresholds that
the answer-quality tests and metrics were measured with); full-text and trigram search are used by the dashboard
frame search.

## Vector search (pgvector)
* `embeddings.vector` is a pgvector `vector` **without a fixed dimension**, because the text space (MiniLM,
  384-d; hashing fallback 256-d) and the image space (CLIP, 512-d) differ. Every query filters on
  `modality`, `space` and `dim`, so vectors of different spaces are never compared.
* A search is one statement over the candidate frames chosen by the time/session filter
  ([vector_store.py](../../backend/app/services/embeddings/vector_store.py)):
  `SELECT frame_id, vector <=> :q FROM embeddings WHERE modality = :m AND space = :s AND dim = :d AND frame_id IN
  (:candidates) ORDER BY vector <=> :q LIMIT 2000`.
* Vectors are L2-normalised, so `similarity = 1 - cosine_distance` equals their inner product; the retrieval
  fusion clamps text similarity to 0..1 and rescales CLIP similarity `(s - 0.12) / 0.2` as before. A zero
  vector (no direction) scores 0.
* Exact (sequential) search: under the retention policy the store holds at most a few thousand vectors per
  space. Scale-up path: an HNSW partial expression index per space, e.g.
  `CREATE INDEX ON embeddings USING hnsw ((vector::vector(384)) vector_cosine_ops) WHERE space = '<model id>'`,
  with the same cast in the query (ADR-013). Not created today: exact search is fast enough and its results are
  exact, which keeps the retrieval metrics reproducible.

## What a frame row means
* `captured_at` — when the view was first kept; `last_seen_at` — refreshed whenever a near-duplicate of the
  same view is seen again (so "what's in front of me" knows the scene is still in view without storing
  duplicates).
* `selection_reason` — `first_view`, `novel_scene`, `new_text_candidate`, `new_text` (same layout, different
  OCR text), `sharper_text_view`, `on_demand` (current view analysed at question time).
* `quality_flags` — `blurry`, `motion_blur`, `dark`, `overexposed`, `low_contrast`; `enhancement_ops` lists the
  exact classical operations applied; `provenance` records model ids, which image variant OCR used and any
  detection post-processing.
* `text_content` / `labels` — normalised, searchable denormalisations of OCR spans / detection labels; the
  database derives `search_tsv` from them.

## Consistency rules
1. A frame and its embeddings are written in the same transaction (`AIServices.index_frame` stages the vector
   rows in the caller's session); if analysis fails, neither is committed.
2. Deleting frames (single frame, Erase My Session, retention purge): the frame rows are deleted in one
   transaction and the FK cascade removes their OCR spans, detections and **vectors** in that same
   transaction; the JPEG files are removed after the commit
   ([retention/service.py](../../backend/app/services/retention/service.py)). Erase My Session deletes frames,
   vectors, Q&A, notices and the session row in one commit. There is no derived index to reconcile; if file
   removal is interrupted, the retention sweep's `cleanup_orphans` deletes the leftover files.
3. `GET /api/v1/diagnostics` reports, per embedding space, the row count and how many rows hold a vector of the
   declared dimension (`vector_dims(vector) = dim`). `scripts/rebuild_vector_index.py` prints the same check;
   `--reembed` recomputes all text vectors with the active model in one transaction.
4. Retention: a sweep every 5 min deletes frames whose `last_seen_at` is older than the retention window
   (default 24 h, editable in the dashboard), Q&A and notices older than the window, and ended sessions left
   empty; orphan JPEGs are removed.
5. Times: `timestamptz` columns; the application rejects naive datetimes on write and always returns
   timezone-aware UTC, whatever the connection's time zone.

## Future options (not required)
Media in S3-compatible object storage behind `MediaStore`; HNSW indexes per embedding space once a space holds
hundreds of thousands of vectors; partitioning `frames` by time if the retention window grows a lot.
