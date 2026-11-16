/**
 * Operator-side WebRTC client for one session (dashboard <-> Python server, see backend/app/api/routes_rtc.py).
 *
 * - Signaling: authenticated WebSocket (wss on https). Token is the first message, never in the URL.
 * - Media: one RTCPeerConnection; video recvonly (the server relays the phone camera, or a dark placeholder
 *   while the phone is not connected) and audio sendrecv (operator mic <-> phone voice, forwarded by the
 *   server ONLY while a human call is active).
 * - The dashboard always offers; a new offer replaces the server-side connection (used for reconnects).
 * - The operator microphone is captured ONLY from an explicit user action (callUser / acceptCall) and is
 *   released (replaceTrack(null) + track.stop()) when the call ends for any reason.
 *
 * Framework-free so it can be unit-tested with mocked WebSocket / RTCPeerConnection / getUserMedia.
 */

export type RtcConn =
  | "idle"
  | "connecting"
  | "waiting_phone"
  | "live"
  | "reconnecting"
  | "disconnected"
  | "ended"
  | "error";
export type CallPhase = "idle" | "ringing" | "active";
export type CallRole = "phone" | "operator";

export interface CallSnapshot {
  state: CallPhase;
  initiator: CallRole | null;
  duration_s: number | null;
  last_end_reason: string | null;
  operator_name?: string;
}
export interface PhonePresence {
  connected: boolean;
  connection: string | null;
  video_live: boolean;
  mic_muted: boolean | null;
}
export interface InboundVideoStats {
  fps: number | null;
  width: number | null;
  height: number | null;
  jitterMs: number | null;
  packetsLost: number | null;
  packetsReceived: number | null;
  framesDecoded: number | null;
  framesDropped: number | null;
  codec: string | null;
}
export interface InboundAudioStats {
  level: number | null;
  totalEnergy: number | null;
  jitterMs: number | null;
  packetsLost: number | null;
}
export interface RtcStats {
  at: number;
  video: InboundVideoStats | null;
  audio: InboundAudioStats | null;
  rttMs: number | null;
}
export type MicStatus = "off" | "requesting" | "live" | "denied" | "unavailable" | "error";
export interface MicState {
  status: MicStatus;
  muted: boolean;
  deviceId: string | null;
  label: string | null;
  error: string | null;
}
export interface RtcError {
  code: string;
  message: string;
}
export interface RtcSnapshot {
  conn: RtcConn;
  pcState: string;
  signaling: "closed" | "open";
  connId: string | null;
  call: CallSnapshot;
  /** Date.now() when `call` was received; duration = call.duration_s + (now - callReceivedAt). */
  callReceivedAt: number;
  /** True when THIS dashboard connection placed or accepted the current call. */
  ownsCall: boolean;
  phone: PhonePresence | null;
  operators: number;
  mic: MicState;
  error: RtcError | null;
  attempt: number;
  nextRetryMs: number | null;
  videoStream: MediaStream | null;
  audioStream: MediaStream | null;
  stats: RtcStats | null;
  /** Reason the session can no longer be watched (ended/erased), if any. */
  endedReason: string | null;
  /** Phone GPS position, only if the user turned location sharing on (or raised an emergency). */
  location: PhoneLocation | null;
  /** Date.now() of the user's last spoken "emergency", if any (cleared by the helper). */
  emergencyAt: number | null;
}

export interface PhoneLocation {
  lat: number;
  lon: number;
  acc_m: number | null;
  heading: number | null;
  time: string;
}

export interface RtcDeps {
  createWebSocket: (url: string) => WebSocket;
  createPeerConnection: (cfg: RTCConfiguration) => RTCPeerConnection;
  getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>;
  createMediaStream: (tracks: MediaStreamTrack[]) => MediaStream;
  createAudioContext: (() => AudioContext) | null;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (t: ReturnType<typeof setTimeout>) => void;
  setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval: (t: ReturnType<typeof setInterval>) => void;
}

