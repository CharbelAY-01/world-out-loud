/**
 * Live camera streamer: getUserMedia (video only) -> MediaRecorder chunks -> authenticated WebSocket
 * `/api/v1/stream/ingest` -> server (ffmpeg -> HLS + frame sampling).
 *
 * - The token is sent as the first message (never in the URL).
 * - Every (re)connection starts a NEW MediaRecorder so the server receives a fresh container header.
 * - Reconnects with exponential backoff (cap 15 s); fatal close codes stop retrying.
 * - Heartbeat every 2 s carries the last chunk capture time and the estimated clock offset so the
 *   server can measure ingest lag.
 * - Screen Wake Lock while live (when supported). stop() releases camera tracks, recorder, socket, lock.
 */
import { wsUrl } from "@wol/shared-types";
import { backoffDelay, OffsetEstimator } from "./timing";
import { classifyMediaError, pickVideoMime, type MediaErrorKind } from "./media";

export type StreamState = "idle" | "starting" | "connecting" | "live" | "reconnecting" | "stopped" | "error";

export type StreamErrorKind =
  | MediaErrorKind
  | "no-recorder"
  | "no-format"
  | "auth"
  | "session-missing"
  | "session-ended"
  | "format-rejected";

export interface AnalysisAck {
  sampled: number;
  kept: number;
  refreshed?: number;
  rejected: Record<string, number>;
  dropped?: number;
  failed?: number;
  last_analysis_ms?: number | null;
}

export interface StreamStats {
  state: StreamState;
  error: StreamErrorKind | null;
  mime: string | null;
  epoch: number | null;
  bytesSent: number;
  chunksSent: number;
  serverBytes: number;
  serverFrames: number;
  analysis: AnalysisAck | null;
  reconnects: number;
  rttMs: number | null;
  offsetMs: number | null;
  nextRetryMs: number | null;
  wakeLock: boolean;
}

/** Server close codes after which retrying cannot help. */
const FATAL: Record<number, StreamErrorKind> = {
  4401: "auth",
  4404: "session-missing",
  4409: "session-ended",
  4415: "format-rejected",
};

export interface StreamerOptions {
  sessionId: string;
  getToken: () => string | null;
  baseUrl?: string;
  onChange: (s: StreamStats) => void;
  timesliceMs?: number;
  heartbeatMs?: number;
  /** if the socket send buffer exceeds this, the connection is recycled instead of piling up latency */
  maxBufferedBytes?: number;
}

type WakeLockSentinelLike = { release: () => Promise<void> };

export class LiveStreamer {
  media: MediaStream | null = null;
  private ws: WebSocket | null = null;
  private recorder: MediaRecorder | null = null;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private stopped = false;
  private lastChunkAt: number | null = null;
  private offset = new OffsetEstimator();
  private wake: WakeLockSentinelLike | null = null;
  private stats: StreamStats = {
    state: "idle",
    error: null,
    mime: null,
    epoch: null,
    bytesSent: 0,
    chunksSent: 0,
    serverBytes: 0,
    serverFrames: 0,
    analysis: null,
    reconnects: 0,
    rttMs: null,
    offsetMs: null,
    nextRetryMs: null,
    wakeLock: false,
  };

  constructor(private readonly opts: StreamerOptions) {}

  get snapshot(): StreamStats {
    return this.stats;
  }

