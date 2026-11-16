import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backoffDelay, OperatorRtc, parseStats, type RtcDeps } from "../lib/rtc";
import { rtcFactory } from "../lib/useRtc";
import { mockApi, renderApp, session } from "./utils";

// ---------------------------------------------------------------------------------------------- mocks
class MockWS {
  static all: MockWS[] = [];
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  closed = false;
  constructor(public url: string) {
    MockWS.all.push(this);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d) as Record<string, unknown>);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  async recv(msg: Record<string, unknown>) {
    await act(async () => {
      this.onmessage?.({ data: JSON.stringify(msg) });
      await flush();
    });
  }
  serverClose(code: number, reason = "") {
    act(() => this.onclose?.({ code, reason }));
  }
  types() {
    return this.sent.map((m) => m.type ?? "hello");
  }
}

class MockTrack {
  enabled = true;
  readyState: "live" | "ended" = "live";
  label = "Mock headset mic";
  onended: (() => void) | null = null;
  constructor(public kind: string) {}
  stop = vi.fn(() => {
    this.readyState = "ended";
  });
  getSettings() {
    return { deviceId: "mic-1" };
  }
}
class MockSender {
  track: unknown = null;
  replaceTrack = vi.fn(async (t: unknown) => {
    this.track = t;
  });
}
class MockPC {
  static all: MockPC[] = [];
  transceivers: { kind: string; direction: string; sender: MockSender }[] = [];
  connectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  ontrack: ((e: { track: MockTrack }) => void) | null = null;
  onicecandidate: ((e: { candidate: { toJSON: () => unknown } | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  stats = new Map<string, Record<string, unknown>>();
  setRemoteDescription = vi.fn(async () => undefined);
  addIceCandidate = vi.fn(async () => undefined);
  close = vi.fn();
  constructor(public cfg: unknown) {
    MockPC.all.push(this);
  }
  addTransceiver(kind: string, init: { direction: string }) {
    const tx = { kind, direction: init.direction, sender: new MockSender() };
    this.transceivers.push(tx);
    return tx;
  }
  async createOffer() {
    return { type: "offer", sdp: `v=0\r\nm=video\r\nm=audio\r\n#${MockPC.all.length}` };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async getStats() {
    return this.stats;
  }
  setState(s: string) {
    act(() => {
      this.connectionState = s;
      this.onconnectionstatechange?.();
    });
  }
  get audioSender() {
    return this.transceivers.find((t) => t.kind === "audio")!.sender;
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));
let mic: MockTrack;
let gum: ReturnType<typeof vi.fn>;

function deps(over: Partial<RtcDeps> = {}): Partial<RtcDeps> {
  return {
    createWebSocket: (url) => new MockWS(url) as unknown as WebSocket,
    createPeerConnection: (cfg) => new MockPC(cfg) as unknown as RTCPeerConnection,
    getUserMedia: gum as unknown as RtcDeps["getUserMedia"],
    createMediaStream: (tracks) => ({ id: "ms", getTracks: () => tracks }) as unknown as MediaStream,
    createAudioContext: null,
    ...over,
  };
}

function client(over: Partial<RtcDeps> = {}) {
  return new OperatorRtc(
    { sessionId: "s1", url: "ws://test/api/v1/rtc/signal", getToken: () => "admin-tok" },
    deps(over),
  );
}

const PHONE_LIVE = { connected: true, connection: "connected", video_live: true, mic_muted: false };
const IDLE = { state: "idle", initiator: null, duration_s: null, last_end_reason: null };

/** Start a client and drive it to a connected peer connection with the given phone presence. */
async function connected(c: OperatorRtc, phone: Record<string, unknown> | null = PHONE_LIVE) {
  c.start();
  const ws = MockWS.all.at(-1)!;
  ws.open();
  await ws.recv({
    type: "ready",
    role: "operator",
    conn_id: "op1",
    ice_servers: [],
    operator_name: "Helper",
    call: IDLE,
    phone,
  });
  await ws.recv({ type: "answer", sdp: "v=0 answer" });
  const pc = MockPC.all.at(-1)!;
  pc.setState("connected");
  return { ws, pc };
}

beforeEach(() => {
  MockWS.all = [];
  MockPC.all = [];
  mic = new MockTrack("audio");
  gum = vi.fn(async () => ({ getAudioTracks: () => [mic], getTracks: () => [mic] }));
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------- client
describe("OperatorRtc negotiation", () => {
  it("authenticates first, offers recvonly video + sendrecv audio without a mic, trickles ICE and applies the answer", async () => {
    const c = client();
    c.start();
    const ws = MockWS.all[0]!;
    expect(ws.url).toBe("ws://test/api/v1/rtc/signal");
    expect(c.getSnapshot().conn).toBe("connecting");
    ws.open();
    expect(ws.sent[0]).toEqual({ token: "admin-tok", session_id: "s1" });
    await ws.recv({
      type: "ready",
      role: "operator",
      conn_id: "op1",
      ice_servers: [{ urls: "stun:x" }],
      call: IDLE,
      phone: { connected: false, connection: null, video_live: false, mic_muted: null },
    });
    const pc = MockPC.all[0]!;
    expect(pc.cfg).toEqual({ iceServers: [{ urls: "stun:x" }] });
    expect(pc.transceivers.map((t) => [t.kind, t.direction])).toEqual([
      ["video", "recvonly"],
      ["audio", "sendrecv"],
    ]);
    expect(pc.audioSender.replaceTrack).not.toHaveBeenCalled();
    expect(gum).not.toHaveBeenCalled();
    const offer = ws.sent.find((m) => m.type === "offer")!;
    expect(String(offer.sdp)).toMatch(/^v=0/);

    act(() =>
      pc.onicecandidate?.({
        candidate: {
          toJSON: () => ({
            candidate: "candidate:1 1 udp 1 10.0.0.2 5000 typ host",
            sdpMid: "0",
            sdpMLineIndex: 0,
          }),
        },
      }),
    );
    act(() => pc.onicecandidate?.({ candidate: null }));
    expect(ws.sent.filter((m) => m.type === "candidate")).toEqual([
      {
        type: "candidate",
        candidate: { candidate: "candidate:1 1 udp 1 10.0.0.2 5000 typ host", sdpMid: "0", sdpMLineIndex: 0 },
      },
    ]);

    await ws.recv({ type: "answer", sdp: "v=0 answer" });
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "v=0 answer" });
    pc.setState("connected");
    expect(c.getSnapshot().conn).toBe("waiting_phone");
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    expect(c.getSnapshot().conn).toBe("live");

    act(() => pc.ontrack?.({ track: new MockTrack("video") }));
    act(() => pc.ontrack?.({ track: new MockTrack("audio") }));
    expect(c.getSnapshot().videoStream).not.toBeNull();
    expect(c.getSnapshot().audioStream).not.toBeNull();
    c.stop();
    expect(pc.close).toHaveBeenCalled();
    expect(ws.closed).toBe(true);
  });

  it("reconnects with exponential backoff capped at 15 s, and stops on fatal close codes", async () => {
    vi.useFakeTimers();
    expect([0, 1, 2, 3, 4, 5, 6].map(backoffDelay)).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000]);
    const c = client();
    c.start();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      MockWS.all.at(-1)!.serverClose(1006);
      expect(c.getSnapshot().conn).toBe("reconnecting");
      delays.push(c.getSnapshot().nextRetryMs!);
      const n = MockWS.all.length;
      act(() => void vi.advanceTimersByTime(delays.at(-1)! - 1));
      expect(MockWS.all.length).toBe(n);
      act(() => void vi.advanceTimersByTime(1));
      expect(MockWS.all.length).toBe(n + 1);
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000]);

    MockWS.all.at(-1)!.serverClose(4401);
    expect(c.getSnapshot().conn).toBe("error");
    expect(c.getSnapshot().error?.code).toBe("unauthorized");
    const n = MockWS.all.length;
    act(() => void vi.advanceTimersByTime(60_000));
    expect(MockWS.all.length).toBe(n);

    const c2 = client();
    c2.start();
    MockWS.all.at(-1)!.serverClose(4409);
    expect(c2.getSnapshot().conn).toBe("ended");
  });

  it("replaces a failed peer connection with a fresh offer on the same signaling socket", async () => {
    const c = client();
    const { ws, pc } = await connected(c);
    vi.useFakeTimers();
    pc.setState("failed");
    expect(c.getSnapshot().conn).toBe("reconnecting");
    const offers = ws.sent.filter((m) => m.type === "offer").length;
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    vi.useRealTimers();
    await act(flush);
    expect(MockPC.all.length).toBe(2);
    expect(pc.close).toHaveBeenCalled();
    expect(ws.sent.filter((m) => m.type === "offer").length).toBe(offers + 1);
    c.stop();
  });
});

