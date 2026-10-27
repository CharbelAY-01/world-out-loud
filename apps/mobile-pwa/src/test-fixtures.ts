/** Shared deterministic test doubles. */
import type { AnswerOut } from "@wol/shared-types";
import type { Synth } from "./lib/speech";

export const fakeAnswer = (over: Partial<AnswerOut> = {}): AnswerOut => ({
  id: "a1",
  query_id: "q1",
  session_id: "s1",
  question: "What does the sign say?",
  transcript_original: null,
  input_mode: "text",
  language: "en",
  text: "The sign says: “SALLE B12”.",
  spoken_text: "The sign says SALLE B12.",
  mode: "evidence",
  model: "evidence-only",
  intent: "read_text",
  abstained: false,
  confidence: 0.8,
  reasons: [],
  timings: { total_ms: 120 },
  created_at: new Date().toISOString(),
  evidence: [],
  feedback: null,
  ...over,
});


/** Deterministic synthesizer: utterances finish only when the test calls end(). */
export class FakeSynth implements Synth {
  log: { text: string; lang: string }[] = [];
  cancelled = 0;
  private current: (() => void) | null = null;
  speak(text: string, o: { lang: "en" | "fr"; onStart?: () => void; onEnd: () => void }) {
    this.log.push({ text, lang: o.lang });
    this.current = o.onEnd;
    o.onStart?.();
  }
  cancel() {
    this.cancelled += 1;
    const c = this.current;
    this.current = null;
    c?.(); // Web Speech fires end/error on cancel
  }
  end() {
    const c = this.current;
    this.current = null;
    c?.();
  }
  get spoken() {
    return this.log.map((l) => l.text);
  }
}

