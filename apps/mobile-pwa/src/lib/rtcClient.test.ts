import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneRtcClient, normalizeIceServers, summarizeStats, CAMERA_CONSTRAINTS, type RtcEvent, type RtcSnapshot } from "./rtcClient";
import { FakePC, FakeWS, FakeTrack, callState, fakeGetUserMedia, flush, ready } from "../test-rtc";

function setup(over: Partial<ConstructorParameters<typeof PhoneRtcClient>[0]> = {}) {
  FakePC.instances = [];
  FakeWS.reset();
  const gum = fakeGetUserMedia();
  const events: RtcEvent[] = [];
  let snap: RtcSnapshot | null = null;
  const c = new PhoneRtcClient({
    sessionId: "s1",
    getToken: () => "devtok",
    baseUrl: "http://srv",
    onChange: (s) => (snap = s),
    onEvent: (e) => events.push(e),
    random: () => 0.5, // jitter factor 1.0: delays are exactly 500, 1000, 2000 ...
    deps: {
      createPeerConnection: (cfg) => new FakePC(cfg) as unknown as RTCPeerConnection,
      createWebSocket: (u) => new FakeWS(u) as unknown as WebSocket,
      getUserMedia: gum.fn,
      now: () => Date.now(),
    },
    ...over,
  });
  return { c, gum, events, snap: () => snap! };
}

/** start, open signaling, receive ready and let the offer go out */
async function connect(c: PhoneRtcClient, readyMsg = ready()) {
  await c.start();
  const ws = FakeWS.lastSignal();
  ws.open();
  ws.receive(readyMsg);
  await flush();
  return ws;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("PhoneRtcClient negotiation", () => {
  it("opens the rear camera without audio, authenticates first, offers video + a track-less audio transceiver, trickles ICE", async () => {
    const { c, gum, snap } = setup();
    const ws = await connect(c, ready({ ice_servers: [{ urls: "stun:stun.example.org:3478" }, "turn:bad-but-string"] }));
    expect(gum.fn).toHaveBeenCalledTimes(1);
    expect(gum.fn.mock.calls[0]![0]).toEqual(CAMERA_CONSTRAINTS);
    expect((CAMERA_CONSTRAINTS.video as MediaTrackConstraints).facingMode).toEqual({ ideal: "environment" });
    expect(CAMERA_CONSTRAINTS.audio).toBe(false);
    expect(ws.url).toBe("ws://srv/api/v1/rtc/signal");
    expect(ws.messages[0]).toEqual({ token: "devtok", session_id: "s1" }); // token never in the URL
    const pc = FakePC.instances[0]!;
    expect(pc.config.iceServers).toEqual([{ urls: "stun:stun.example.org:3478" }, { urls: "turn:bad-but-string" }]);
    expect(pc.senders).toHaveLength(1);
    expect(pc.senders[0]!.track!.kind).toBe("video");
    expect(pc.transceivers).toHaveLength(1);
    expect(pc.transceivers[0]!.kind).toBe("audio");
    expect(pc.transceivers[0]!.direction).toBe("sendrecv");
    expect(pc.transceivers[0]!.sender.track).toBeNull(); // no microphone before consent
    const offer = ws.sentOfType("offer");
    expect(offer).toHaveLength(1);
    expect(String(offer[0]!.sdp)).toMatch(/^v=0/);

    pc.candidate({ candidate: "candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host", sdpMid: "0", sdpMLineIndex: 0 });
    pc.candidate(null); // end-of-candidates is not sent
    expect(ws.sentOfType("candidate")).toEqual([
      { type: "candidate", candidate: { candidate: "candidate:1 1 udp 2122260223 192.168.1.20 50000 typ host", sdpMid: "0", sdpMLineIndex: 0 } },
    ]);

    ws.receive({ type: "answer", sdp: "v=0\r\nanswer" });
    await flush();
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "v=0\r\nanswer" });
    // sender cap applied after negotiation
    expect(pc.senders[0]!.setParameters).toHaveBeenCalled();
    expect(pc.senders[0]!.params.encodings[0]).toMatchObject({ maxBitrate: 900_000, maxFramerate: 15 });
    expect(snap().senderCapped).toBe(true);

    expect(snap().state).toBe("connecting");
    pc.setState("connected");
    expect(snap().state).toBe("live");
    expect(snap().attempt).toBe(0);
  });

  it("reports measured stats only from getStats", async () => {
    const { c, snap } = setup({ statsIntervalMs: 1000 });
    const ws = await connect(c);
    ws.receive({ type: "answer", sdp: "v=0" });
    await flush();
    const pc = FakePC.instances[0]!;
    pc.stats = [{ type: "outbound-rtp", kind: "video", bytesSent: 1000, framesEncoded: 10, timestamp: 1000, frameWidth: 1280, frameHeight: 720 }];
    pc.setState("connected");
    await flush();
    expect(snap().measured).toMatchObject({ framesEncoded: 10, width: 1280, height: 720, kbps: null, rttMs: null });
    pc.stats = [
      { type: "outbound-rtp", kind: "video", bytesSent: 126000, framesEncoded: 25, timestamp: 2000 },
      { type: "candidate-pair", state: "succeeded", nominated: true, currentRoundTripTime: 0.012 },
    ];
    await vi.advanceTimersByTimeAsync(1000);
    expect(snap().measured).toMatchObject({ kbps: 1000, fps: 15, rttMs: 12, framesEncoded: 25 });
  });
});

