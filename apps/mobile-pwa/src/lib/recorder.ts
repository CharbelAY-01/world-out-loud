/**
 * Push-to-talk question recorder. Opens the microphone only between start() and stop()/cancel(),
 * and always releases it afterwards (the browser's mic indicator turns off).
 */
import { classifyMediaError, pickAudioMime, type MediaErrorKind } from "./media";

export class RecorderError extends Error {
  constructor(public kind: MediaErrorKind | "no-recorder") {
    super(kind);
  }
}

export class QuestionRecorder {
  private stream: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private autoStop: ReturnType<typeof setTimeout> | undefined;
  private done: Promise<Blob> | null = null;
  startedAt = 0;

  constructor(private readonly maxMs = 15000, private readonly onAutoStop?: () => void) {}

  get recording(): boolean {
    return this.rec?.state === "recording";
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new RecorderError(window.isSecureContext === false ? "insecure" : "unsupported");
    if (typeof MediaRecorder === "undefined") throw new RecorderError("no-recorder");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
    } catch (e) {
      throw new RecorderError(classifyMediaError(e));
    }
    const mime = pickAudioMime();
    try {
      this.rec = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
    } catch {
      this.release();
      throw new RecorderError("no-recorder");
    }
    this.chunks = [];
    const rec = this.rec;
    this.done = new Promise<Blob>((resolve) => {
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size) this.chunks.push(e.data);
      };
      rec.onstop = () => {
        const type = (rec.mimeType || mime || "audio/webm").split(";")[0] ?? "audio/webm";
        resolve(new Blob(this.chunks, { type }));
        this.release();
      };
    });
    rec.start(250);
    this.startedAt = Date.now();
    this.autoStop = setTimeout(() => {
      if (this.recording) this.onAutoStop?.();
    }, this.maxMs);
  }

  /** Stop and return the recorded audio; the microphone is released. */
  async stop(): Promise<Blob> {
    if (this.autoStop) clearTimeout(this.autoStop);
    if (!this.rec || !this.done) throw new RecorderError("unknown");
    if (this.rec.state !== "inactive") this.rec.stop();
    return this.done;
  }

  cancel(): void {
    if (this.autoStop) clearTimeout(this.autoStop);
    if (this.rec && this.rec.state !== "inactive") {
      this.rec.onstop = null;
      try {
        this.rec.stop();
      } catch {
        /* ignore */
      }
    }
    this.release();
  }

  private release() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.rec = null;
  }
}
