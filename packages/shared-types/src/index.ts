/**
 * Typed contract for the World Out Loud /api/v1 backend (mirrors backend/app/api/schemas.py).
 * Plus a tiny fetch/WebSocket client shared by the mobile PWA and the dashboard.
 */

export type Language = "en" | "fr";
export const SUPPORTED_LANGUAGES: Language[] = ["en", "fr"];

export interface TokenOut {
  token: string;
  role: "admin" | "device";
  expires_at?: string | null;
  device_id?: string | null;
}
export interface MeOut {
  role: "admin" | "device";
  device_id?: string | null;
}
export interface PairingCodeOut {
  code: string;
  expires_at: string;
}
/** A phone asking to be paired without typing; the helper approves it on the dashboard. */
export interface PairRequestOut {
  id: string;
  name: string;
  created_at: string;
  expires_at: string;
  /** 3-digit confirmation number the phone says out loud. */
  number: string;
  status: "pending" | "approved" | "denied";
}
export interface DeviceOut {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string | null;
  revoked: boolean;
  user_agent: string | null;
  live_session_id: string | null;
}
export type SessionStatus = "created" | "live" | "interrupted" | "ended";
export interface SessionOut {
  id: string;
  device_id: string | null;
  language: Language;
  status: SessionStatus;
  started_at: string;
  ended_at: string | null;
  consent_at: string | null;
  proactive_enabled: boolean;
  stream_mime: string | null;
  stream_epoch: number;
  is_demo: boolean;
  label: string | null;
  frame_count: number;
  question_count: number;
}
export interface SessionCreate {
  language: Language;
  proactive_enabled: boolean;
  consent: boolean;
  label?: string | null;
}
export interface SessionPatch {
  language?: Language;
  proactive_enabled?: boolean;
  label?: string;
}
export interface OcrSpan {
  text: string;
  normalized: string;
  confidence: number | null;
  bbox: [number, number, number, number]; // normalised 0..1 [x0,y0,x1,y1]
  language: string | null;
  image_variant: "original" | "enhanced";
  model: string;
}
export interface DetectionOut {
  label: string;
  score: number;
  bbox: [number, number, number, number];
  model: string;
}
export interface FrameOut {
  id: string;
  session_id: string;
  captured_at: string;
  last_seen_at: string;
  source: "stream" | "upload" | "seed" | "on_demand";
  width: number;
  height: number;
  sharpness: number;
  brightness: number;
  contrast: number;
  novelty: number;
  text_score: number;
  quality_flags: string[]; // blurry | dark | overexposed | low_contrast
  enhancement_ops: string[];
  selection_reason: string; // first_view | novel_scene | new_text_candidate | new_text | sharper_text_view | on_demand
  text_content: string;
  labels: string; // space separated (ambiguous for multi-word labels; prefer label_list)
  label_list: string[];
  faces_blurred: number;
  analysis_status: "pending" | "done" | "failed";
  analysis_ms: number | null;
  image_url: string | null; // relative URL with signed media token
  enhanced_url: string | null;
}
export interface FrameDetail extends FrameOut {
  ocr_spans: OcrSpan[];
  detections: DetectionOut[];
  provenance: Record<string, unknown>;
}
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
  total: number | null;
}
export interface SearchIn {
  query: string;
  language: Language;
  session_id?: string | null;
  limit?: number;
}
export interface SearchHit {
  frame: FrameOut;
  score: number;
  breakdown: Record<string, number>;
  age_s: number;
}
export interface SearchOut {
  intent: string;
  temporal: string;
  objects: string[];
  keywords: string[];
  hits: SearchHit[];
  timings: Record<string, number>;
}
export interface QuestionIn {
  session_id: string;
  text: string;
  language: Language;
  input_mode: "voice" | "text";
  transcript_original?: string | null;
  asr_ms?: number | null;
  asr_model?: string | null;
}
export interface EvidenceOut {
  frame_id: string | null;
  rank: number;
  score: number;
  breakdown: Record<string, number>;
  frame_time: string | null;
  used_text: string | null;
  image_url: string | null;
}
export type AnswerMode = "evidence" | "vlm" | "refusal";
export interface AnswerOut {
  id: string;
  query_id: string;
  session_id: string;
  question: string;
  transcript_original: string | null;
  input_mode: "voice" | "text";
  language: Language;
  text: string;
  spoken_text: string;
  mode: AnswerMode;
  model: string;
  intent: string;
  abstained: boolean;
  confidence: number;
  reasons: string[];
  timings: Record<string, number>;
  created_at: string;
  evidence: EvidenceOut[];
  feedback: number | null;
}
export interface TranscriptOut {
  text: string;
  language: string;
  language_probability: number | null;
  duration_s: number;
  asr_ms: number;
  model: string;
}
export interface NoticeOut {
  id: number;
  session_id: string;
  frame_id: string | null;
  created_at: string;
  kind: string;
  text: string;
  language: Language;
  confidence: number;
}
export interface RetentionOut {
  retention_hours: number;
  sweep_interval_s: number;
  blur_faces_in_stored_frames: boolean;
  keep_original_frames: boolean;
  oldest_frame_at: string | null;
  next_purge_estimate: string | null;
}
export interface DeletionOut {
  frames: number;
  vectors: number;
  files: number;
  queries: number;
  sessions: number;
}
export interface RtcStatus {
  transport: "webrtc";
  phone: { connected: boolean; connection: string | null; video_live: boolean; mic_muted: boolean | null } | null;
  operators: number;
  call: CallSnapshot | null;
  video_frames_in?: number;
  frames_sampled?: number;
  startup_s?: number | null;
  viewer_video?: { forwarded: number; placeholder: number; dropped: number }[];
}
export interface CallSnapshot {
  state: "idle" | "ringing" | "active";
  initiator: "phone" | "operator" | null;
  holder: string | null;
  duration_s: number | null;
  last_end_reason: string | null;
}
export interface StreamStatus {
  live: boolean;
  transport?: "webrtc" | "hls-fallback";
  rtc?: RtcStatus;
  session_status: SessionStatus;
  epoch?: number;
  mime?: string;
  playlist_ready?: boolean;
  playlist_url?: string;
  connected_for_s?: number;
  heartbeat_age_s?: number;
  clock_offset_ms?: number | null;
  ingest_lag_ms?: number | null;
  reconnects?: number;
  pipeline?: Record<string, number | null>;
  ffmpeg_errors?: string[];
  analysis: {
    sampled: number;
    kept: number;
    refreshed: number;
    rejected: Record<string, number>;
    dropped: number;
    failed: number;
    last_analysis_ms: number | null;
    avg_analysis_ms: number | null;
  };
  analysis_stage: string;
  analysis_queue: number;
}
export interface ModelInfo {
  name: string;
  model_id: string;
  license: string;
  status: "disabled" | "not_loaded" | "loading" | "ready" | "failed";
  error: string | null;
  device: string;
  load_seconds: number | null;
  calls: number;
  avg_ms: number | null;
}
export interface ModelsOut {
  runtime: {
    device: string;
    gpu_available: boolean;
    answer_mode: string;
    vlm_ready: boolean;
    text_embedding_space: string;
  };
  models: ModelInfo[];
  vector_indices: { modality: string; space: string; dim: number; count: number }[];
}
export interface MetricsOut {
  frame_analysis_ms: { t: string; ms: number; reason: string }[];
  answer_latency_ms: { t: string; ms: number; mode: string; abstained: boolean }[];
  summary: Record<string, number | null>;
  feedback: Record<string, number>;
}

