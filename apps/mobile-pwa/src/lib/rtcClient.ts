/**
 * Phone-side WebRTC client (the PRIMARY live transport).
 *
 *   phone camera --(WebRTC video, DTLS-SRTP)--> Python server (aiortc) --> dashboard viewers
 *   phone mic    --(WebRTC audio, only during a call the USER accepted/requested)--> server --> dashboard
 *   operator mic --(WebRTC audio, forwarded by the server only while the call is active)--> phone speaker
 *
 * Signaling: authenticated WebSocket `/api/v1/rtc/signal` (wss on https pages). It carries SDP, ICE and call
 * control only - never media. Protocol: see backend/app/api/routes_rtc.py.
 *
 * - The phone always makes the offer; the server always answers (no glare). A new offer replaces the server's
 *   peer connection, which is how reconnects / ICE restarts work: a fresh RTCPeerConnection re-uses the SAME
 *   camera track (the camera is not re-opened).
 * - The audio transceiver is created WITHOUT a track: no microphone is opened until the user accepts or
 *   requests a human call. The operator can never turn on the phone's camera or microphone.
 * - Reconnect with exponential backoff (cap 15 s) and a bounded number of attempts; the attempt counter is
 *   exposed so the UI can say "attempt 2 of 8" and finally a truthful "could not connect" instead of spinning.
 * - Measured stats come only from RTCPeerConnection.getStats(); nothing is estimated or invented.
 *
 * All browser objects are injectable so negotiation, trickle ICE, reconnect and call logic are unit-tested.
 */
import { wsUrl } from "@wol/shared-types";
import { backoffDelay } from "./timing";
import { classifyMediaError, type MediaErrorKind } from "./media";
import type { StreamState } from "./streamer";
import { ScreenWakeLock } from "./wakeLock";

export type CallPhase = "idle" | "ringing" | "active";
export type CallRole = "phone" | "operator";

export interface CallInfo {
  state: CallPhase;
  initiator: CallRole | null;
  durationS: number | null;
  lastEndReason: string | null;
  operatorName: string;
}

export type RtcErrorKind =
  | MediaErrorKind
  | "auth"
  | "session-missing"
  | "session-ended"
  | "forbidden-origin"
  | "server-busy"
  | "replaced"
  | "unreachable";

/** Microphone used for the human call (the AI-question microphone is a separate, short recording). */
export type CallMicState = "off" | "starting" | "on" | "muted" | "paused-for-ai" | "denied";

export interface MeasuredStats {
  fps: number | null;
  kbps: number | null;
  rttMs: number | null;
  width: number | null;
  height: number | null;
  framesEncoded: number | null;
  audioPacketsReceived: number | null;
}

export interface RtcSnapshot {
  transport: "webrtc";
  state: StreamState;
  error: RtcErrorKind | null;
  attempt: number;
  maxAttempts: number;
  nextRetryMs: number | null;
  reconnects: number;
  connectionState: string;
  everConnected: boolean;
  wakeLock: boolean;
  signaling: "closed" | "connecting" | "open";
  operatorName: string;
  operatorsOnline: number;
  call: CallInfo;
  callMic: CallMicState;
  measured: MeasuredStats | null;
  senderCapped: boolean | null;
}

export type RtcEvent =
  | { type: "connected"; first: boolean }
  | { type: "reconnecting"; attempt: number; max: number }
  | { type: "failed"; error: RtcErrorKind }
  | { type: "call"; prev: CallInfo; next: CallInfo }
  | { type: "call-error"; code: "no-helper" | "not-allowed" | "offline"; message: string }
  | { type: "call-mic-denied" }
  | { type: "remote-track"; track: MediaStreamTrack; stream: MediaStream | null };

export interface RtcDeps {
  createPeerConnection: (config: RTCConfiguration) => RTCPeerConnection;
  createWebSocket: (url: string) => WebSocket;
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  now: () => number;
}