describe("PhoneRtcClient reconnect", () => {
  it("signaling loss: exponential backoff, new socket + new offer, camera is NOT reopened", async () => {
    const { c, gum, snap, events } = setup();
    const ws1 = await connect(c);
    FakePC.instances[0]!.setState("connected");
    ws1.serverClose(1006);
    expect(snap().state).toBe("reconnecting");
    expect(snap().attempt).toBe(1);
    expect(snap().nextRetryMs).toBe(500);
    expect(events.some((e) => e.type === "reconnecting" && e.attempt === 1 && e.max === 8)).toBe(true);
    expect(FakePC.instances[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(499);
    expect(FakeWS.signal()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const ws2 = FakeWS.lastSignal();
    expect(ws2).not.toBe(ws1);
    ws2.open();
    ws2.receive(ready());
    await flush();
    expect(ws2.sentOfType("offer")).toHaveLength(1);
    const pc2 = FakePC.instances[1]!;
    expect(pc2.senders[0]!.track).toBe(FakePC.instances[0]!.senders[0]!.track); // same camera track
    expect(gum.fn).toHaveBeenCalledTimes(1);
    pc2.setState("connected");
    expect(snap().state).toBe("live");
    expect(snap().attempt).toBe(0);
    expect(events.filter((e) => e.type === "connected").map((e) => (e as { first: boolean }).first)).toEqual([true, false]);
  });

  it("ICE failure with the socket still open: re-offers on the same socket after backoff", async () => {
    const { c, snap } = setup();
    const ws = await connect(c);
    FakePC.instances[0]!.setState("connected");
    FakePC.instances[0]!.setState("failed");
    expect(snap().state).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(FakeWS.signal()).toHaveLength(1);
    expect(ws.sentOfType("offer")).toHaveLength(2);
    expect(FakePC.instances).toHaveLength(2);
  });

  it("'disconnected' gets a grace period before restarting; recovery cancels it", async () => {
    const { c, snap } = setup({ disconnectGraceMs: 4000 });
    await connect(c);
    const pc = FakePC.instances[0]!;
    pc.setState("connected");
    pc.setState("disconnected");
    await vi.advanceTimersByTimeAsync(3000);
    pc.setState("connected");
    await vi.advanceTimersByTimeAsync(5000);
    expect(snap().state).toBe("live");
    expect(FakePC.instances).toHaveLength(1);
  });

  it("a connection that never connects is restarted, and after the bounded attempts it fails truthfully", async () => {
    const { c, snap, events } = setup({ maxAttempts: 3, connectTimeoutMs: 1000 });
    await c.start();
    const delays: number[] = [];
    // server never reachable: every socket closes immediately
    for (let i = 0; i < 3; i++) {
      FakeWS.lastSignal().serverClose(1006);
      delays.push(snap().nextRetryMs!);
      await vi.advanceTimersByTimeAsync(snap().nextRetryMs!);
    }
    expect(delays).toEqual([500, 1000, 2000]);
    FakeWS.lastSignal().serverClose(1006);
    expect(snap().state).toBe("error");
    expect(snap().error).toBe("unreachable");
    expect(events.at(-1)).toEqual({ type: "failed", error: "unreachable" });
    expect(c.camera).toBeNull(); // camera released, no endless spinner
  });

  it("connect timeout restarts a stuck peer connection", async () => {
    const { c } = setup({ connectTimeoutMs: 1000 });
    const ws = await connect(c);
    await vi.advanceTimersByTimeAsync(1000); // timeout -> backoff 500 ms
    await vi.advanceTimersByTimeAsync(500);
    await flush();
    expect(ws.sentOfType("offer")).toHaveLength(2);
  });

  it("backoff is capped at 15 s", async () => {
    const { c, snap } = setup({ maxAttempts: 10 });
    await c.start();
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      FakeWS.lastSignal().serverClose(1006);
      delays.push(snap().nextRetryMs!);
      await vi.advanceTimersByTimeAsync(snap().nextRetryMs!);
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });

  it.each([
    [4401, "auth"],
    [4403, "forbidden-origin"],
    [4404, "session-missing"],
    [4409, "session-ended"],
  ])("fatal close %i -> %s without retrying", async (code, kind) => {
    const { c, snap } = setup();
    await connect(c);
    FakeWS.lastSignal().serverClose(code);
    expect(snap().state).toBe("error");
    expect(snap().error).toBe(kind);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWS.signal()).toHaveLength(1);
  });

  it("server 'closed' (session ended) stops everything and releases the camera", async () => {
    const { c, gum, snap } = setup();
    const ws = await connect(c);
    const cam = gum.streams[0]!.stream.tracks[0]!;
    ws.receive({ type: "closed", reason: "session_ended" });
    expect(snap().error).toBe("session-ended");
    expect(cam.readyState).toBe("ended");
  });

  it("heartbeat: a silent socket is recycled", async () => {
    const { c, snap } = setup({ heartbeatMs: 1000 });
    const ws = await connect(c);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ws.sentOfType("ping")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(ws.closedWith).toBe(4000);
    ws.serverClose(4000);
    expect(snap().state).toBe("reconnecting");
  });

  it("the OS taking the camera away is reported as camera in use", async () => {
    const { c, gum, snap } = setup();
    await connect(c);
    const cam = gum.streams[0]!.stream.tracks[0]!;
    cam.onended?.();
    expect(snap().error).toBe("in-use");
  });
});

describe("PhoneRtcClient human call", () => {
  async function connected() {
    const ctx = setup();
    const ws = await connect(ctx.c);
    const pc = FakePC.instances[0]!;
    pc.setState("connected");
    return { ...ctx, ws, pc, audioSender: pc.transceivers[0]!.sender };
  }

  it("incoming call: no microphone until the user accepts; accept -> mic with echo cancellation -> replaceTrack", async () => {
    const { c, ws, gum, audioSender, events, snap } = await connected();
    ws.receive(callState("ringing", "operator"));
    expect(snap().call.state).toBe("ringing");
    expect(events.some((e) => e.type === "call" && e.next.state === "ringing")).toBe(true);
    expect(gum.fn).toHaveBeenCalledTimes(1); // camera only
    expect(c.acceptCall()).toBe(true);
    expect(ws.sentOfType("call_accept")).toHaveLength(1);
    expect(audioSender.replaceTrack).not.toHaveBeenCalled(); // still waiting for the server to make it active
    ws.receive(callState("active", "operator"));
    await flush();
    expect(gum.fn).toHaveBeenCalledTimes(2);
    expect(gum.fn.mock.calls[1]![0]).toEqual({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    const mic = audioSender.replaceTrack.mock.calls[0]![0] as FakeTrack;
    expect(mic.kind).toBe("audio");
    expect(audioSender.track).toBe(mic);
    expect(snap().callMic).toBe("on");

    c.setCallMuted(true);
    expect(mic.enabled).toBe(false);
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: true });
    expect(snap().callMic).toBe("muted");
    c.setCallMuted(false);
    expect(mic.enabled).toBe(true);

    c.endCall();
    expect(ws.sentOfType("call_end")).toHaveLength(1);
    expect(audioSender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(mic.readyState).toBe("ended");
    expect(snap().callMic).toBe("off");
    ws.receive(callState("idle", null, "hangup:phone"));
    expect(snap().call.state).toBe("idle");
    expect(snap().call.initiator).toBe("operator"); // remembered for the end-of-call message
  });

  it("a call that becomes active WITHOUT the user's accept never opens the microphone", async () => {
    const { ws, gum, audioSender } = await connected();
    ws.receive(callState("ringing", "operator"));
    ws.receive(callState("active", "operator")); // e.g. a buggy / malicious server
    await flush();
    expect(gum.fn).toHaveBeenCalledTimes(1);
    expect(audioSender.replaceTrack).not.toHaveBeenCalled();
  });

  it("decline sends call_decline and opens no microphone", async () => {
    const { c, ws, gum } = await connected();
    ws.receive(callState("ringing", "operator"));
    c.declineCall();
    expect(ws.sentOfType("call_decline")).toHaveLength(1);
    ws.receive(callState("idle", null, "declined"));
    await flush();
    expect(gum.fn).toHaveBeenCalledTimes(1);
  });

  it("phone-initiated: request is consent; 'no helper is online' is reported", async () => {
    const { c, ws, gum, events, audioSender } = await connected();
    expect(c.requestCall()).toBe(true);
    expect(ws.sentOfType("call_request")).toHaveLength(1);
    ws.receive({ type: "error", code: "call_not_allowed", message: "no helper is online" });
    expect(events.at(-1)).toEqual({ type: "call-error", code: "no-helper", message: "no helper is online" });
    // later the helper is online: ring -> operator accepts -> active -> mic opens
    c.requestCall();
    ws.receive(callState("ringing", "phone"));
    ws.receive(callState("active", "phone"));
    await flush();
    expect(gum.fn).toHaveBeenCalledTimes(2);
    expect(audioSender.track?.kind).toBe("audio");
  });

  it("AI question during a call pauses the call mic and tells the helper, then restores it", async () => {
    const { c, ws, audioSender, snap } = await connected();
    ws.receive(callState("ringing", "operator"));
    c.acceptCall();
    ws.receive(callState("active", "operator"));
    await flush();
    const mic = audioSender.track as FakeTrack;
    c.pauseCallMicForAi(true);
    expect(mic.enabled).toBe(false);
    expect(snap().callMic).toBe("paused-for-ai");
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: true });
    c.pauseCallMicForAi(false);
    expect(mic.enabled).toBe(true);
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: false });
    // a user mute survives the AI pause
    c.setCallMuted(true);
    c.pauseCallMicForAi(true);
    c.pauseCallMicForAi(false);
    expect(mic.enabled).toBe(false);
  });

  it("microphone denied during a call: listen-only, reported", async () => {
    FakePC.instances = [];
    FakeWS.reset();
    const gum = fakeGetUserMedia({ denyAudio: true });
    const events: RtcEvent[] = [];
    let snap: RtcSnapshot | null = null;
    const c = new PhoneRtcClient({
      sessionId: "s1",
      getToken: () => "t",
      baseUrl: "http://srv",
      onChange: (s) => (snap = s),
      onEvent: (e) => events.push(e),
      deps: { createPeerConnection: (cfg) => new FakePC(cfg) as unknown as RTCPeerConnection, createWebSocket: (u) => new FakeWS(u) as unknown as WebSocket, getUserMedia: gum.fn, now: () => Date.now() },
    });
    const ws = await connect(c);
    FakePC.instances[0]!.setState("connected");
    ws.receive(callState("ringing", "operator"));
    c.acceptCall();
    ws.receive(callState("active", "operator"));
    await flush();
    expect(snap!.callMic).toBe("denied");
    expect(events.some((e) => e.type === "call-mic-denied")).toBe(true);
    expect(snap!.call.state).toBe("active");
  });

  it("remote audio track (helper's voice) is surfaced", async () => {
    const { pc, events } = await connected();
    pc.remoteAudio();
    expect(events.some((e) => e.type === "remote-track")).toBe(true);
  });

  it("losing signaling ends the call locally and releases the mic", async () => {
    const { c, ws, audioSender, snap, events } = await connected();
    ws.receive(callState("ringing", "operator"));
    c.acceptCall();
    ws.receive(callState("active", "operator"));
    await flush();
    const mic = audioSender.track as FakeTrack;
    ws.serverClose(1006);
    expect(mic.readyState).toBe("ended");
    expect(snap().call.state).toBe("idle");
    expect(snap().call.lastEndReason).toBe("phone_disconnected");
    expect(events.some((e) => e.type === "call" && e.next.state === "idle")).toBe(true);
  });

  it("stop(): ends an active call, releases camera + mic, closes the socket", async () => {
    const { c, ws, gum, audioSender, snap } = await connected();
    ws.receive(callState("ringing", "operator"));
    c.acceptCall();
    ws.receive(callState("active", "operator"));
    await flush();
    const mic = audioSender.track as FakeTrack;
    c.stop();
    expect(ws.sentOfType("call_end")).toHaveLength(1);
    expect(ws.closedWith).toBe(1000);
    expect(mic.readyState).toBe("ended");
    expect(gum.streams[0]!.stream.tracks[0]!.readyState).toBe("ended");
    expect(snap().state).toBe("stopped");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWS.signal()).toHaveLength(1); // no reconnect after a user stop
  });
});

describe("helpers", () => {
  it("normalizeIceServers keeps valid entries only", () => {
    expect(normalizeIceServers(undefined)).toEqual([]);
    expect(normalizeIceServers([{ urls: ["stun:a"] }, { nope: 1 }, 3, "stun:b", { urls: "turn:c", username: "u", credential: "p" }])).toEqual([
      { urls: ["stun:a"] },
      { urls: "stun:b" },
      { urls: "turn:c", username: "u", credential: "p" },
    ]);
  });
  it("summarizeStats: missing values stay null (never invented)", () => {
    const s = summarizeStats([], null);
    expect(s.measured).toEqual({ fps: null, kbps: null, rttMs: null, width: null, height: null, framesEncoded: null, audioPacketsReceived: null });
  });
});
