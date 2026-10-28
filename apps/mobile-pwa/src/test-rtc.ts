/**
 * Deterministic WebRTC / WebSocket / getUserMedia test doubles (unit tests only - the real browser path is
 * covered by the Playwright E2E against a real aiortc backend).
 */
import { vi } from "vitest";

export class FakeTrack {
  readyState: "live" | "ended" = "live";
  enabled = true;
  onended: (() => void) | null = null;
  contentHint = "";
  constructor(
    public kind: "audio" | "video",
    public id = `${kind}-${Math.random().toString(36).slice(2, 8)}`,
  ) {}
  stop() {
    this.readyState = "ended";
  }
}

export class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
}

export class FakeSender {
  params: { encodings: { maxBitrate?: number; maxFramerate?: number }[] } = { encodings: [{}] };
  replaceTrack = vi.fn(async (t: FakeTrack | null) => {
    this.track = t;
  });
  setParameters = vi.fn(async (p: FakeSender["params"]) => {
    this.params = p;
  });
  constructor(public track: FakeTrack | null) {}
  getParameters() {
    return JSON.parse(JSON.stringify(this.params)) as FakeSender["params"];
  }
}

export class FakeTransceiver {
  sender: FakeSender;
  constructor(
    public kind: string,
    public direction: string,
  ) {
    this.sender = new FakeSender(null);
  }
}

export class FakePC {
  static instances: FakePC[] = [];
  connectionState: RTCPeerConnectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  senders: FakeSender[] = [];
  transceivers: FakeTransceiver[] = [];
  closed = false;
  onicecandidate: ((e: { candidate: { toJSON: () => unknown } | null }) => void) | null = null;
  ontrack: ((e: { track: FakeTrack; streams: FakeStream[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  stats: Record<string, unknown>[] = [];
  constructor(public config: RTCConfiguration) {
    FakePC.instances.push(this);
  }
  addTrack(track: FakeTrack) {
    const s = new FakeSender(track);
    this.senders.push(s);
    return s;
  }
  addTransceiver(kind: string, init: { direction: string }) {
    const t = new FakeTransceiver(kind, init.direction);
    this.transceivers.push(t);
    return t;
  }
  getSenders() {
    return [...this.senders, ...this.transceivers.map((t) => t.sender)];
  }
  async createOffer() {
    return { type: "offer", sdp: `v=0\r\nfake-offer-${FakePC.instances.indexOf(this)}\r\nm=video\r\nm=audio\r\n` };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
  }
  async getStats() {
    return new Map(this.stats.map((s, i) => [String(i), s]));
  }
  close() {
    this.closed = true;
    this.connectionState = "closed";
  }
  // --- test controls
  setState(s: RTCPeerConnectionState) {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
  candidate(c: Record<string, unknown> | null) {
    this.onicecandidate?.({ candidate: c ? { toJSON: () => c } : null });
  }
  remoteAudio() {
    const tr = new FakeTrack("audio");
    this.ontrack?.({ track: tr, streams: [new FakeStream([tr])] });
    return tr;
  }
}

export class FakeWS {
  static instances: FakeWS[] = [];
  static OPEN = 1;
  readyState = 0;
  bufferedAmount = 0;
  binaryType = "blob";
  sent: string[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason?: string }) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }
  // --- test controls
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  get messages(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s));
  }
  sentOfType(type: string) {
    return this.messages.filter((m) => m.type === type);
  }
  static signal(): FakeWS[] {
    return FakeWS.instances.filter((w) => w.url.includes("/api/v1/rtc/signal"));
  }
  static lastSignal(): FakeWS {
    const s = FakeWS.signal();
    return s[s.length - 1]!;
  }
  static events(): FakeWS[] {
    return FakeWS.instances.filter((w) => w.url.includes("/api/v1/events"));
  }
  static reset() {
    FakeWS.instances = [];
  }
}

/** getUserMedia double: camera and microphone tracks; records every call. */
export function fakeGetUserMedia(opts: { denyAudio?: boolean } = {}) {
  const streams: { constraints: MediaStreamConstraints; stream: FakeStream }[] = [];
  const fn = vi.fn(async (c: MediaStreamConstraints) => {
    if (c.audio && !c.video && opts.denyAudio) throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
    const tracks: FakeTrack[] = [];
    if (c.video) tracks.push(new FakeTrack("video"));
    if (c.audio) tracks.push(new FakeTrack("audio"));
    const stream = new FakeStream(tracks);
    streams.push({ constraints: c, stream });
    return stream as unknown as MediaStream;
  });
  return { fn, streams };
}

export const ready = (extra: Record<string, unknown> = {}) => ({
  type: "ready",
  role: "phone",
  conn_id: "c1",
  ice_servers: [],
  operator_name: "your helper",
  call: { state: "idle", initiator: null, duration_s: null, last_end_reason: null },
  phone: {},
  ...extra,
});

export const callState = (state: "idle" | "ringing" | "active", initiator: "phone" | "operator" | null, last_end_reason: string | null = null) => ({
  type: "call_state",
  state,
  initiator,
  duration_s: state === "active" ? 0 : null,
  last_end_reason,
  operator_name: "your helper",
});

/** let pending promise callbacks (offer -> setLocalDescription -> send) run */
export async function flush(n = 6) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}