export interface RtcClientOptions {
  sessionId: string;
  getToken: () => string | null;
  onChange: (s: RtcSnapshot) => void;
  onEvent?: (e: RtcEvent) => void;
  baseUrl?: string;
  deps?: Partial<RtcDeps>;
  maxAttempts?: number;
  /** a new peer connection that has not reached "connected" within this time is restarted */
  connectTimeoutMs?: number;
  /** "disconnected" often recovers by itself (Wi-Fi blip); restart only if it lasts longer than this */
  disconnectGraceMs?: number;
  statsIntervalMs?: number;
  heartbeatMs?: number;
  maxBitrate?: number;
  maxFramerate?: number;
  random?: () => number;
}

/** Signaling close codes after which retrying cannot help. */
const FATAL_CLOSE: Record<number, RtcErrorKind> = {
  4401: "auth",
  4403: "forbidden-origin",
  4404: "session-missing",
  4409: "session-ended",
  4429: "server-busy",
};

export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15, max: 24 } },
  audio: false, // ambient sound is never streamed
};
export const CALL_MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  video: false,
};

const IDLE_CALL: CallInfo = { state: "idle", initiator: null, durationS: null, lastEndReason: null, operatorName: "your helper" };

function defaultDeps(): RtcDeps {
  return {
    createPeerConnection: (c) => new RTCPeerConnection(c),
    createWebSocket: (u) => new WebSocket(u),
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    now: () => Date.now(),
  };
}

export function webrtcSupported(): boolean {
  return typeof RTCPeerConnection !== "undefined";
}

/** Normalise the server's ice_servers ([] on a LAN) into RTCIceServer objects; invalid entries are dropped. */
export function normalizeIceServers(raw: unknown): RTCIceServer[] {
  if (!Array.isArray(raw)) return [];
  const out: RTCIceServer[] = [];
  for (const s of raw) {
    if (typeof s === "string") out.push({ urls: s });
    else if (s && typeof s === "object" && (typeof (s as RTCIceServer).urls === "string" || Array.isArray((s as RTCIceServer).urls))) {
      const { urls, username, credential } = s as RTCIceServer;
      out.push({ urls, ...(username ? { username } : {}), ...(credential ? { credential } : {}) });
    }
  }
  return out;
}

/** Turn a raw getStats() report into the few numbers the UI shows. `prev` gives deltas for rates. */
export function summarizeStats(
  report: Iterable<RTCStats & Record<string, unknown>>,
  prev: { bytesSent: number; framesEncoded: number; ts: number } | null,
): { measured: MeasuredStats; raw: { bytesSent: number; framesEncoded: number; ts: number }; audioEnergy: number | null } {
  let out: Record<string, unknown> | null = null;
  let pairRtt: number | null = null;
  let remoteRtt: number | null = null;
  let inAudio: Record<string, unknown> | null = null;
  for (const s of report) {
    if (s.type === "outbound-rtp" && (s.kind === "video" || s.mediaType === "video")) out = s;
    else if (s.type === "inbound-rtp" && (s.kind === "audio" || s.mediaType === "audio")) inAudio = s;
    else if (s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || s.selected) && typeof s.currentRoundTripTime === "number")
      pairRtt = s.currentRoundTripTime as number;
    else if (s.type === "remote-inbound-rtp" && s.kind === "video" && typeof s.roundTripTime === "number") remoteRtt = s.roundTripTime as number;
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const bytesSent = num(out?.bytesSent);
  const framesEncoded = num(out?.framesEncoded);
  const ts = num(out?.timestamp);
  let kbps: number | null = null;
  let fps: number | null = num(out?.framesPerSecond);
  if (prev && bytesSent !== null && ts !== null && ts > prev.ts) {
    kbps = Math.round(((bytesSent - prev.bytesSent) * 8) / (ts - prev.ts));
    if (fps === null && framesEncoded !== null) fps = Math.round(((framesEncoded - prev.framesEncoded) * 1000) / (ts - prev.ts));
  }
  const rtt = pairRtt ?? remoteRtt;
  return {
    measured: {
      fps,
      kbps,
      rttMs: rtt === null ? null : Math.round(rtt * 1000),
      width: num(out?.frameWidth),
      height: num(out?.frameHeight),
      framesEncoded,
      audioPacketsReceived: num(inAudio?.packetsReceived),
    },
    raw: { bytesSent: bytesSent ?? 0, framesEncoded: framesEncoded ?? 0, ts: ts ?? 0 },
    audioEnergy: num(inAudio?.totalAudioEnergy),
  };
}

