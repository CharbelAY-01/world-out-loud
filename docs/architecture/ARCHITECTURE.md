# Architecture

World Out Loud is a local-first proof of concept: one laptop (Windows, CPU only) runs a FastAPI server
that receives live video from a phone PWA, keeps a multimedia memory (PostgreSQL + pgvector, plus frame JPEGs on disk) and
answers spoken questions. A dashboard shows the live stream and the memory. No cloud service, GPU or paid
API is required. Diagrams below describe the code as implemented (file references in brackets).

## System context

```mermaid
flowchart LR
  user((Blind / low-vision user)) -- voice, camera --> phone[Mobile PWA<br/>apps/mobile-pwa]
  phone -- "WSS: MediaRecorder chunks<br/>(video only)" --> api
  phone -- "HTTPS: audio question, text, REST" --> api
  phone -- "speechSynthesis (on device)" --> user
  operator((Operator / evaluator)) --> dash[Web dashboard<br/>apps/dashboard]
  dash -- "HTTPS REST + WSS events" --> api
  dash -- "HLS (hls.js), signed URLs" --> api
  subgraph laptop[Laptop - local network only]
    api[FastAPI backend<br/>backend/app] --> ff[ffmpeg process<br/>per live session]
    api --> db[(PostgreSQL 17 + pgvector<br/>Docker container world-out-loud-db<br/>rows, full-text, trigram, vectors)]
    api --> media[(Frame JPEGs<br/>data/media)]
    api --> models[Open-weight models<br/>HF cache, CPU]
  end
  colab[Google Colab notebooks<br/>experiments only] -. "manual copy of results" .-> repo[(docs/qa/results)]
```

## Components

```mermaid
flowchart TB
  subgraph API[backend/app/api]
    auth[routes_auth<br/>login, pairing, devices]
    sess[routes_sessions<br/>sessions, HLS, frames, search, retention]
    qa[routes_questions<br/>transcribe, ask, history, feedback]
    sys[routes_system<br/>health, diagnostics, metrics,<br/>WS /events, WS /stream/ingest]
  end
  subgraph Streaming[services/streaming]
    mgr[StreamManager<br/>one ingest per session, epochs]
    pipe[StreamPipeline<br/>writer/reader/stderr threads]
  end
  subgraph Memory[workers + services]
    fp[FrameProcessor thread<br/>bounded drop-oldest queue]
    sel[FrameSelector<br/>sharp / new / informative]
    enh[enhance: gamma, CLAHE,<br/>NLM denoise, unsharp]
    ocr[EasyOCR en+fr]
    det[RT-DETR R18 + OWL-ViT]
    priv[face blur for stored frames<br/>Haar detection, no recognition]
    emb[MiniLM multilingual text<br/>CLIP image + multilingual text]
    vs[VectorStore: pgvector rows<br/>cosine search per space, in SQL]
    pro[ProactiveEngine<br/>opt-in, throttled]
  end
  subgraph Answer[services]
    parse[query_parser EN/FR<br/>intent, objects, time]
    ret[hybrid retrieve<br/>score fusion]
    comp[compose_evidence_answer<br/>deterministic, EN/FR]
    vlm[HfVlm optional<br/>SmolVLM / Qwen3-VL]
    safe[safety policy<br/>verifier, unsafe-claim block]
    asr[faster-whisper base int8]
  end
  sys --> mgr --> pipe
  pipe -- "JPEG @2 fps" --> fp
  fp --> sel --> enh --> ocr & det --> priv --> vs
  fp --> emb --> vs
  fp --> pro
  qa --> asr
  qa --> parse --> ret --> comp --> safe
  comp -. describe/general intents, if enabled .-> vlm --> safe
  ret --> vs
```

### Why these boundaries
* **Transport is separated from analysis.** ffmpeg runs as its own process fed by a writer thread from a
  bounded chunk queue; analysis runs in one worker thread with a bounded *drop-oldest* queue. Heavy CPU
  inference therefore never blocks the asyncio loop, the WebSocket, or HLS packaging
  ([pipeline.py](../../backend/app/services/streaming/pipeline.py),
  [frame_processor.py](../../backend/app/workers/frame_processor.py)).
* **One protocol from the professor's list: HLS.** The phone's `MediaRecorder` chunks travel over an
  authenticated WebSocket; the server packages them as HLS (1 s segments, 6-segment sliding window,
  `program_date_time`) for the dashboard. Uploading still images is *not* used as the live path
  (the `/frames` upload endpoint exists only for seeding/tests and is labelled as such).