export function defaultDeps(): RtcDeps {
  const AC =
    typeof window !== "undefined"
      ? (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  return {
    createWebSocket: (url) => new WebSocket(url),
    createPeerConnection: (cfg) => new RTCPeerConnection(cfg),
    getUserMedia: (c) => {
      if (!navigator.mediaDevices?.getUserMedia)
        return Promise.reject(
          Object.assign(new Error("getUserMedia unavailable"), { name: "NotSupportedError" }),
        );
      return navigator.mediaDevices.getUserMedia(c);
    },
    createMediaStream: (tracks) => new MediaStream(tracks),
    createAudioContext: AC ? () => new AC() : null,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (t) => clearTimeout(t),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (t) => clearInterval(t),
  };
}

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 15_000;
export const backoffDelay = (attempt: number) => Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);

/** Audio constraints for human voice (echo cancellation matters: the operator may not use a headset). */
export const VOICE_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

const IDLE_CALL: CallSnapshot = { state: "idle", initiator: null, duration_s: null, last_end_reason: null };
const MIC_OFF: MicState = { status: "off", muted: false, deviceId: null, label: null, error: null };

/** Human-readable reason a call ended (server `last_end_reason`). */
export function endReasonText(reason: string | null | undefined): string | null {
  if (!reason) return null;
  const map: Record<string, string> = {
    declined: "The user declined the call.",
    no_answer: "No answer: the call request timed out.",
    "hangup:phone": "The user ended the call.",
    "hangup:operator": "The call was ended from the dashboard.",
    phone_disconnected: "The phone disconnected, so the call ended.",
    operator_disconnected: "The dashboard connection dropped, so the call ended.",
  };
  return map[reason] ?? `Call ended (${reason.replace(/[_:]/g, " ")}).`;
}