/** Live events pushed on /api/v1/events (WebSocket). */
export type LiveEvent =
  | { type: "hello"; role: string }
  | { type: "pong"; t: number; server_ms: number }
  | { type: "stream_status"; ts: string; session_id: string; live: boolean; status: string; epoch?: number; reason?: string; transport?: "webrtc" | "hls" }
  | ({ type: "call_state"; ts: string; session_id: string } & CallSnapshot)
  | {
      type: "frame_stored";
      ts: string;
      session_id: string;
      frame_id: string;
      captured_at: string;
      reason: string;
      labels: string[];
      text: string;
      analysis_ms: number;
      flags: string[];
      enhanced: boolean;
    }
  | { type: "frame_rejected"; ts: string; session_id: string; reason: string }
  | { type: "frame_deleted"; ts: string; session_id: string; frame_id: string }
  | { type: "question"; ts: string; session_id: string; query_id: string; text: string; language: Language }
  | { type: "answer_stage"; ts: string; session_id: string; query_id: string; stage: string }
  | { type: "answer"; ts: string; session_id: string; query_id: string; answer_id: string; text: string; mode: string; abstained: boolean; total_ms: number }
  | { type: "proactive_notice"; ts: string; session_id: string; kind: string; text: string; confidence: number; frame_id: string; language: Language }
  | { type: "session_updated"; ts: string; session_id: string; language: Language; proactive_enabled: boolean }
  | { type: "session_erased"; ts: string; session_id: string }
  | { type: "retention_purge"; ts: string; frames: number; sessions: number };