export class PhoneRtcClient {
  camera: MediaStream | null = null;
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private audioTx: RTCRtpTransceiver | null = null;
  private videoSender: RTCRtpSender | null = null;
  private micStream: MediaStream | null = null;
  private iceServers: RTCIceServer[] = [];
  private stopped = false;
  private callConsented = false;
  private userMuted = false;
  private aiPaused = false;
  private lastPong = 0;
  private prevRaw: { bytesSent: number; framesEncoded: number; ts: number } | null = null;
  private timers: Record<"retry" | "connect" | "disconnect" | "stats" | "ping", ReturnType<typeof setTimeout> | undefined> = {
    retry: undefined,
    connect: undefined,
    disconnect: undefined,
    stats: undefined,
    ping: undefined,
  };
  private readonly deps: RtcDeps;
  private readonly wake: ScreenWakeLock;
  private snap: RtcSnapshot;

  constructor(private readonly opts: RtcClientOptions) {
    this.deps = { ...defaultDeps(), ...(opts.deps ?? {}) };
    this.wake = new ScreenWakeLock((held) => this.set({ wakeLock: held }));
    this.snap = {
      transport: "webrtc",
      state: "idle",
      error: null,
      attempt: 0,
      maxAttempts: opts.maxAttempts ?? 8,
      nextRetryMs: null,
      reconnects: 0,
      connectionState: "new",
      everConnected: false,
      wakeLock: false,
      signaling: "closed",
      operatorName: IDLE_CALL.operatorName,
      operatorsOnline: 0,
      call: IDLE_CALL,
      callMic: "off",
      measured: null,
      senderCapped: null,
    };
  }

  get snapshot(): RtcSnapshot {
    return this.snap;
  }

