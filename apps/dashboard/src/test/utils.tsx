import { QueryClient } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { AnswerOut, FrameDetail, FrameOut, MetricsOut, ModelsOut, SessionOut } from "@wol/shared-types";
import { vi } from "vitest";
import { App } from "../App";

export interface Call {
  method: string;
  url: URL;
  body: unknown;
}
type Reply = unknown | { __status: number; body?: unknown };
type Handler = (c: Call) => Reply | Promise<Reply>;

export const status = (code: number, body?: unknown) => ({ __status: code, body });

/** Stub fetch with "METHOD /path" handlers (query string ignored for matching). Returns the call log. */
export function mockApi(routes: Record<string, Handler | Reply>) {
  const calls: Call[] = [];
  const all = { ...defaultRoutes(), ...routes };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();
      let body: unknown = undefined;
      if (typeof init?.body === "string") body = JSON.parse(init.body);
      const call = { method, url, body };
      calls.push(call);
      const key = `${method} ${url.pathname}`;
      const h = all[key] ?? Object.entries(all).find(([k]) => k.endsWith("*") && key.startsWith(k.slice(0, -1)))?.[1];
      if (h === undefined) return new Response(JSON.stringify({ detail: `no mock for ${key}` }), { status: 404 });
      const r = typeof h === "function" ? await (h as Handler)(call) : h;
      if (r && typeof r === "object" && "__status" in (r as object)) {
        const s = r as { __status: number; body?: unknown };
        return new Response(s.body === undefined ? null : JSON.stringify(s.body), { status: s.__status, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify(r ?? null), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

export function renderApp(path: string, { loggedIn = true } = {}) {
  if (loggedIn) sessionStorage.setItem("wol.dashboard.token", "test-token");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
  return { qc, ...render(<App queryClient={qc} initialPath={path} />) };
}

const now = new Date().toISOString();

export function frame(over: Partial<FrameOut> = {}): FrameOut {
  return {
    id: "f1",
    session_id: "s1",
    captured_at: now,
    last_seen_at: now,
    source: "stream",
    width: 1280,
    height: 720,
    sharpness: 300,
    brightness: 150,
    contrast: 50,
    novelty: 0.4,
    text_score: 0.8,
    quality_flags: [],
    enhancement_ops: [],
    selection_reason: "new_text",
    text_content: "exit",
    labels: "door sign",
    label_list: ["door", "sign"],
    faces_blurred: 0,
    analysis_status: "done",
    analysis_ms: 1200,
    image_url: "/api/v1/frames/f1/image?variant=original&st=x",
    enhanced_url: null,
    ...over,
  };
}

export function frameDetail(over: Partial<FrameDetail> = {}): FrameDetail {
  return {
    ...frame(),
    enhancement_ops: ["clahe"],
    enhanced_url: "/api/v1/frames/f1/image?variant=enhanced&st=x",
    ocr_spans: [{ text: "EXIT", normalized: "exit", confidence: 0.97, bbox: [0.1, 0.1, 0.3, 0.2], language: "en", image_variant: "original", model: "easyocr" }],
    detections: [
      { label: "door", score: 0.81, bbox: [0.4, 0.3, 0.6, 0.9], model: "owlvit" },
      { label: "person", score: 0.7, bbox: [0.7, 0.3, 0.8, 0.9], model: "rtdetr" },
    ],
    provenance: { ocr: { model: "easyocr", variant: "original" } },
    ...over,
  };
}

export function session(over: Partial<SessionOut> = {}): SessionOut {
  return {
    id: "s1",
    device_id: "d1",
    language: "en",
    status: "ended",
    started_at: now,
    ended_at: now,
    consent_at: now,
    proactive_enabled: false,
    stream_mime: null,
    stream_epoch: 0,
    is_demo: false,
    label: "Corridor walk",
    frame_count: 4,
    question_count: 2,
    ...over,
  };
}

export function answer(over: Partial<AnswerOut> = {}): AnswerOut {
  return {
    id: "a1",
    query_id: "q1",
    session_id: "s1",
    question: "What does the sign say?",
    transcript_original: null,
    input_mode: "voice",
    language: "en",
    text: 'The sign says: "EXIT".',
    spoken_text: 'The sign says: "EXIT".',
    mode: "evidence",
    model: "deterministic-evidence-v1",
    intent: "read_text",
    abstained: false,
    confidence: 0.9,
    reasons: ["temporal:recent"],
    timings: { retrieval_ms: 20, total_ms: 25 },
    created_at: now,
    evidence: [{ frame_id: "f1", rank: 0, score: 0.8, breakdown: {}, frame_time: now, used_text: "exit", image_url: "/img" }],
    feedback: null,
    ...over,
  };
}

export const models: ModelsOut = {
  runtime: { device: "cpu", gpu_available: false, answer_mode: "evidence-only (deterministic)", vlm_ready: false, text_embedding_space: "x" },
  models: [],
  vector_indices: [],
};

export const emptyMetrics: MetricsOut = {
  frame_analysis_ms: [],
  answer_latency_ms: [],
  summary: { frame_analysis_p50: null, frame_analysis_p95: null, frames_n: 0, answer_p50: null, answer_p95: null, answers_n: 0, abstention_rate: null },
  feedback: {},
};

function defaultRoutes(): Record<string, Handler | Reply> {
  return {
    "GET /health": { status: "ok", version: "t", time: now },
    "GET /api/v1/models": models,
    "GET /api/v1/sessions": [session()],
    "GET /api/v1/devices": [],
    "GET /api/v1/devices/pair-requests": [],
    "GET /api/v1/diagnostics": { counts: { frames: 1, answers: 1 }, analysis: { stage: "idle", queue_depth: 0, queue_capacity: 6 }, ffmpeg: "ffmpeg", recent_errors: [], vector_consistency: [] },
    "GET /api/v1/frames": { items: [frame()], next_cursor: null, total: 1 },
    "GET /api/v1/questions": [],
    "GET /api/v1/metrics": emptyMetrics,
    "GET /api/v1/settings/retention": {
      retention_hours: 24,
      sweep_interval_s: 300,
      blur_faces_in_stored_frames: true,
      keep_original_frames: true,
      oldest_frame_at: null,
      next_purge_estimate: null,
    },
  };
}
