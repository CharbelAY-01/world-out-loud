/**
 * Text-to-speech via the Web Speech API plus a priority scheduler.
 *
 * Rules (bonus "proactive notices"):
 *  - answers are high priority: they cancel a proactive notice that is playing;
 *  - proactive notices NEVER interrupt an answer or the user speaking: while busy they are queued
 *    (only the newest one, and it expires) or dropped;
 *  - duplicates within a cooldown are dropped; muted => dropped.
 * The synthesizer is injectable so the scheduler is deterministic in tests.
 */
import type { Language } from "@wol/shared-types";

export interface SynthVoice {
  name: string;
  lang: string;
  voiceURI: string;
  default?: boolean;
  localService?: boolean;
}

export interface Synth {
  speak(text: string, opts: { lang: Language; rate: number; voiceURI?: string | null; onStart?: () => void; onEnd: () => void }): void;
  cancel(): void;
  pause?(): void;
  resume?(): void;
  /** called synchronously inside a user gesture (tap) so iOS Safari allows later, asynchronous speech */
  unlock?(): void;
}

const BCP47: Record<Language, string> = { en: "en-US", fr: "fr-FR" };

/** Best voice for a language: user choice > local default > any local > any matching. */
export function pickVoice<V extends SynthVoice>(voices: V[], lang: Language, preferredURI?: string | null): V | null {
  const matching = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(lang));
  if (!matching.length) return null;
  if (preferredURI) {
    const p = matching.find((v) => v.voiceURI === preferredURI);
    if (p) return p;
  }
  return matching.find((v) => v.default) ?? matching.find((v) => v.localService) ?? matching[0] ?? null;
}

export function hasSpeechSynthesis(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
}

export function listVoices(): SpeechSynthesisVoice[] {
  if (!hasSpeechSynthesis()) return [];
  try {
    return window.speechSynthesis.getVoices();
  } catch {
    return [];
  }
}

/** Real Web Speech synthesizer. */
export function createWebSynth(): Synth | null {
  if (!hasSpeechSynthesis()) return null;
  const ss = window.speechSynthesis;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let unlocked = false;
  return {
    speak(text, { lang, rate, voiceURI, onStart, onEnd }) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = BCP47[lang];
      u.rate = rate;
      const v = pickVoice(listVoices(), lang, voiceURI);
      if (v) u.voice = v;
      let ended = false;
      const finish = () => {
        if (ended) return;
        ended = true;
        if (keepAlive) clearInterval(keepAlive);
        onEnd();
      };
      u.onstart = () => onStart?.();
      u.onend = finish;
      u.onerror = finish;
      ss.speak(u);
      // Chrome stops long utterances after ~15 s unless nudged; harmless elsewhere
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = setInterval(() => {
        if (!ss.speaking) return finish();
        if (!ss.paused) {
          ss.pause();
          ss.resume();
        }
      }, 10000);
    },
    cancel() {
      if (keepAlive) clearInterval(keepAlive);
      ss.cancel();
    },
    pause: () => ss.pause(),
    resume: () => ss.resume(),
    unlock() {
      if (unlocked) return;
      unlocked = true;
      try {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        ss.speak(u);
      } catch {
        unlocked = false;
      }
    },
  };
}

export interface Notice {
  text: string;
  lang: Language;
  receivedAt: number;
}

export type SpeakingKind = "answer" | "notice" | "status" | null;

export class SpeechScheduler {
  speaking: SpeakingKind = null;
  /** true while the microphone records a question: notices must not talk over the user */
  userBusy = false;
  muted = false;
  rate = 1;
  voiceURI: string | null = null;
  pending: Notice | null = null;
  dropped = 0;
  private recent = new Map<string, number>();
  private utteranceId = 0;
  private listeners = new Set<() => void>();

  constructor(
    private synth: Synth | null,
    private readonly opts: { cooldownMs?: number; maxQueueAgeMs?: number; now?: () => number } = {},
  ) {}

  get available(): boolean {
    return this.synth !== null;
  }
  private now() {
    return (this.opts.now ?? Date.now)();
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.listeners.forEach((f) => f());
  }