  private set(patch: Partial<RtcSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.opts.onChange(this.snap);
  }
  private emit(e: RtcEvent) {
    this.opts.onEvent?.(e);
  }
  private clear(name: keyof PhoneRtcClient["timers"]) {
    const t = this.timers[name];
    if (t !== undefined) {
      clearTimeout(t);
      clearInterval(t);
    }
    this.timers[name] = undefined;
  }
  private send(msg: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ lifecycle
  async start(): Promise<void> {
    this.stopped = false;
    this.set({ state: "starting", error: null, attempt: 0, nextRetryMs: null });
    if (typeof window !== "undefined" && window.isSecureContext === false) return this.fail("insecure");
    if (!this.opts.deps?.getUserMedia && !(typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia)) return this.fail("unsupported");
    try {
      this.camera = await this.deps.getUserMedia(CAMERA_CONSTRAINTS);
    } catch (e) {
      return this.fail(classifyMediaError(e));
    }
    if (this.stopped) {
      this.releaseCamera();
      return;
    }
    for (const t of this.camera.getVideoTracks()) {
      try {
        (t as MediaStreamTrack & { contentHint?: string }).contentHint = "detail"; // favour sharp text over motion
      } catch {
        /* unsupported */
      }
      t.onended = () => {
        if (!this.stopped) this.fail("in-use"); // camera taken by the OS / another app
      };
    }
    void this.wake.acquire();
    this.openSignaling();
  }

  /** User stopped/paused assistance: end any call, close everything, release camera + microphone. */
  stop(): void {
    if (this.snap.call.state !== "idle") this.send({ type: "call_end" });
    this.stopped = true;
    this.teardown();
    this.releaseCamera();
    this.dropCall("hangup:phone");
    this.set({ state: "stopped", nextRetryMs: null, signaling: "closed", connectionState: "closed", measured: null });
  }

  /** Reconnect immediately (user pressed Retry while waiting for the next attempt). */
  retryNow(): void {
    if (this.stopped || this.snap.state !== "reconnecting" || !this.camera) return;
    this.clear("retry");
    this.reconnect();
  }

  /** Page visible again: wake locks are released while hidden. */
  onVisible(): void {
    if (!this.stopped && this.camera) void this.wake.acquire();
  }

  private fail(kind: RtcErrorKind) {
    this.stopped = true;
    this.teardown();
    this.releaseCamera();
    this.dropCall("phone_disconnected");
    this.set({ state: "error", error: kind, nextRetryMs: null, signaling: "closed" });
    this.emit({ type: "failed", error: kind });
  }

  private teardown() {
    (Object.keys(this.timers) as (keyof PhoneRtcClient["timers"])[]).forEach((k) => this.clear(k));
    this.closePc();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000, "client stop");
      } catch {
        /* ignore */
      }
    }
  }

  private closePc() {
    this.clear("connect");
    this.clear("disconnect");
    this.clear("stats");
    this.releaseCallMic(false);
    const pc = this.pc;
    this.pc = null;
    this.audioTx = null;
    this.videoSender = null;
    this.prevRaw = null;
    if (pc) {
      pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        /* ignore */
      }
    }
  }

  private releaseCamera() {
    this.camera?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    this.camera = null;
    void this.wake.release();
  }

  // ------------------------------------------------------------------ signaling
  private openSignaling() {
    if (this.stopped || !this.camera) return;
    this.set({ state: this.snap.everConnected || this.snap.attempt > 0 ? "reconnecting" : "connecting", nextRetryMs: null, signaling: "connecting" });
    let ws: WebSocket;
    try {
      ws = this.deps.createWebSocket(wsUrl("/api/v1/rtc/signal", this.opts.baseUrl));
    } catch {
      this.set({ signaling: "closed" });
      return this.scheduleRetry();
    }
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: this.opts.getToken(), session_id: this.opts.sessionId }));
    };
    ws.onmessage = (m: MessageEvent) => {
      if (this.ws !== ws || typeof m.data !== "string") return;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(m.data);
      } catch {
        return;
      }
      void this.onSignal(d);
    };
    ws.onclose = (ev: CloseEvent) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clear("ping");
      this.closePc();
      this.dropCall("phone_disconnected");
      this.set({ signaling: "closed" });
      if (this.stopped) return;
      const fatal = FATAL_CLOSE[ev.code];
      if (fatal) return this.fail(fatal);
      this.scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private async onSignal(d: Record<string, unknown>) {
    switch (d.type) {
      case "ready": {
        this.iceServers = normalizeIceServers(d.ice_servers);
        const operatorName = typeof d.operator_name === "string" && d.operator_name ? d.operator_name : this.snap.operatorName;
        this.set({ signaling: "open", operatorName });
        if (d.call && typeof d.call === "object") this.updateCall(d.call as Record<string, unknown>, operatorName);
        this.lastPong = this.deps.now();
        this.startHeartbeat();
        await this.negotiate();
        break;
      }
      case "answer": {
        const pc = this.pc;
        if (!pc || typeof d.sdp !== "string") return;
        try {
          await pc.setRemoteDescription({ type: "answer", sdp: d.sdp });
        } catch {
          if (this.pc === pc) this.restart();
          return;
        }
        if (this.pc === pc && this.videoSender) void this.capSender(this.videoSender);
        break;
      }
      case "call_state":
        this.updateCall(d, typeof d.operator_name === "string" ? d.operator_name : undefined);
        break;
      case "presence":
        this.set({ operatorsOnline: Math.max(0, Number(d.operators) || 0) });
        break;
      case "pong":
        this.lastPong = this.deps.now();
        break;
      case "error":
        if (d.code === "call_not_allowed") {
          const msg = String(d.message ?? "");
          if (this.snap.call.state === "idle") this.callConsented = false;
          this.emit({ type: "call-error", code: /no helper/i.test(msg) ? "no-helper" : "not-allowed", message: msg });
        } else if (d.code === "bad_sdp") {
          this.restart();
        }
        break;
      case "closed": {
        const r = String(d.reason ?? "");
        if (r === "session_ended" || r === "session_erased") this.fail("session-ended");
        else if (r === "replaced") this.fail("replaced");
        else this.ws?.close(4000, "server closed room"); // e.g. server restart: reconnect
        break;
      }
      default:
        break; // "connection" (server-side ICE state) and unknown messages are informational
    }
  }

  private startHeartbeat() {
    this.clear("ping");
    const every = this.opts.heartbeatMs ?? 10000;
    this.timers.ping = setInterval(() => {
      if (this.deps.now() - this.lastPong > every * 3) {
        this.ws?.close(4000, "heartbeat timeout"); // dead socket (Wi-Fi change): reconnect
        return;
      }
      this.send({ type: "ping", t: this.deps.now() });
    }, every);
  }

  // ------------------------------------------------------------------ negotiation
  private async negotiate() {
    if (this.stopped || !this.camera) return;
    this.closePc();
    const track = this.camera.getVideoTracks()[0];
    if (!track) return this.fail("not-found");
    let pc: RTCPeerConnection;
    try {
      pc = this.deps.createPeerConnection({ iceServers: this.iceServers });
    } catch {
      return this.fail("unsupported");
    }
    this.pc = pc;
    this.set({ connectionState: pc.connectionState ?? "new" });
    this.videoSender = pc.addTrack(track, this.camera);
    // audio transceiver WITHOUT a track: receives the helper's voice; our mic is attached only after consent
    this.audioTx = pc.addTransceiver("audio", { direction: "sendrecv" });
    pc.onicecandidate = (e: RTCPeerConnectionIceEvent) => {
      if (this.pc !== pc || !e.candidate) return;
      this.send({ type: "candidate", candidate: e.candidate.toJSON() });
    };
    pc.ontrack = (e: RTCTrackEvent) => {
      if (this.pc !== pc || e.track.kind !== "audio") return;
      this.emit({ type: "remote-track", track: e.track, stream: e.streams?.[0] ?? null });
    };
    pc.onconnectionstatechange = () => this.onPcState(pc);
    try {
      const offer = await pc.createOffer();
      if (this.pc !== pc) return;
      await pc.setLocalDescription(offer);
      if (this.pc !== pc) return;
      this.send({ type: "offer", sdp: pc.localDescription?.sdp ?? offer.sdp });
    } catch {
      if (this.pc === pc) this.restart();
      return;
    }
    this.clear("connect");
    this.timers.connect = setTimeout(() => {
      if (this.pc === pc && pc.connectionState !== "connected") this.restart();
    }, this.opts.connectTimeoutMs ?? 20000);
  }

  /** Bitrate / frame-rate cap on the camera sender (where the browser supports setParameters). */
  private async capSender(sender: RTCRtpSender) {
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) throw new Error("no encodings");
      p.encodings[0]!.maxBitrate = this.opts.maxBitrate ?? 900_000;
      p.encodings[0]!.maxFramerate = this.opts.maxFramerate ?? 15;
      await sender.setParameters(p);
      this.set({ senderCapped: true });
    } catch {
      this.set({ senderCapped: false });
    }
  }

  private onPcState(pc: RTCPeerConnection) {
    if (this.pc !== pc) return;
    const st = pc.connectionState;
    this.set({ connectionState: st });
    if (st === "connected") {
      this.clear("connect");
      this.clear("disconnect");
      const first = !this.snap.everConnected;
      this.set({ state: "live", everConnected: true, attempt: 0, nextRetryMs: null, error: null });
      this.startStats();
      if (this.snap.call.state === "active" && this.callConsented) void this.openCallMic();
      this.emit({ type: "connected", first });
    } else if (st === "disconnected") {
      this.clear("disconnect");
      this.timers.disconnect = setTimeout(() => {
        if (this.pc === pc && pc.connectionState !== "connected") this.restart();
      }, this.opts.disconnectGraceMs ?? 4000);
    } else if (st === "failed") {
      this.restart();
    }
  }

  /** The media path failed (ICE failure, timeout, bad answer): back off, then make a fresh offer. */
  private restart() {
    if (this.stopped) return;
    // the signaling socket (and so the server-side call) may survive a media restart: keep the call state;
    // the call microphone is re-attached once the new peer connection is up (only if the user had consented)
    this.closePc();
    this.scheduleRetry();
  }

  private scheduleRetry() {
    if (this.stopped) return;
    this.clear("retry");
    const attempt = this.snap.attempt + 1;
    if (attempt > this.snap.maxAttempts) return this.fail("unreachable");
    const delay = backoffDelay(attempt - 1, { jitter: 0.2, random: this.opts.random });
    this.set({ state: "reconnecting", attempt, reconnects: this.snap.reconnects + 1, nextRetryMs: delay, connectionState: "new" });
    this.emit({ type: "reconnecting", attempt, max: this.snap.maxAttempts });
    this.timers.retry = setTimeout(() => this.reconnect(), delay);
  }

  private reconnect() {
    this.timers.retry = undefined;
    if (this.stopped) return;
    this.set({ nextRetryMs: null });
    if (this.ws && this.ws.readyState === 1 && this.snap.signaling === "open") void this.negotiate();
    else {
      const old = this.ws;
      this.ws = null;
      if (old) {
        old.onopen = old.onmessage = old.onclose = old.onerror = null;
        try {
          old.close(1000);
        } catch {
          /* ignore */
        }
      }
      this.openSignaling();
    }
  }

  // ------------------------------------------------------------------ stats
  private startStats() {
    this.clear("stats");
    const tick = async () => {
      const pc = this.pc;
      if (!pc || typeof pc.getStats !== "function") return;
      try {
        const report = await pc.getStats();
        if (this.pc !== pc) return;
        const s = summarizeStats(report.values() as Iterable<RTCStats & Record<string, unknown>>, this.prevRaw);
        this.prevRaw = s.raw;
        this.set({ measured: s.measured });
      } catch {
        /* stats are best effort */
      }
    };
    void tick();
    this.timers.stats = setInterval(() => void tick(), this.opts.statsIntervalMs ?? 2000);
  }

  /** Read-only diagnostics for automated tests (exposed on window.__wolRtc in dev builds only). */
  async debugStats(): Promise<{
    connectionState: string;
    framesEncoded: number | null;
    bytesSent: number | null;
    inboundAudioPackets: number | null;
    inboundAudioEnergy: number | null;
    audioSenderTrack: { kind: string; readyState: string; enabled: boolean } | null;
  }> {
    const pc = this.pc;
    const tr = this.audioTx?.sender.track ?? null;
    const base = {
      connectionState: pc?.connectionState ?? "closed",
      audioSenderTrack: tr ? { kind: tr.kind, readyState: tr.readyState, enabled: tr.enabled } : null,
    };
    if (!pc) return { ...base, framesEncoded: null, bytesSent: null, inboundAudioPackets: null, inboundAudioEnergy: null };
    const report = await pc.getStats();
    const s = summarizeStats(report.values() as Iterable<RTCStats & Record<string, unknown>>, null);
    return { ...base, framesEncoded: s.measured.framesEncoded, bytesSent: s.raw.bytesSent, inboundAudioPackets: s.measured.audioPacketsReceived, inboundAudioEnergy: s.audioEnergy };
  }

  // ------------------------------------------------------------------ human call
  private updateCall(d: Record<string, unknown>, operatorName?: string) {
    const prev = this.snap.call;
    const state = (["idle", "ringing", "active"] as const).includes(d.state as CallPhase) ? (d.state as CallPhase) : "idle";
    const next: CallInfo = {
      state,
      initiator: d.initiator === "phone" || d.initiator === "operator" ? d.initiator : null,
      durationS: typeof d.duration_s === "number" ? d.duration_s : null,
      lastEndReason: typeof d.last_end_reason === "string" ? d.last_end_reason : null,
      operatorName: operatorName || prev.operatorName || this.snap.operatorName,
    };
    // keep the initiator of the call that just ended so the UI can explain "your helper did not answer"
    if (state === "idle" && prev.state !== "idle") next.initiator = prev.initiator;
    this.set({ call: next });
    if (state === "active" && this.callConsented) void this.openCallMic();
    if (state === "idle") {
      this.callConsented = false;
      this.releaseCallMic();
    }
    if (prev.state !== next.state) this.emit({ type: "call", prev, next });
  }

  /** The connection to the server dropped while a call was ringing/active: it is over (the server ends it too). */
  private dropCall(reason: string) {
    const prev = this.snap.call;
    this.callConsented = false;
    this.releaseCallMic();
    if (prev.state === "idle") return;
    const next: CallInfo = { ...prev, state: "idle", durationS: null, lastEndReason: reason };
    this.set({ call: next });
    this.emit({ type: "call", prev, next });
  }

  /** "Speak to a person": the phone user's own request is their consent for the call microphone. */
  requestCall(): boolean {
    if (this.snap.call.state !== "idle") return false;
    this.callConsented = true;
    if (!this.send({ type: "call_request" })) {
      this.callConsented = false;
      this.emit({ type: "call-error", code: "offline", message: "not connected" });
      return false;
    }
    return true;
  }

  /** Accept an incoming call from the dashboard (affirmative user action => consent for the microphone). */
  acceptCall(): boolean {
    const c = this.snap.call;
    if (c.state !== "ringing" || c.initiator !== "operator") return false;
    this.callConsented = true;
    return this.send({ type: "call_accept" });
  }

  declineCall(): boolean {
    this.callConsented = false;
    return this.send({ type: "call_decline" });
  }

  /** End (or cancel a ringing request). The microphone is released locally at once, not after the server replies. */
  endCall(): boolean {
    this.callConsented = false;
    this.releaseCallMic();
    return this.send({ type: "call_end" });
  }

  setCallMuted(muted: boolean): void {
    this.userMuted = muted;
    this.applyMic();
  }

  /** While the user records an AI question during a call, the call microphone is paused (and the helper told). */
  pauseCallMicForAi(paused: boolean): void {
    if (this.aiPaused === paused) return;
    this.aiPaused = paused;
    this.applyMic();
  }

  private applyMic() {
    const tr = this.micStream?.getAudioTracks()[0];
    const off = this.userMuted || this.aiPaused;
    if (tr) tr.enabled = !off;
    if (this.micStream) this.set({ callMic: this.aiPaused ? "paused-for-ai" : this.userMuted ? "muted" : "on" });
    if (this.snap.call.state === "active") this.send({ type: "mute", muted: off });
  }

  private async openCallMic() {
    if (this.micStream || !this.audioTx || this.snap.callMic === "starting") return;
    const tx = this.audioTx;
    this.set({ callMic: "starting" });
    let s: MediaStream;
    try {
      s = await this.deps.getUserMedia(CALL_MIC_CONSTRAINTS);
    } catch (e) {
      const kind = classifyMediaError(e);
      try {
        if (kind === "denied") throw e;
        s = await this.deps.getUserMedia({ audio: true, video: false }); // constraints not supported
      } catch {
        this.set({ callMic: "denied" });
        this.emit({ type: "call-mic-denied" });
        return;
      }
    }
    // the call may have ended (or the user declined/stopped) while the permission prompt was open
    if (this.stopped || this.snap.call.state !== "active" || !this.callConsented || this.audioTx !== tx) {
      s.getTracks().forEach((t) => t.stop());
      if ((this.snap.callMic as CallMicState) === "starting") this.set({ callMic: "off" });
      return;
    }
    this.micStream = s;
    const tr = s.getAudioTracks()[0] ?? null;
    try {
      await tx.sender.replaceTrack(tr);
    } catch {
      /* transceiver closed meanwhile */
    }
    this.applyMic();
  }

  /** Detach and stop the call microphone. `resetMute` is false for a media restart inside the same call. */
  private releaseCallMic(resetMute = true) {
    const s = this.micStream;
    this.micStream = null;
    if (this.audioTx && (s || this.audioTx.sender.track)) {
      try {
        void this.audioTx.sender.replaceTrack(null).catch(() => undefined);
      } catch {
        /* closed */
      }
    }
    s?.getTracks().forEach((t) => t.stop());
    if (resetMute) {
      this.userMuted = false;
      this.aiPaused = false;
    }
    if (this.snap.callMic !== "off" && this.snap.callMic !== "denied") this.set({ callMic: "off" });
    else if (this.snap.callMic === "denied" && this.snap.call.state !== "active") this.set({ callMic: "off" });
  }
}