  private set(patch: Partial<StreamStats>) {
    this.stats = { ...this.stats, ...patch };
    this.opts.onChange(this.stats);
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.set({ state: "starting", error: null });
    if (typeof window !== "undefined" && window.isSecureContext === false) return this.fail("insecure");
    if (!navigator.mediaDevices?.getUserMedia) return this.fail("unsupported");
    if (typeof MediaRecorder === "undefined") return this.fail("no-recorder");
    const mime = pickVideoMime();
    if (!mime) return this.fail("no-format");
    try {
      this.media = await navigator.mediaDevices.getUserMedia({
        audio: false, // ambient audio is deliberately never streamed
        video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } },
      });
    } catch (e) {
      return this.fail(classifyMediaError(e));
    }
    if (this.stopped) {
      this.releaseMedia();
      return;
    }
    this.media.getVideoTracks().forEach((t) => {
      t.onended = () => {
        if (!this.stopped) this.fail("in-use"); // camera taken away by OS / other app
      };
    });
    this.set({ mime });
    void this.acquireWakeLock();
    this.connect();
  }

  private fail(kind: StreamErrorKind) {
    this.teardown(false);
    this.releaseMedia();
    this.stopped = true;
    this.set({ state: "error", error: kind, nextRetryMs: null });
  }

  private connect() {
    if (this.stopped || !this.media) return;
    this.set({ state: this.stats.reconnects > 0 || this.attempt > 0 ? "reconnecting" : "connecting", nextRetryMs: null });
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl("/api/v1/stream/ingest", this.opts.baseUrl));
    } catch {
      return this.scheduleRetry();
    }
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: this.opts.getToken(), session_id: this.opts.sessionId, mime: this.stats.mime }));
    };
    ws.onmessage = (m) => {
      if (typeof m.data !== "string") return;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(m.data);
      } catch {
        return;
      }
      if (d.type === "ready") {
        this.attempt = 0;
        this.set({ state: "live", epoch: Number(d.epoch) || null });
        this.startRecorder(ws);
        this.startHeartbeat(ws);
      } else if (d.type === "pong" && typeof d.t === "number" && typeof d.server_ms === "number") {
        this.offset.add(d.t, d.server_ms, Date.now());
        this.set({ offsetMs: this.offset.offset, rttMs: this.offset.rtt });
      } else if (d.type === "ack") {
        this.set({
          serverBytes: Number(d.bytes) || 0,
          serverFrames: Number(d.frames) || 0,
          analysis: (d.analysis as AnalysisAck) ?? null,
        });
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.teardown(false);
      if (this.stopped) return;
      const fatal = FATAL[ev.code];
      if (fatal) return this.fail(fatal);
      this.scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleRetry() {
    if (this.stopped) return;
    const delay = backoffDelay(this.attempt++, { jitter: 0.2 });
    this.set({ state: "reconnecting", reconnects: this.stats.reconnects + 1, nextRetryMs: delay });
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private startRecorder(ws: WebSocket) {
    if (!this.media || !this.stats.mime) return;
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(this.media, { mimeType: this.stats.mime, videoBitsPerSecond: 1_200_000 });
    } catch {
      this.fail("no-format");
      return;
    }
    this.recorder = rec;
    rec.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0 || ws.readyState !== WebSocket.OPEN || this.recorder !== rec) return;
      if (ws.bufferedAmount > (this.opts.maxBufferedBytes ?? 4_000_000)) {
        // network can't keep up: recycle the connection (new container header) instead of growing latency
        ws.close(4000, "client backpressure");
        return;
      }
      ws.send(e.data);
      this.lastChunkAt = Date.now();
      this.set({ bytesSent: this.stats.bytesSent + e.data.size, chunksSent: this.stats.chunksSent + 1 });
    };
    rec.start(this.opts.timesliceMs ?? 500);
  }

  private startHeartbeat(ws: WebSocket) {
    if (this.heartbeat) clearInterval(this.heartbeat);
    const beat = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "ping", t: Date.now(), capture_ms: this.lastChunkAt, offset_ms: this.offset.offset }));
    };
    beat();
    this.heartbeat = setInterval(beat, this.opts.heartbeatMs ?? 2000);
  }

  private teardown(closeSocket: boolean) {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const rec = this.recorder;
    this.recorder = null;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    }
    if (closeSocket && this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close(1000, "client stop");
      } catch {
        /* ignore */
      }
    } else if (!closeSocket) {
      this.ws = null;
    }
  }

  private releaseMedia() {
    this.media?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.media = null;
    void this.releaseWakeLock();
  }

  private async acquireWakeLock() {
    const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wl || this.stopped) return;
    try {
      this.wake = await wl.request("screen");
      this.set({ wakeLock: true });
    } catch {
      this.set({ wakeLock: false }); // e.g. battery saver or page hidden
    }
  }

  private async releaseWakeLock() {
    const w = this.wake;
    this.wake = null;
    if (w) {
      try {
        await w.release();
      } catch {
        /* ignore */
      }
    }
    if (this.stats.wakeLock) this.set({ wakeLock: false });
  }

  /** Call when the page becomes visible again (wake locks are released when hidden). */
  onVisible() {
    if (!this.stopped && this.media && !this.wake) void this.acquireWakeLock();
  }

  /** Retry now (user pressed "Retry" while reconnecting). */
  retryNow() {
    if (this.stopped || !this.media || this.stats.state !== "reconnecting") return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.teardown(true);
    this.releaseMedia();
    this.set({ state: "stopped", nextRetryMs: null });
  }
}