  /** Speak an answer now (interrupts a notice or a previous answer). Returns false without TTS. */
  speakAnswer(text: string, lang: Language, cb: { onStart?: () => void; onEnd?: () => void } = {}): boolean {
    if (!this.synth) return false;
    const id = ++this.utteranceId; // before cancel(): callbacks of the replaced utterance become no-ops
    this.synth.cancel();
    this.speaking = "answer";
    this.emit();
    this.synth.speak(text, {
      lang,
      rate: this.rate,
      voiceURI: this.voiceURI,
      onStart: cb.onStart,
      onEnd: () => {
        cb.onEnd?.();
        if (id !== this.utteranceId) return; // a newer utterance replaced this one
        this.speaking = null;
        this.emit();
        this.flush();
      },
    });
    return true;
  }

  /**
   * Speak a short app status ("Camera connected", "Your helper wants to talk").
   * `critical` statuses interrupt anything (incoming call, call ended, connection lost) - the user can repeat
   * an interrupted answer. Non-critical statuses are skipped while an answer plays or the user is recording
   * (the on-screen / screen-reader text still shows them). Returns whether it is being spoken.
   */
  speakStatus(text: string, lang: Language, critical = false): boolean {
    if (!this.synth) return false;
    if (!critical && (this.speaking === "answer" || this.userBusy)) return false;
    const id = ++this.utteranceId;
    this.synth.cancel();
    this.speaking = "status";
    this.emit();
    this.synth.speak(text, {
      lang,
      rate: this.rate,
      voiceURI: this.voiceURI,
      onEnd: () => {
        if (id !== this.utteranceId) return;
        this.speaking = null;
        this.emit();
        this.flush();
      },
    });
    return true;
  }

  /** Offer a proactive notice. Returns what happened, for UI and tests. */
  offerNotice(text: string, lang: Language): "spoken" | "queued" | "dropped-muted" | "dropped-duplicate" | "dropped-unavailable" {
    if (this.muted) return this.drop("dropped-muted");
    if (!this.synth) return this.drop("dropped-unavailable");
    const key = text.trim().toLowerCase();
    const cooldown = this.opts.cooldownMs ?? 30000;
    const last = this.recent.get(key);
    const now = this.now();
    if (last !== undefined && now - last < cooldown) return this.drop("dropped-duplicate");
    this.recent.set(key, now);
    if (this.speaking || this.userBusy) {
      this.pending = { text, lang, receivedAt: now }; // only the newest notice waits
      this.emit();
      return "queued";
    }
    this.playNotice(text, lang);
    return "spoken";
  }

  private drop<T extends string>(r: T): T {
    this.dropped += 1;
    return r;
  }

  private playNotice(text: string, lang: Language) {
    if (!this.synth) return;
    const id = ++this.utteranceId;
    this.speaking = "notice";
    this.emit();
    this.synth.speak(text, {
      lang,
      rate: this.rate,
      voiceURI: this.voiceURI,
      onEnd: () => {
        if (id !== this.utteranceId) return;
        this.speaking = null;
        this.emit();
        this.flush();
      },
    });
  }

  /** Play a queued notice if idle and still fresh. */
  flush(): void {
    if (this.speaking || this.userBusy || !this.pending) return;
    const p = this.pending;
    this.pending = null;
    if (this.muted || this.now() - p.receivedAt > (this.opts.maxQueueAgeMs ?? 10000)) {
      this.dropped += 1;
      this.emit();
      return;
    }
    this.playNotice(p.text, p.lang);
  }

  setUserBusy(busy: boolean): void {
    this.userBusy = busy;
    if (busy && this.speaking === "notice") this.stop(); // never talk over the user
    if (!busy) this.flush();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) {
      this.pending = null;
      if (this.speaking === "notice") this.stop();
    }
    this.emit();
  }

  stop(): void {
    this.utteranceId++;
    this.synth?.cancel();
    this.speaking = null;
    this.emit();
  }
  pause(): void {
    this.synth?.pause?.();
  }
  unlock(): void {
    this.synth?.unlock?.();
  }
  resume(): void {
    this.synth?.resume?.();
  }
}