describe("OperatorRtc human call", () => {
  it("shows the phone's shared location and raises an emergency alert the helper can clear", async () => {
    const c = client();
    const { ws } = await connected(c);
    expect(c.getSnapshot().location).toBeNull();
    const loc = { lat: 33.8938, lon: 35.5018, acc_m: 8, heading: 45, time: "2026-11-11T10:00:00+00:00" };
    await ws.recv({ type: "location", location: loc });
    expect(c.getSnapshot().location).toEqual(loc);
    await ws.recv({ type: "emergency", location: { ...loc, lat: 33.9 } });
    expect(c.getSnapshot().emergencyAt).not.toBeNull();
    expect(c.getSnapshot().location?.lat).toBe(33.9);
    c.clearEmergency();
    expect(c.getSnapshot().emergencyAt).toBeNull();
    await ws.recv({ type: "location", location: null });
    expect(c.getSnapshot().location).toBeNull();
  });

  it("a helper who opens the page late gets the already-shared position from the first message", async () => {
    const c = client();
    c.start();
    const ws = MockWS.all.at(-1)!;
    ws.open();
    const loc = { lat: 33.8617, lon: 35.5228, acc_m: 70, heading: null, time: "2026-11-16T10:00:00+00:00" };
    await ws.recv({
      type: "ready",
      role: "operator",
      conn_id: "op1",
      ice_servers: [],
      call: IDLE,
      phone: PHONE_LIVE,
      location: loc,
    });
    expect(c.getSnapshot().location).toEqual(loc);
    c.stop();
  });

  it("refuses to call when the phone is not connected and never touches the microphone", async () => {
    const c = client();
    const { ws } = await connected(c, {
      connected: false,
      connection: null,
      video_live: false,
      mic_muted: null,
    });
    expect(await c.callUser()).toBe(false);
    expect(gum).not.toHaveBeenCalled();
    expect(c.getSnapshot().error?.code).toBe("phone_not_connected");
    expect(ws.types()).not.toContain("call_request");
  });

  it("captures the mic only on Call, goes ringing -> active, mutes, and releases the mic on hang-up", async () => {
    const c = client();
    const { ws, pc } = await connected(c);
    expect(gum).not.toHaveBeenCalled();
    await act(async () => void (await c.callUser()));
    expect(gum).toHaveBeenCalledTimes(1);
    expect(gum.mock.calls[0]![0]).toEqual({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    expect(pc.audioSender.replaceTrack).toHaveBeenLastCalledWith(mic);
    expect(ws.types()).toContain("call_request");
    expect(c.getSnapshot().mic.status).toBe("live");

    await ws.recv({
      type: "call_state",
      state: "ringing",
      initiator: "operator",
      duration_s: null,
      last_end_reason: null,
    });
    expect(c.getSnapshot().ownsCall).toBe(true);
    await ws.recv({
      type: "call_state",
      state: "active",
      initiator: "operator",
      duration_s: 0,
      last_end_reason: null,
    });
    expect(c.getSnapshot().call.state).toBe("active");
    expect(c.getSnapshot().ownsCall).toBe(true);

    act(() => c.setMuted(true));
    expect(mic.enabled).toBe(false);
    expect(ws.sent.at(-1)).toEqual({ type: "mute", muted: true });

    act(() => c.hangUp());
    expect(ws.types()).toContain("call_end");
    expect(pc.audioSender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(mic.stop).toHaveBeenCalled();
    expect(c.micActive()).toBe(false);
    expect(c.getSnapshot().mic.status).toBe("off");
  });

  it("accepts a phone-initiated call with the mic and releases it when the server reports idle (e.g. phone hung up)", async () => {
    const c = client();
    const { ws, pc } = await connected(c);
    await ws.recv({
      type: "call_state",
      state: "ringing",
      initiator: "phone",
      duration_s: null,
      last_end_reason: null,
    });
    expect(gum).not.toHaveBeenCalled();
    await act(async () => void (await c.acceptCall()));
    expect(gum).toHaveBeenCalledTimes(1);
    expect(ws.types()).toContain("call_accept");
    await ws.recv({
      type: "call_state",
      state: "active",
      initiator: "phone",
      duration_s: 0,
      last_end_reason: null,
    });
    expect(c.getSnapshot().ownsCall).toBe(true);
    await ws.recv({
      type: "call_state",
      state: "idle",
      initiator: null,
      duration_s: null,
      last_end_reason: "hangup:phone",
    });
    expect(mic.stop).toHaveBeenCalled();
    expect(pc.audioSender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(c.getSnapshot().call.last_end_reason).toBe("hangup:phone");
  });

  it("reports a denied microphone and does not place the call", async () => {
    gum = vi.fn(async () => {
      throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
    });
    const c = client();
    const { ws } = await connected(c);
    await act(async () => void (await c.callUser()));
    expect(c.getSnapshot().mic.status).toBe("denied");
    expect(c.getSnapshot().mic.error).toMatch(/blocked/i);
    expect(ws.types()).not.toContain("call_request");
  });

  it("releases the mic when the server rejects the call request", async () => {
    const c = client();
    const { ws } = await connected(c);
    await act(async () => void (await c.callUser()));
    await ws.recv({ type: "error", code: "call_not_allowed", message: "the phone is not connected" });
    expect(mic.stop).toHaveBeenCalled();
    expect(c.getSnapshot().error?.message).toBe("the phone is not connected");
  });
});

describe("parseStats", () => {
  it("returns nulls (rendered as 'not available') when getStats has no inbound data", () => {
    expect(parseStats(new Map())).toMatchObject({ video: null, audio: null, rttMs: null });
  });
  it("extracts measured inbound video/audio values and the selected pair RTT", () => {
    const m = new Map<string, Record<string, unknown>>([
      [
        "v",
        {
          id: "v",
          type: "inbound-rtp",
          kind: "video",
          framesPerSecond: 15,
          frameWidth: 640,
          frameHeight: 360,
          jitter: 0.0123,
          packetsLost: 2,
          framesDecoded: 300,
          codecId: "c",
        },
      ],
      ["c", { id: "c", type: "codec", mimeType: "video/VP8" }],
      [
        "a",
        {
          id: "a",
          type: "inbound-rtp",
          kind: "audio",
          audioLevel: 0.25,
          totalAudioEnergy: 1.5,
          jitter: 0.002,
          packetsLost: 0,
        },
      ],
      ["t", { id: "t", type: "transport", selectedCandidatePairId: "p" }],
      ["p", { id: "p", type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.004 }],
    ]);
    const s = parseStats(m as unknown as RTCStatsReport);
    expect(s.video).toMatchObject({
      fps: 15,
      width: 640,
      height: 360,
      jitterMs: 12.3,
      packetsLost: 2,
      framesDecoded: 300,
      codec: "VP8",
    });
    expect(s.audio).toMatchObject({ level: 0.25, totalEnergy: 1.5, jitterMs: 2 });
    expect(s.rttMs).toBe(4);
  });
});

// ---------------------------------------------------------------------------------------------- Live page
function streamStatus(over: Record<string, unknown> = {}) {
  return {
    live: false,
    session_status: "live",
    analysis: {
      sampled: 0,
      kept: 0,
      refreshed: 0,
      rejected: {},
      dropped: 0,
      failed: 0,
      last_analysis_ms: null,
      avg_analysis_ms: null,
    },
    analysis_stage: "idle",
    analysis_queue: 0,
    rtc: { transport: "webrtc", phone: null, operators: 0, call: null },
    ...over,
  };
}

describe("Live page (WebRTC)", () => {
  const origCreate = rtcFactory.create;
  let play: ReturnType<typeof vi.fn>;
  let created: OperatorRtc[];
  beforeEach(() => {
    created = [];
    rtcFactory.create = (sid: string) => {
      const c = new OperatorRtc({ sessionId: sid, url: "ws://test/rtc", getToken: () => "t" }, deps());
      created.push(c);
      return c;
    };
    play = vi.fn(() => Promise.resolve());
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: play });
  });
  afterEach(() => {
    rtcFactory.create = origCreate;
  });

  async function openLive(statusOver: Record<string, unknown> = {}) {
    mockApi({
      "GET /api/v1/sessions": [session({ id: "s1", status: "live", label: "Corridor walk" })],
      "GET /api/v1/sessions/s1/stream": streamStatus(statusOver),
    });
    renderApp("/live?session=s1");
    await waitFor(() => expect(created.length).toBe(1));
    const ws = MockWS.all.at(-1)!;
    ws.open();
    await ws.recv({
      type: "ready",
      role: "operator",
      conn_id: "op1",
      ice_servers: [],
      call: IDLE,
      phone: { connected: false, connection: null, video_live: false, mic_muted: null },
    });
    return ws;
  }

  it("shows labelled connection states and 'not available' stats, without touching the microphone on load", async () => {
    const ws = await openLive();
    const pc = MockPC.all.at(-1)!;
    expect(screen.getAllByText("Connecting…").length).toBeGreaterThan(0);
    pc.setState("connected");
    expect((await screen.findAllByText("Waiting for the phone camera")).length).toBeGreaterThan(0);
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    expect(await screen.findByText("Live", { selector: "span *, span" })).toBeInTheDocument();
    expect(screen.getAllByText("not available").length).toBeGreaterThan(3);
    expect(screen.getByTestId("rtc-video")).toHaveAttribute("playsinline");
    expect(gum).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Call user" })).toBeEnabled();
  });

  it("disables Call user with a reason while the phone is not connected", async () => {
    await openLive();
    MockPC.all.at(-1)!.setState("connected");
    const btn = await screen.findByRole("button", { name: "Call user" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription(/phone must be connected/i);
  });

  it("Call user -> ringing (cancel) -> active (mic live, mute, hang up releases the mic)", async () => {
    const user = userEvent.setup();
    const ws = await openLive();
    const pc = MockPC.all.at(-1)!;
    pc.setState("connected");
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    await user.click(await screen.findByRole("button", { name: "Call user" }));
    expect(play).toHaveBeenCalled(); // remote audio unlocked inside the click gesture
    await waitFor(() => expect(gum).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ws.types()).toContain("call_request"));
    await ws.recv({
      type: "call_state",
      state: "ringing",
      initiator: "operator",
      duration_s: null,
      last_end_reason: null,
    });
    expect(screen.getByText("Ringing… waiting for the user to accept")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel call" })).toBeInTheDocument();
    await ws.recv({
      type: "call_state",
      state: "active",
      initiator: "operator",
      duration_s: 3,
      last_end_reason: null,
    });
    expect(screen.getByText("Your microphone is live to the user.")).toBeInTheDocument();
    expect(screen.getByTestId("call-duration")).toHaveTextContent(/0:0[34]/);
    const mute = screen.getByRole("button", { name: "Mute my mic" });
    expect(mute).toHaveAttribute("aria-pressed", "false");
    await user.click(mute);
    expect(screen.getByRole("button", { name: "Mute my mic" })).toHaveAttribute("aria-pressed", "true");
    expect(ws.sent.at(-1)).toEqual({ type: "mute", muted: true });
    expect(screen.getByText(/microphone is muted/i)).toBeInTheDocument();
    expect(screen.getAllByRole("meter").length).toBe(2);
    await user.click(screen.getByRole("button", { name: "Hang up" }));
    expect(mic.stop).toHaveBeenCalled();
    expect(pc.audioSender.replaceTrack).toHaveBeenLastCalledWith(null);
    await ws.recv({
      type: "call_state",
      state: "idle",
      initiator: null,
      duration_s: null,
      last_end_reason: "hangup:operator",
    });
    expect(
      await screen.findByText("The call was ended from the dashboard.", { selector: "p" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Call user" })).toBeInTheDocument();
  });

  it("shows an incoming request as an alertdialog with focus on Accept; Decline sends call_decline", async () => {
    const user = userEvent.setup();
    const ws = await openLive();
    MockPC.all.at(-1)!.setState("connected");
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    await ws.recv({
      type: "call_state",
      state: "ringing",
      initiator: "phone",
      duration_s: null,
      last_end_reason: null,
    });
    const dlg = screen.getByRole("alertdialog", { name: "User asks to speak to you" });
    const accept = within(dlg).getByRole("button", { name: "Accept call" });
    await waitFor(() => expect(accept).toHaveFocus());
    expect(gum).not.toHaveBeenCalled();
    await user.click(within(dlg).getByRole("button", { name: "Decline" }));
    expect(ws.types()).toContain("call_decline");
    await ws.recv({
      type: "call_state",
      state: "idle",
      initiator: null,
      duration_s: null,
      last_end_reason: "declined",
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("offers Enable sound when the browser blocks audio playback", async () => {
    const user = userEvent.setup();
    play.mockImplementation(() =>
      Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" })),
    );
    const ws = await openLive();
    MockPC.all.at(-1)!.setState("connected");
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    await user.click(await screen.findByRole("button", { name: "Call user" }));
    const enable = await screen.findByRole("button", { name: "Enable sound" });
    play.mockImplementation(() => Promise.resolve());
    await user.click(enable);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Enable sound" })).not.toBeInTheDocument(),
    );
  });

  it("shows the microphone-denied error from the call panel", async () => {
    const user = userEvent.setup();
    gum.mockImplementation(async () => {
      throw Object.assign(new Error("no"), { name: "NotAllowedError" });
    });
    const ws = await openLive();
    MockPC.all.at(-1)!.setState("connected");
    await ws.recv({ type: "presence", phone: PHONE_LIVE, operators: 1 });
    await user.click(await screen.findByRole("button", { name: "Call user" }));
    expect(await screen.findByText(/Microphone access was blocked/)).toBeInTheDocument();
    expect(ws.types()).not.toContain("call_request");
  });

  it("uses the HLS player (no WebRTC connection) when the session is on the HLS fallback", async () => {
    mockApi({
      "GET /api/v1/sessions": [session({ id: "s1", status: "live" })],
      "GET /api/v1/sessions/s1/stream": streamStatus({
        live: true,
        transport: "hls-fallback",
        playlist_ready: false,
      }),
    });
    renderApp("/live?session=s1");
    expect(await screen.findByText("Waiting for the first video segment…")).toBeInTheDocument();
    expect(created.length).toBe(0);
  });

  it("does not open a WebRTC connection for ended sessions", async () => {
    mockApi({
      "GET /api/v1/sessions": [session({ id: "s1", status: "ended" })],
      "GET /api/v1/sessions/s1/stream": streamStatus({ session_status: "ended" }),
    });
    renderApp("/live?session=s1");
    expect(await screen.findByText("No live video for this session")).toBeInTheDocument();
    expect(created.length).toBe(0);
  });
});