function micErrorFrom(e: unknown): { status: MicStatus; error: string } {
  const name = (e as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError")
    return {
      status: "denied",
      error:
        "Microphone access was blocked. Allow the microphone for this site in the browser's address bar, then try again.",
    };
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError")
    return {
      status: "unavailable",
      error: "No microphone was found. Connect a microphone or headset and try again.",
    };
  if (name === "NotReadableError" || name === "TrackStartError")
    return {
      status: "error",
      error: "The microphone is in use by another application or could not be started.",
    };
  if (name === "NotSupportedError") {
    const secure = typeof window === "undefined" || window.isSecureContext !== false;
    return secure
      ? {
          status: "denied",
          error:
            "The browser did not allow microphone access on this page. Check the site's microphone permission, then try again.",
        }
      : {
          status: "unavailable",
          error: "Microphone capture needs a secure page: open the dashboard over HTTPS.",
        };
  }
  return {
    status: "error",
    error: `The microphone could not be started${(e as Error)?.message ? `: ${(e as Error).message}` : ""}.`,
  };
}

type Listener = () => void;

export class OperatorRtc {
  private deps: RtcDeps;
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private audioTx: RTCRtpTransceiver | null = null;
  private micStream: MediaStream | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private analyserBuf: Float32Array | null = null;
  private iceServers: RTCIceServer[] = [];
  private stopped = true;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private discTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private negotiation = 0;
  private pendingOwn = false;
  private lastVideo: { t: number; frames: number } | null = null;
  private listeners = new Set<Listener>();
  private snap: RtcSnapshot;

  constructor(
    private readonly opts: { sessionId: string; url: string; getToken: () => string | null },
    deps: Partial<RtcDeps> = {},
  ) {
    this.deps = { ...defaultDeps(), ...deps };
    this.snap = {
      conn: "idle",
      pcState: "new",
      signaling: "closed",
      connId: null,
      call: IDLE_CALL,
      callReceivedAt: Date.now(),
      ownsCall: false,
      phone: null,
      operators: 0,
      mic: MIC_OFF,
      error: null,
      attempt: 0,
      nextRetryMs: null,
      videoStream: null,
      audioStream: null,
      stats: null,
      endedReason: null,
      location: null,
      emergencyAt: null,
    };
  }

  // ------------------------------------------------------------------ store
  /** The helper has seen the emergency alert. */
  clearEmergency(): void {
    this.set({ emergencyAt: null });
  }

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): RtcSnapshot => this.snap;
  private set(patch: Partial<RtcSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.snap.conn = this.deriveConn();
    for (const l of this.listeners) l();
  }
  private deriveConn(): RtcConn {
    const s = this.snap;
    if (s.endedReason) return "ended";
    if (s.conn === "error" && s.error && s.nextRetryMs === null) return "error";
    if (this.stopped) return s.conn === "idle" ? "idle" : "disconnected";
    if (s.signaling !== "open") return s.attempt > 0 ? "reconnecting" : "connecting";
    if (s.pcState === "connected") return s.phone?.video_live ? "live" : "waiting_phone";
    if (s.pcState === "failed" || s.pcState === "disconnected") return "reconnecting";
    return s.attempt > 0 ? "reconnecting" : "connecting";
  }

  // ------------------------------------------------------------------ lifecycle
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.set({ conn: "connecting", attempt: 0, error: null, endedReason: null });
    this.openSocket();
    this.statsTimer = this.deps.setInterval(() => void this.pollStats(), 1000);
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) this.deps.clearTimeout(this.retryTimer);
    if (this.discTimer) this.deps.clearTimeout(this.discTimer);
    if (this.statsTimer) this.deps.clearInterval(this.statsTimer);
    this.retryTimer = this.discTimer = this.statsTimer = null;
    this.releaseMic();
    this.closePc();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close(1000, "viewer left");
      } catch {
        /* already closed */
      }
    }
    this.set({
      signaling: "closed",
      pcState: "closed",
      videoStream: null,
      audioStream: null,
      stats: null,
      nextRetryMs: null,
      call: IDLE_CALL,
      ownsCall: false,
    });
  }

  private openSocket() {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = this.deps.createWebSocket(this.opts.url);
    } catch (e) {
      this.scheduleReconnect({
        code: "ws_failed",
        message: (e as Error).message || "could not open the signaling connection",
      });
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: this.opts.getToken(), session_id: this.opts.sessionId }));
    };
    ws.onmessage = (m: MessageEvent) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(m.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      void this.onMessage(msg);
    };
    ws.onclose = (ev: CloseEvent) => this.onSocketClose(ev?.code ?? 1006, ev?.reason ?? "");
  }

  private onSocketClose(code: number, reason: string) {
    this.ws = null;
    this.releaseMic();
    this.closePc();
    this.set({ signaling: "closed", pcState: "closed", ownsCall: false, call: IDLE_CALL });
    if (this.stopped) return;
    const fatal: Record<number, RtcError> = {
      4401: {
        code: "unauthorized",
        message: "The dashboard sign-in was not accepted for live video. Sign in again.",
      },
      4403: {
        code: "forbidden_origin",
        message: "The server refused this dashboard's origin for live video.",
      },
      4404: { code: "session_not_found", message: "This session no longer exists." },
    };
    if (code === 4409) {
      this.set({ endedReason: "session_ended", nextRetryMs: null });
      this.halt();
      return;
    }
    if (fatal[code]) {
      this.halt();
      this.set({ conn: "error", error: fatal[code], nextRetryMs: null });
      return;
    }
    if (code === 4429) {
      this.scheduleReconnect({
        code: "too_many_viewers",
        message: "Too many dashboards are watching this session. Retrying.",
      });
      return;
    }
    this.scheduleReconnect(
      reason ? { code: "signal_closed", message: `Signaling connection closed (${reason}).` } : null,
    );
  }

  private halt() {
    this.stopped = true;
    if (this.statsTimer) this.deps.clearInterval(this.statsTimer);
    this.statsTimer = null;
  }

  private scheduleReconnect(err: RtcError | null) {
    if (this.stopped) return;
    const delay = backoffDelay(this.snap.attempt);
    this.set({ attempt: this.snap.attempt + 1, nextRetryMs: delay, error: err ?? this.snap.error });
    if (this.retryTimer) this.deps.clearTimeout(this.retryTimer);
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      this.set({ nextRetryMs: null });
      this.openSocket();
    }, delay);
  }

  /** Reconnect immediately (user pressed "Reconnect now"). */
  reconnectNow() {
    if (this.snap.endedReason) return;
    if (this.stopped) {
      this.start();
      return;
    }
    if (this.retryTimer) {
      this.deps.clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.set({ nextRetryMs: null });
      this.openSocket();
    } else if (this.ws && this.snap.signaling === "open") void this.negotiate();
  }

  private send(msg: Record<string, unknown>): boolean {
    const ws = this.ws;
    if (!ws || this.snap.signaling !== "open") return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------------ signaling messages
  private async onMessage(msg: Record<string, unknown>) {
    switch (msg.type) {
      case "ready": {
        this.iceServers = (msg.ice_servers as RTCIceServer[] | undefined) ?? [];
        this.set({
          signaling: "open",
          connId: (msg.conn_id as string) ?? null,
          call: {
            ...IDLE_CALL,
            ...((msg.call as CallSnapshot) ?? {}),
            operator_name: msg.operator_name as string | undefined,
          },
          callReceivedAt: Date.now(),
          phone: (msg.phone as PhonePresence) ?? null,
          // the position the phone already shares, so a helper who opens the page late sees it at once
          location: (msg.location as PhoneLocation | null) ?? null,
          error: null,
        });
        await this.negotiate();
        break;
      }
      case "answer": {
        const pc = this.pc;
        if (!pc || typeof msg.sdp !== "string") return;
        try {
          await pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
        } catch (e) {
          this.set({
            error: {
              code: "bad_answer",
              message: `Could not apply the server answer (${(e as Error).name || "error"}).`,
            },
          });
          this.renegotiateLater();
        }
        break;
      }
      case "candidate": {
        // The server's answer already carries its candidates; accept trickled ones too, if ever sent.
        const c = msg.candidate as RTCIceCandidateInit | undefined;
        if (c && this.pc) await this.pc.addIceCandidate(c).catch(() => undefined);
        break;
      }
      case "presence":
        this.set({ phone: (msg.phone as PhonePresence) ?? null, operators: Number(msg.operators ?? 0) });
        break;
      case "location":
        this.set({ location: (msg.location as PhoneLocation | null) ?? null });
        break;
      case "emergency":
        this.set({
          emergencyAt: Date.now(),
          location: (msg.location as PhoneLocation | null) ?? this.snap.location,
        });
        break;
      case "call_state":
        this.onCallState(msg as unknown as CallSnapshot);
        break;
      case "mute":
        if (msg.role === "phone" && this.snap.phone)
          this.set({ phone: { ...this.snap.phone, mic_muted: Boolean(msg.muted) } });
        break;
      case "connection":
        // server-side view of our peer connection; informative only (our own pc state is authoritative)
        break;
      case "error": {
        const err = { code: String(msg.code ?? "error"), message: String(msg.message ?? "error") };
        this.set({ error: err });
        if (err.code === "call_not_allowed" && this.snap.call.state === "idle") {
          this.pendingOwn = false;
          this.releaseMic();
        }
        break;
      }
      case "closed": {
        const reason = String(msg.reason ?? "closed");
        if (reason === "session_ended" || reason === "session_erased") {
          this.set({ endedReason: reason });
          this.stop();
        }
        break;
      }
      default:
        break;
    }
  }

  private onCallState(c: CallSnapshot) {
    const prev = this.snap.call;
    const call: CallSnapshot = { ...IDLE_CALL, ...c, operator_name: c.operator_name ?? prev.operator_name };
    let ownsCall = this.snap.ownsCall;
    if (call.state === "idle") {
      ownsCall = false;
      this.pendingOwn = false;
      this.releaseMic();
    } else if (this.pendingOwn) {
      // our own request turned into "ringing", or our accept turned into "active"
      if ((call.state === "ringing" && call.initiator === "operator") || call.state === "active")
        ownsCall = true;
      if (call.state === "active") this.pendingOwn = false;
    } else if (call.state === "ringing" && call.initiator === "phone") {
      ownsCall = false;
    }
    if (call.state === "active" && !ownsCall) this.releaseMic(); // another dashboard took the call
    this.set({
      call,
      callReceivedAt: Date.now(),
      ownsCall,
      error: call.state !== prev.state ? null : this.snap.error,
    });
  }

  // ------------------------------------------------------------------ negotiation
  private closePc() {
    const pc = this.pc;
    this.pc = null;
    this.audioTx = null;
    this.lastVideo = null;
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        /* ignore */
      }
    }
  }

  private async negotiate() {
    if (this.stopped || !this.ws) return;
    const gen = ++this.negotiation;
    if (this.discTimer) this.deps.clearTimeout(this.discTimer);
    this.discTimer = null;
    this.closePc();
    const pc = this.deps.createPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    pc.addTransceiver("video", { direction: "recvonly" });
    this.audioTx = pc.addTransceiver("audio", { direction: "sendrecv" });
    if (this.micTrack) await this.audioTx.sender.replaceTrack(this.micTrack).catch(() => undefined);
    pc.ontrack = (e: RTCTrackEvent) => {
      if (this.pc !== pc) return;
      const stream = this.deps.createMediaStream([e.track]);
      if (e.track.kind === "video") this.set({ videoStream: stream });
      else if (e.track.kind === "audio") this.set({ audioStream: stream });
    };
    pc.onicecandidate = (e: RTCPeerConnectionIceEvent) => {
      if (this.pc !== pc) return;
      if (e.candidate) this.send({ type: "candidate", candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      const st = pc.connectionState;
      if (st === "connected") {
        if (this.discTimer) this.deps.clearTimeout(this.discTimer);
        this.discTimer = null;
        this.set({ pcState: st, attempt: 0, nextRetryMs: null, error: null });
        return;
      }
      this.set({ pcState: st });
      if (st === "failed") this.renegotiateLater();
      else if (st === "disconnected") {
        // transient on Wi-Fi hiccups; give ICE a few seconds to recover before replacing the connection
        if (this.discTimer) this.deps.clearTimeout(this.discTimer);
        this.discTimer = this.deps.setTimeout(() => {
          this.discTimer = null;
          if (this.pc === pc && pc.connectionState !== "connected") this.renegotiateLater();
        }, 4000);
      }
    };
    this.set({ pcState: "connecting", videoStream: null, audioStream: null });
    try {
      const offer = await pc.createOffer();
      if (gen !== this.negotiation) return;
      await pc.setLocalDescription(offer);
      if (gen !== this.negotiation) return;
      this.send({ type: "offer", sdp: pc.localDescription?.sdp ?? offer.sdp });
    } catch (e) {
      this.set({
        error: {
          code: "offer_failed",
          message: `Could not create the WebRTC offer (${(e as Error).name || "error"}).`,
        },
      });
      this.renegotiateLater();
    }
  }

  /** Replace the peer connection after a backoff delay (signaling stays up). */
  private renegotiateLater() {
    if (this.stopped) return;
    const delay = backoffDelay(this.snap.attempt);
    this.set({ attempt: this.snap.attempt + 1, nextRetryMs: delay });
    if (this.retryTimer) this.deps.clearTimeout(this.retryTimer);
    this.retryTimer = this.deps.setTimeout(() => {
      this.retryTimer = null;
      this.set({ nextRetryMs: null });
      if (this.ws && this.snap.signaling === "open") void this.negotiate();
      else this.openSocket();
    }, delay);
  }

  // ------------------------------------------------------------------ human call
  /** Operator calls the phone user. Must be called from a click handler (captures the microphone). */
  async callUser(): Promise<boolean> {
    if (this.snap.call.state !== "idle") return false;
    if (!this.snap.phone?.connected) {
      this.set({
        error: {
          code: "phone_not_connected",
          message: "The phone is not connected to this session, so it cannot be called.",
        },
      });
      return false;
    }
    if (!(await this.acquireMic())) return false;
    this.pendingOwn = true;
    if (!this.send({ type: "call_request" })) {
      this.pendingOwn = false;
      this.releaseMic();
      this.set({
        error: {
          code: "not_connected",
          message: "Not connected to the server. Wait for the connection to come back.",
        },
      });
      return false;
    }
    return true;
  }

  /** Accept the phone user's request. Must be called from a click handler (captures the microphone). */
  async acceptCall(): Promise<boolean> {
    const c = this.snap.call;
    if (c.state !== "ringing" || c.initiator !== "phone") return false;
    if (!(await this.acquireMic())) return false;
    this.pendingOwn = true;
    if (!this.send({ type: "call_accept" })) {
      this.pendingOwn = false;
      this.releaseMic();
      return false;
    }
    return true;
  }

  declineCall() {
    if (this.snap.call.state === "ringing" && this.snap.call.initiator === "phone")
      this.send({ type: "call_decline" });
  }

  /** Hang up an active call, or cancel our own ringing request. Releases the microphone immediately. */
  hangUp() {
    if (this.snap.call.state !== "idle") this.send({ type: "call_end" });
    this.pendingOwn = false;
    this.releaseMic();
  }

  setMuted(muted: boolean) {
    if (this.micTrack) this.micTrack.enabled = !muted;
    this.send({ type: "mute", muted });
    this.set({ mic: { ...this.snap.mic, muted } });
  }

  clearError() {
    this.set({ error: null });
  }

  /** Switch the microphone input while keeping the call (replaceTrack, no renegotiation). */
  async switchInput(deviceId: string): Promise<boolean> {
    if (!this.micTrack) {
      this.set({ mic: { ...this.snap.mic, deviceId } });
      return true;
    }
    let stream: MediaStream;
    try {
      stream = await this.deps.getUserMedia({
        audio: { ...VOICE_CONSTRAINTS, deviceId: { exact: deviceId } },
      });
    } catch (e) {
      const m = micErrorFrom(e);
      this.set({ mic: { ...this.snap.mic, error: m.error } });
      return false;
    }
    const track = stream.getAudioTracks()[0];
    if (!track) return false;
    track.enabled = !this.snap.mic.muted;
    await this.audioTx?.sender.replaceTrack(track).catch(() => undefined);
    const old = this.micStream;
    this.micStream = stream;
    this.micTrack = track;
    old?.getTracks().forEach((t) => t.stop());
    this.setupAnalyser(stream);
    this.set({
      mic: {
        ...this.snap.mic,
        deviceId: track.getSettings?.().deviceId ?? deviceId,
        label: track.label || null,
        error: null,
      },
    });
    return true;
  }

  private async acquireMic(): Promise<boolean> {
    if (this.micTrack && this.micTrack.readyState !== "ended") return true;
    this.set({ mic: { ...MIC_OFF, status: "requesting", deviceId: this.snap.mic.deviceId } });
    const preferred = this.snap.mic.deviceId;
    let stream: MediaStream | null = null;
    try {
      stream = await this.deps.getUserMedia({
        audio: preferred ? { ...VOICE_CONSTRAINTS, deviceId: { exact: preferred } } : VOICE_CONSTRAINTS,
      });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "OverconstrainedError" || name === "TypeError" || name === "NotFoundError") {
        try {
          stream = await this.deps.getUserMedia({ audio: true }); // fallback: browser without these constraints / device gone
        } catch (e2) {
          const m = micErrorFrom(e2);
          this.set({ mic: { ...MIC_OFF, status: m.status, error: m.error } });
          return false;
        }
      } else {
        const m = micErrorFrom(e);
        this.set({ mic: { ...MIC_OFF, status: m.status, error: m.error } });
        return false;
      }
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      this.set({
        mic: { ...MIC_OFF, status: "unavailable", error: "The browser returned no microphone track." },
      });
      return false;
    }
    if (this.stopped) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    this.micStream = stream;
    this.micTrack = track;
    track.onended = () => {
      if (this.micTrack === track) {
        this.set({
          mic: {
            ...this.snap.mic,
            status: "error",
            error: "The microphone stopped (unplugged or disabled).",
          },
        });
      }
    };
    await this.audioTx?.sender.replaceTrack(track).catch(() => undefined);
    this.setupAnalyser(stream);
    if (this.snap.mic.muted) this.send({ type: "mute", muted: false });
    this.set({
      mic: {
        status: "live",
        muted: false,
        deviceId: track.getSettings?.().deviceId ?? preferred,
        label: track.label || null,
        error: null,
      },
    });
    return true;
  }

  private releaseMic() {
    const hadMic = !!this.micTrack;
    void this.audioTx?.sender.replaceTrack(null).catch(() => undefined);
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micTrack?.stop();
    this.micStream = null;
    this.micTrack = null;
    this.analyser = null;
    this.analyserBuf = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    if (hadMic && this.snap.mic.muted) this.send({ type: "mute", muted: false });
    if (hadMic || this.snap.mic.status === "live" || this.snap.mic.status === "requesting")
      this.set({ mic: { ...MIC_OFF, deviceId: this.snap.mic.deviceId } });
  }

  /** True while the operator microphone track exists and is not stopped. Exposed for tests/diagnostics. */
  micActive(): boolean {
    return !!this.micTrack && this.micTrack.readyState !== "ended";
  }

  private setupAnalyser(stream: MediaStream) {
    if (!this.deps.createAudioContext) return;
    try {
      if (!this.audioCtx) this.audioCtx = this.deps.createAudioContext();
      void this.audioCtx.resume?.().catch(() => undefined);
      const src = this.audioCtx.createMediaStreamSource(stream);
      const an = this.audioCtx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      this.analyser = an;
      this.analyserBuf = new Float32Array(an.fftSize);
    } catch {
      this.analyser = null;
    }
  }

  /** Measured RMS level (0..1) of the local microphone, or null when not measurable. */
  micLevel(): number | null {
    if (!this.analyser || !this.analyserBuf || !this.micTrack) return null;
    if (!this.micTrack.enabled) return 0;
    this.analyser.getFloatTimeDomainData(this.analyserBuf);
    let sum = 0;
    for (const v of this.analyserBuf) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.analyserBuf.length) * 3);
  }

  // ------------------------------------------------------------------ stats
  private async pollStats() {
    const pc = this.pc;
    if (!pc || typeof pc.getStats !== "function") return;
    let report: RTCStatsReport;
    try {
      report = await pc.getStats();
    } catch {
      return;
    }
    if (pc !== this.pc) return;
    this.set({ stats: parseStats(report, this.lastVideo, (lv) => (this.lastVideo = lv)) });
  }
}

