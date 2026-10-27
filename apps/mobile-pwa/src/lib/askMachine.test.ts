import { describe, expect, it } from "vitest";
import { fakeAnswer } from "../test-fixtures";
import { askErrorFromStatus, askReducer, initialAsk, type AskAction, type AskState } from "./askMachine";

const run = (actions: AskAction[], from: AskState = initialAsk) => actions.reduce(askReducer, from);

describe("ask state machine", () => {
  it("voice happy path with auto-submit: listening -> transcribing -> retrieving -> answering -> speaking -> done", () => {
    let s = run([{ type: "LISTEN" }]);
    expect(s.phase).toBe("listening");
    s = askReducer(s, { type: "STOP_LISTENING" });
    expect(s.phase).toBe("transcribing");
    s = askReducer(s, { type: "TRANSCRIBED", text: " what does the sign say ", asrMs: 900, model: "whisper-base", autoSubmit: true });
    expect(s.phase).toBe("retrieving");
    expect(s.transcript).toBe("what does the sign say");
    expect(s.inputMode).toBe("voice");
    const rid = s.requestId;
    s = askReducer(s, { type: "STAGE", stage: "retrieving", requestId: rid });
    expect(s.phase).toBe("retrieving");
    s = askReducer(s, { type: "STAGE", stage: "answering", requestId: rid });
    expect(s.phase).toBe("answering");
    s = askReducer(s, { type: "ANSWER", answer: fakeAnswer(), canSpeak: true, requestId: rid });
    expect(s.phase).toBe("speaking");
    s = askReducer(s, { type: "SPEECH_END" });
    expect(s.phase).toBe("done");
    expect(s.answer?.id).toBe("a1");
  });

  it("auto-submit off: stops in review so the transcript can be corrected", () => {
    let s = run([{ type: "LISTEN" }, { type: "STOP_LISTENING" }, { type: "TRANSCRIBED", text: "what dose the sign say", asrMs: 1, model: "m", autoSubmit: false }]);
    expect(s.phase).toBe("review");
    s = askReducer(s, { type: "EDIT", text: "what does the sign say" });
    s = askReducer(s, { type: "SUBMIT", text: s.transcript, inputMode: "voice" });
    expect(s.phase).toBe("retrieving");
    expect(s.transcriptOriginal).toBe("what dose the sign say");
    expect(s.transcript).toBe("what does the sign say");
  });

  it("empty transcription is an explicit error (microphone muted?)", () => {
    const s = run([{ type: "LISTEN" }, { type: "STOP_LISTENING" }, { type: "TRANSCRIBED", text: "  ", asrMs: 1, model: "m", autoSubmit: true }]);
    expect(s.phase).toBe("error");
    expect(s.error).toBe("empty-audio");
  });

  it("text questions skip the voice phases; empty text is rejected", () => {
    expect(run([{ type: "SUBMIT", text: "", inputMode: "text" }]).error).toBe("empty-question");
    const s = run([{ type: "SUBMIT", text: "Is there a door?", inputMode: "text" }]);
    expect(s.phase).toBe("retrieving");
    expect(s.inputMode).toBe("text");
    expect(s.transcriptOriginal).toBeNull();
  });

  it("without TTS the answer goes straight to done", () => {
    let s = run([{ type: "SUBMIT", text: "q", inputMode: "text" }]);
    s = askReducer(s, { type: "ANSWER", answer: fakeAnswer(), canSpeak: false, requestId: s.requestId });
    expect(s.phase).toBe("done");
  });

  it("ignores late answers / errors from a cancelled request", () => {
    let s = run([{ type: "SUBMIT", text: "q", inputMode: "text" }]);
    const old = s.requestId;
    s = askReducer(s, { type: "CANCEL" });
    expect(s.phase).toBe("idle");
    s = askReducer(s, { type: "ANSWER", answer: fakeAnswer(), canSpeak: true, requestId: old });
    expect(s.phase).toBe("idle");
    expect(s.answer).toBeNull();
    s = askReducer(s, { type: "ERROR", kind: "timeout", requestId: old });
    expect(s.phase).toBe("idle");
  });

  it("does not start a new recording while a question is being processed", () => {
    const s = run([{ type: "SUBMIT", text: "q", inputMode: "text" }]);
    expect(askReducer(s, { type: "LISTEN" })).toBe(s);
    expect(askReducer(s, { type: "SUBMIT", text: "again", inputMode: "text" })).toBe(s);
  });

  it("keeps the previous answer visible while listening for the next question", () => {
    let s = run([{ type: "SUBMIT", text: "q", inputMode: "text" }]);
    s = askReducer(s, { type: "ANSWER", answer: fakeAnswer(), canSpeak: false, requestId: s.requestId });
    s = askReducer(s, { type: "LISTEN" });
    expect(s.phase).toBe("listening");
    expect(s.answer?.id).toBe("a1");
    s = askReducer(s, { type: "CANCEL" });
    expect(s.phase).toBe("done");
  });

  it("maps HTTP statuses to user-facing error kinds", () => {
    expect(askErrorFromStatus(0)).toBe("network");
    expect(askErrorFromStatus(503)).toBe("asr-unavailable");
    expect(askErrorFromStatus(504)).toBe("timeout");
    expect(askErrorFromStatus(422)).toBe("empty-audio");
    expect(askErrorFromStatus(409)).toBe("session-ended");
    expect(askErrorFromStatus(500)).toBe("server");
  });
});
