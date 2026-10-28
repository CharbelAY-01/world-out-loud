/**
 * ASK phase state machine: idle -> listening -> transcribing -> (review) -> retrieving -> answering -> speaking -> done.
 * Pure reducer so every transition (including errors and cancellation) is unit-tested.
 */
import type { AnswerOut } from "@wol/shared-types";

export type AskPhase =
  | "idle"
  | "listening"
  | "transcribing"
  | "review" // transcript shown for correction (auto-submit off)
  | "retrieving" // finding evidence
  | "answering"
  | "speaking"
  | "done"
  | "error";

export type AskErrorKind =
  | "mic-denied"
  | "mic-unavailable"
  | "empty-audio"
  | "asr-unavailable"
  | "timeout"
  | "network"
  | "session-ended"
  | "empty-question"
  | "busy"
  | "ai-unavailable"
  | "server";

export interface AskState {
  phase: AskPhase;
  transcript: string;
  inputMode: "voice" | "text";
  transcriptOriginal: string | null;
  asrMs: number | null;
  asrModel: string | null;
  answer: AnswerOut | null;
  error: AskErrorKind | null;
  errorDetail: string | null;
  /** incremented on every new question so late responses from cancelled requests are ignored */
  requestId: number;
}

export const initialAsk: AskState = {
  phase: "idle",
  transcript: "",
  inputMode: "text",
  transcriptOriginal: null,
  asrMs: null,
  asrModel: null,
  answer: null,
  error: null,
  errorDetail: null,
  requestId: 0,
};

export type AskAction =
  | { type: "LISTEN" }
  | { type: "STOP_LISTENING" }
  | { type: "TRANSCRIBED"; text: string; asrMs: number; model: string; autoSubmit: boolean }
  | { type: "EDIT"; text: string }
  | { type: "SUBMIT"; text: string; inputMode: "voice" | "text" }
  | { type: "STAGE"; stage: string; requestId: number }
  | { type: "ANSWER"; answer: AnswerOut; canSpeak: boolean; requestId: number }
  | { type: "SPEECH_START" }
  | { type: "SPEECH_END" }
  | { type: "ERROR"; kind: AskErrorKind; detail?: string; requestId?: number }
  | { type: "CANCEL" }
  | { type: "RESET" };

/** Phases during which a new recording must not start. */
export const BUSY_PHASES: AskPhase[] = ["transcribing", "retrieving", "answering"];

export function askReducer(s: AskState, a: AskAction): AskState {
  switch (a.type) {
    case "LISTEN":
      if (BUSY_PHASES.includes(s.phase)) return s;
      return { ...initialAsk, requestId: s.requestId + 1, phase: "listening", inputMode: "voice", answer: s.answer };
    case "STOP_LISTENING":
      return s.phase === "listening" ? { ...s, phase: "transcribing" } : s;
    case "TRANSCRIBED": {
      if (s.phase !== "transcribing") return s;
      const text = a.text.trim();
      if (!text) return { ...s, phase: "error", error: "empty-audio", errorDetail: null };
      const base = { ...s, transcript: text, transcriptOriginal: text, asrMs: a.asrMs, asrModel: a.model, inputMode: "voice" as const };
      return a.autoSubmit ? { ...base, phase: "retrieving", requestId: s.requestId + 1 } : { ...base, phase: "review" };
    }
    case "EDIT":
      return { ...s, transcript: a.text };
    case "SUBMIT": {
      if (BUSY_PHASES.includes(s.phase)) return s;
      const text = a.text.trim();
      if (!text) return { ...s, phase: "error", error: "empty-question", errorDetail: null };
      const voice = a.inputMode === "voice";
      return {
        ...s,
        phase: "retrieving",
        transcript: text,
        inputMode: a.inputMode,
        transcriptOriginal: voice ? s.transcriptOriginal : null,
        asrMs: voice ? s.asrMs : null,
        asrModel: voice ? s.asrModel : null,
        error: null,
        errorDetail: null,
        requestId: s.requestId + 1,
      };
    }
    case "STAGE":
      if (a.requestId !== s.requestId || s.phase !== "retrieving") return s;
      // the server reports "retrieving" first; any later stage means evidence is in hand
      return a.stage === "retrieving" ? s : { ...s, phase: "answering" };
    case "ANSWER":
      if (a.requestId !== s.requestId || !["retrieving", "answering"].includes(s.phase)) return s;
      return { ...s, phase: a.canSpeak ? "speaking" : "done", answer: a.answer, error: null };
    case "SPEECH_START":
      return s.answer && (s.phase === "done" || s.phase === "speaking") ? { ...s, phase: "speaking" } : s;
    case "SPEECH_END":
      return s.phase === "speaking" ? { ...s, phase: "done" } : s;
    case "ERROR":
      if (a.requestId !== undefined && a.requestId !== s.requestId) return s;
      return { ...s, phase: "error", error: a.kind, errorDetail: a.detail ?? null };
    case "CANCEL":
      return { ...s, phase: s.answer ? "done" : "idle", requestId: s.requestId + 1 };
    case "RESET":
      return { ...initialAsk, requestId: s.requestId + 1 };
  }
}

/** Map an API status code (from ApiError) to an ask error category. */
export function askErrorFromStatus(status: number): AskErrorKind {
  if (status === 0) return "network";
  if (status === 503) return "asr-unavailable";
  if (status === 504) return "timeout";
  if (status === 422) return "empty-audio";
  if (status === 409) return "session-ended";
  if (status === 429) return "busy";
  return "server";
}