type AnyStat = Record<string, unknown> & { type: string; id: string };
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Extract measured inbound video/audio and RTT values from getStats(). Missing values stay null ("not available"). */
export function parseStats(
  report: RTCStatsReport | Map<string, AnyStat>,
  last: { t: number; frames: number } | null = null,
  remember: (lv: { t: number; frames: number }) => void = () => undefined,
): RtcStats {
  const all: AnyStat[] = [];
  report.forEach((s: unknown) => all.push(s as AnyStat));
  const byId = new Map(all.map((s) => [s.id, s]));
  const inV = all.find((s) => s.type === "inbound-rtp" && (s.kind === "video" || s.mediaType === "video"));
  const inA = all.find((s) => s.type === "inbound-rtp" && (s.kind === "audio" || s.mediaType === "audio"));
  let video: InboundVideoStats | null = null;
  if (inV) {
    const frames = num(inV.framesDecoded);
    const t = num(inV.timestamp) ?? Date.now();
    let fps = num(inV.framesPerSecond);
    if (fps === null && frames !== null && last && t > last.t)
      fps = Math.round(((frames - last.frames) * 1000) / (t - last.t));
    if (frames !== null) remember({ t, frames });
    const codec = inV.codecId ? byId.get(String(inV.codecId)) : undefined;
    const jitter = num(inV.jitter);
    video = {
      fps,
      width: num(inV.frameWidth),
      height: num(inV.frameHeight),
      jitterMs: jitter !== null ? Math.round(jitter * 1000 * 10) / 10 : null,
      packetsLost: num(inV.packetsLost),
      packetsReceived: num(inV.packetsReceived),
      framesDecoded: frames,
      framesDropped: num(inV.framesDropped),
      codec: codec ? String(codec.mimeType ?? "").replace(/^video\//, "") || null : null,
    };
  }
  let audio: InboundAudioStats | null = null;
  if (inA) {
    const jitter = num(inA.jitter);
    audio = {
      level: num(inA.audioLevel),
      totalEnergy: num(inA.totalAudioEnergy),
      jitterMs: jitter !== null ? Math.round(jitter * 1000 * 10) / 10 : null,
      packetsLost: num(inA.packetsLost),
    };
  }
  let rtt: number | null = null;
  const transport = all.find((s) => s.type === "transport" && s.selectedCandidatePairId);
  const pair =
    (transport ? byId.get(String(transport.selectedCandidatePairId)) : undefined) ??
    all.find((s) => s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || s.selected));
  if (pair) {
    const r = num(pair.currentRoundTripTime);
    if (r !== null) rtt = Math.round(r * 1000);
  }
  return { at: Date.now(), video, audio, rttMs: rtt };
}