* **One database for the whole memory (ADR-013).** PostgreSQL + pgvector holds frames, OCR, detections, Q&A
  *and* the embedding vectors; similarity search is SQL (`ORDER BY vector <=> :q`, filtered by embedding
  space and candidate frames), and deleting frames removes their vectors in the same transaction
  ([vector_store.py](../../backend/app/services/embeddings/vector_store.py), [DATA_MODEL.md](DATA_MODEL.md)).

## Main sequence: STREAM → REMEMBER → ASK → ANSWER

```mermaid
sequenceDiagram
  autonumber
  participant P as Phone PWA
  participant I as WS /stream/ingest
  participant F as ffmpeg
  participant W as FrameProcessor
  participant D as PostgreSQL+pgvector
  participant Q as /questions
  participant B as Dashboard
  P->>I: {token, session_id, mime} (first message)
  I-->>P: {"type":"ready","epoch":n}
  loop every ~500 ms
    P->>I: binary WebM/MP4 chunk
    I->>F: stdin (bounded queue, backpressure)
    F-->>B: HLS segments (via GET .../hls/{epoch}/index.m3u8?st=)
    F->>W: JPEG frame (2 fps)
    W->>W: select (blur/dark/novelty/text) → keep | refresh | reject
    W->>D: keep: OCR spans, detections, embeddings, JPEGs (faces blurred)
    W-->>B: event frame_stored / proactive_notice
  end
  P->>Q: POST /questions/transcribe (audio) → transcript (Whisper)
  P->>Q: POST /questions {text, language}
  Q->>D: parse intent + time scope, hybrid retrieval (top-3 evidence)
  Q->>Q: evidence-only answer (EN/FR) → safety filter (→ optional VLM + verifier)
  Q-->>P: answer + spoken_text (no ids/scores)
  P->>P: speechSynthesis(spoken_text, lang)
  Q-->>B: event answer (+ evidence frames, timings, reasons)
```

## Failure and recovery

```mermaid
flowchart TD
  A[Phone loses network] --> B[ingest WS closes] --> C[shielded cleanup thread:<br/>ffmpeg closed, session=interrupted,<br/>event stream_status] --> D[phone reconnects with<br/>exponential backoff ≤15 s]
  D --> E[new MediaRecorder + new epoch<br/>old HLS epoch removed] --> F[dashboard reloads playlist]
  G[Chunk queue full] --> H[wait ≤2 s, else close 1013<br/>phone reconnects]
  I[Analysis queue full] --> J[drop oldest frame, count 'dropped'<br/>live data beats stale data]
  K[Model fails to load] --> L[slot status=failed, reason visible in<br/>/models + dashboard; pipeline continues<br/>without that modality]
  M[ASR timeout/unavailable] --> N[504/503 with 'type your question' guidance]
  O[Crash during frame analysis or deletion] --> P[transaction rolled back: frame, OCR, objects<br/>and vectors are committed or removed together]
  U[Database restarted / unreachable] --> V[pool pre-ping reconnects; requests fail with 5xx<br/>until start-db.ps1 / compose brings it back]
  Q[Orphan media after crash] --> R[retention sweep cleanup_orphans]
  S[Corrupt/garbage video bytes] --> T[ffmpeg exits → WS closed 4422,<br/>server keeps serving]
```

## Deployment shapes
| shape | how | use |
|---|---|---|
| Dev | `scripts/dev_windows.ps1`: uvicorn :8000 + Vite :5173 (`/m/`) + Vite :5174 (`/dashboard/`) with proxies | development |
| LAN demo | `scripts/demo_setup.ps1`: builds both apps, self-signed cert for the laptop's LAN IP, uvicorn TLS on :8443 serving `/m/` and `/dashboard/` from one origin | phone demo (camera needs HTTPS) |
| Docker | `docker compose up -d --build`: `db` (PostgreSQL + pgvector) + `server` (CPU image) | one-command demo |
| CI | GitHub Actions, deterministic mode (no models), PostgreSQL + pgvector service, Chromium fake camera E2E | regression |
| Colab | notebooks/ (experiments only, no serving) | benchmarks, VLM experiments |

Every shape needs the PostgreSQL + pgvector database: `docker compose up -d db` (started automatically by the
Windows scripts via `scripts/windows/start-db.ps1`), the compose `db` service next to the server in Docker, or a
`services:` container in CI.

Future (documented only): object storage for JPEGs and HNSW vector indexes per embedding space; neither is
needed for the PoC.