// ------------------------------------------------------------------ client

export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: string,
  ) {
    super(detail);
  }
}

export interface ApiClientOptions {
  /** Base URL of the backend, "" for same origin (dev servers proxy /api). */
  baseUrl?: string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
  timeoutMs?: number;
}

export function createApiClient(opts: ApiClientOptions) {
  const base = opts.baseUrl ?? "";

  async function request<T>(method: string, path: string, body?: unknown, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
    const headers: Record<string, string> = {};
    const token = opts.getToken();
    if (token) headers["Authorization"] = `Bearer ${token}`;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), init?.timeoutMs ?? opts.timeoutMs ?? 30000);
    let res: Response;
    try {
      res = await fetch(base + path, { method, headers, body: payload, signal: init?.signal ?? ctrl.signal });
    } catch (e) {
      throw new ApiError(0, (e as Error).name === "AbortError" ? "request timed out" : "network unavailable");
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) opts.onUnauthorized?.();
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const j = await res.json();
        detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(res.status, detail);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  const qs = (params: Record<string, string | number | undefined | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : "";
  };

  return {
    base,
    request,
    health: () => request<{ status: string; version: string; time: string }>("GET", "/health"),
    login: (password: string) => request<TokenOut>("POST", "/api/v1/auth/login", { password }),
    logout: () => request<void>("POST", "/api/v1/auth/logout"),
    me: () => request<MeOut>("GET", "/api/v1/auth/me"),
    createPairingCode: () => request<PairingCodeOut>("POST", "/api/v1/devices/pairing-codes"),
    pair: (code: string, name: string) => request<TokenOut>("POST", "/api/v1/devices/pair", { code, name }),
    pairRequests: () => request<PairRequestOut[]>("GET", "/api/v1/devices/pair-requests"),
    approvePairRequest: (id: string) =>
      request<void>("POST", `/api/v1/devices/pair-requests/${encodeURIComponent(id)}/approve`),
    denyPairRequest: (id: string) => request<void>("POST", `/api/v1/devices/pair-requests/${encodeURIComponent(id)}/deny`),
    devices: () => request<DeviceOut[]>("GET", "/api/v1/devices"),
    unpairSelf: () => request<void>("DELETE", "/api/v1/devices/me"),
    revokeDevice: (id: string) => request<void>("DELETE", `/api/v1/devices/${id}`),
    createSession: (b: SessionCreate) => request<SessionOut>("POST", "/api/v1/sessions", b),
    sessions: (limit = 50) => request<SessionOut[]>("GET", `/api/v1/sessions${qs({ limit })}`),
    session: (id: string) => request<SessionOut>("GET", `/api/v1/sessions/${id}`),
    patchSession: (id: string, b: SessionPatch) => request<SessionOut>("PATCH", `/api/v1/sessions/${id}`, b),
    endSession: (id: string) => request<SessionOut>("POST", `/api/v1/sessions/${id}/end`),
    eraseSession: (id: string) => request<DeletionOut>("DELETE", `/api/v1/sessions/${id}`),
    streamStatus: (id: string) => request<StreamStatus>("GET", `/api/v1/sessions/${id}/stream`),
    frames: (p: {
      session_id?: string;
      start?: string;
      end?: string;
      label?: string;
      text?: string;
      q?: string; // free text over OCR text + object labels (PostgreSQL full-text + trigram)
      min_sharpness?: number;
      cursor?: string | null;
      limit?: number;
    }) => request<Page<FrameOut>>("GET", `/api/v1/frames${qs(p)}`),
    frame: (id: string) => request<FrameDetail>("GET", `/api/v1/frames/${id}`),
    deleteFrame: (id: string) => request<DeletionOut>("DELETE", `/api/v1/frames/${id}`),
    uploadFrame: (sessionId: string, file: Blob) => {
      const fd = new FormData();
      fd.append("file", file, "frame.jpg");
      return request<Record<string, unknown>>("POST", `/api/v1/sessions/${sessionId}/frames`, fd, { timeoutMs: 120000 });
    },
    notices: (sessionId: string, limit = 50) =>
      request<NoticeOut[]>("GET", `/api/v1/sessions/${sessionId}/notices${qs({ limit })}`),
    search: (b: SearchIn) => request<SearchOut>("POST", "/api/v1/search", b),
    transcribe: (audio: Blob, language: Language) => {
      const fd = new FormData();
      const ext = audio.type.includes("mp4") ? "m4a" : audio.type.includes("ogg") ? "ogg" : "webm";
      fd.append("audio", audio, `question.${ext}`);
      fd.append("language", language);
      return request<TranscriptOut>("POST", "/api/v1/questions/transcribe", fd, { timeoutMs: 60000 });
    },
    ask: (b: QuestionIn) => request<AnswerOut>("POST", "/api/v1/questions", b, { timeoutMs: 130000 }),
    history: (sessionId?: string, limit = 50) =>
      request<AnswerOut[]>("GET", `/api/v1/questions${qs({ session_id: sessionId, limit })}`),
    feedback: (answerId: string, rating: -1 | 0 | 1, comment?: string) =>
      request<{ ok: boolean }>("POST", `/api/v1/answers/${answerId}/feedback`, { rating, comment }),
    retention: () => request<RetentionOut>("GET", "/api/v1/settings/retention"),
    setRetention: (hours: number) => request<RetentionOut>("PUT", "/api/v1/settings/retention", { retention_hours: hours }),
    purgeNow: () => request<DeletionOut>("POST", "/api/v1/retention/purge"),
    models: () => request<ModelsOut>("GET", "/api/v1/models"),
    diagnostics: () => request<Record<string, unknown>>("GET", "/api/v1/diagnostics"),
    metrics: () => request<MetricsOut>("GET", "/api/v1/metrics"),
    mediaToken: (sessionId?: string) =>
      request<{ token: string; expires_in: number }>("GET", `/api/v1/media-token${qs({ session_id: sessionId })}`),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Build a ws:// or wss:// URL for a backend path. */
export function wsUrl(path: string, baseUrl = ""): string {
  if (baseUrl) return baseUrl.replace(/^http/, "ws") + path;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${path}`;
}

/**
 * Subscribe to live events with automatic reconnect (exponential backoff, capped at 15 s).
 * The token is sent as the first message, never in the URL.
 */
export function connectEvents(opts: {
  baseUrl?: string;
  getToken: () => string | null;
  onEvent: (e: LiveEvent) => void;
  onState?: (s: "connecting" | "open" | "closed") => void;
  watchSessionId?: () => string | null;
}): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    if (stopped) return;
    opts.onState?.("connecting");
    ws = new WebSocket(wsUrl("/api/v1/events", opts.baseUrl));
    ws.onopen = () => {
      attempt = 0;
      ws?.send(JSON.stringify({ token: opts.getToken() }));
      const sid = opts.watchSessionId?.();
      if (sid) ws?.send(JSON.stringify({ type: "watch", session_id: sid }));
      opts.onState?.("open");
    };
    ws.onmessage = (m) => {
      try {
        opts.onEvent(JSON.parse(m.data as string) as LiveEvent);
      } catch {
        /* ignore malformed event */
      }
    };
    ws.onclose = () => {
      opts.onState?.("closed");
      if (stopped) return;
      const delay = Math.min(15000, 500 * 2 ** attempt++);
      timer = setTimeout(open, delay);
    };
  };
  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}
