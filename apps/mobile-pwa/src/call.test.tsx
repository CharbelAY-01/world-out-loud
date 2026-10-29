/**
 * Blind-first live screen + human-call UI, with a mocked RTCPeerConnection / signaling WebSocket.
 * (Real WebRTC against the real backend is covered by e2e/journey.spec.ts.)
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockFetch, renderApp, seedStorage } from "./test-utils";
import { fakeAnswer, FakeSynth } from "./test-fixtures";
import { FakePC, FakeTrack, FakeWS, callState, fakeGetUserMedia, flush, ready } from "./test-rtc";
import { detectSecureState } from "./screens/SecureContext";
import { callEndKey } from "./state/LiveContext";

class FakeRecorder {
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

let gum: ReturnType<typeof fakeGetUserMedia>;

function liveRegionsText(): string {
  return [...document.querySelectorAll("[aria-live]")].map((n) => n.textContent ?? "").join(" | ");
}

beforeEach(() => {
  FakePC.instances = [];
  FakeWS.reset();
  gum = fakeGetUserMedia();
  vi.stubGlobal("RTCPeerConnection", FakePC);
  vi.stubGlobal("WebSocket", FakeWS);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: gum.fn }, configurable: true });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  mockFetch((url, init) => {
    if (url.includes("/api/v1/sessions/s1/stream")) return { body: { live: true, session_status: "live", analysis: { sampled: 4, kept: 2, refreshed: 0, rejected: { blur: 1 }, dropped: 0, failed: 0, last_analysis_ms: 10, avg_analysis_ms: 10 }, analysis_stage: "idle", analysis_queue: 0, transport: "webrtc", rtc: { frames_sampled: 4 } } };
    if (url.includes("/api/v1/sessions/s1") && init.method === "PATCH") return { body: {} };
    if (url.endsWith("/api/v1/questions") && init.method === "POST") return { body: fakeAnswer() };
    return undefined;
  });
});
afterEach(() => {
  Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
  vi.restoreAllMocks();
});

/** Live screen -> Start assistance -> signaling ready -> peer connection connected. */
async function startConnected(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Start assistance" }));
  await waitFor(() => expect(FakeWS.signal()).toHaveLength(1));
  const ws = FakeWS.lastSignal();
  await act(async () => {
    ws.open();
    ws.receive(ready());
    await flush();
  });
  const pc = FakePC.instances[0]!;
  await act(async () => {
    ws.receive({ type: "answer", sdp: "v=0" });
    pc.setState("connected");
    pc.remoteAudio();
    await flush();
  });
  return { ws, pc, audioSender: pc.transceivers[0]!.sender };
}

describe("main live screen (blind-first)", () => {
  it("is simple and labelled: status list, Ask AI toggle, person / repeat / pause / stop, disclosures", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    renderApp("/live", { synth: new FakeSynth() });
    expect(await screen.findByRole("heading", { level: 1, name: "Assistance" })).toBeInTheDocument();
    const status = screen.getByRole("list", { name: "Status" });
    expect(within(status).getByText(/Camera:/).parentElement).toHaveTextContent("Camera: off");
    expect(within(status).getByText(/Microphone:/).parentElement).toHaveTextContent("Microphone: off");
    expect(screen.getByRole("button", { name: "Start assistance" })).toBeInTheDocument();
    const ask = screen.getByRole("button", { name: "Ask AI" });
    expect(ask).toHaveAttribute("aria-pressed", "false");
    expect(ask).toHaveAccessibleDescription(/tap once to start speaking/i);
    expect(screen.getByRole("button", { name: "Speak to a person" })).toBeDisabled(); // not connected yet
    expect(screen.getByRole("button", { name: "Repeat last answer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Stop assistance" })).toBeInTheDocument();
    expect(screen.getByText("Type a question instead").tagName).toBe("SUMMARY");
    expect(screen.getByText("More options").tagName).toBe("SUMMARY");
    // no camera or microphone was opened just by showing the screen
    expect(gum.fn).not.toHaveBeenCalled();
  });

  it("Start assistance -> WebRTC live: indicators update, spoken + announced 'Camera connected', measured stats only", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    await startConnected(user);
    await waitFor(() => expect(screen.getByTestId("stream-state")).toHaveAttribute("data-state", "live"));
    expect(screen.getByTestId("status-camera")).toHaveTextContent("Camera: on");
    expect(synth.spoken).toContain("Camera connected. You can ask a question or request a person.");
    expect(liveRegionsText()).toContain("Camera connected. You can ask a question or request a person.");
    expect(screen.getByRole("button", { name: "Speak to a person" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Pause assistance" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("frames-kept")).toHaveTextContent("2 frames remembered"));
    expect(screen.getByTestId("transport")).toHaveAttribute("data-transport", "webrtc");
    expect(within(screen.getByTestId("rtc-stats")).getAllByText("not available").length).toBeGreaterThan(0);
  });

  it("spoken status can be turned off (screen-reader users): text is still announced", async () => {
    seedStorage({ token: "tok", sessionId: "s1", prefs: { speakStatus: false } });
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    await startConnected(user);
    await waitFor(() => expect(liveRegionsText()).toContain("Camera connected."));
    expect(synth.spoken).toEqual([]);
  });

  it("connection loss is announced with the attempt number", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    const { ws } = await startConnected(user);
    act(() => ws.serverClose(1006));
    await waitFor(() => expect(liveRegionsText()).toContain("Connection lost. Reconnecting, attempt 1 of 8."));
    expect(screen.getByTestId("stream-state")).toHaveTextContent("Reconnecting (attempt 1 of 8)");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("incoming call", () => {
  it("dialog takes focus with its name; mic only after Accept; mute; End call releases the mic", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    const { ws, audioSender } = await startConnected(user);
    act(() => ws.receive(callState("ringing", "operator")));
    const dlg = await screen.findByRole("alertdialog", { name: "Your helper wants to talk" });
    expect(dlg).toHaveAccessibleDescription(/accept or decline\. your microphone turns on only if you accept/i);
    expect(dlg).toHaveFocus();
    expect(synth.spoken.at(-1)).toBe("Your helper wants to talk. Accept or decline.");
    expect(gum.fn).toHaveBeenCalledTimes(1); // camera only, no microphone yet
    expect((document.querySelector("[data-testid=remote-audio]") as HTMLAudioElement).muted).toBe(true); // helper audio muted locally while ringing

    await user.click(within(dlg).getByRole("button", { name: "Accept" }));
    expect(ws.sentOfType("call_accept")).toHaveLength(1);
    expect(audioSender.replaceTrack).not.toHaveBeenCalled();
    await act(async () => {
      ws.receive(callState("active", "operator"));
      await flush();
    });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect((document.querySelector("[data-testid=remote-audio]") as HTMLAudioElement).muted).toBe(false);
    const mic = audioSender.track as FakeTrack;
    expect(mic?.kind).toBe("audio");
    expect(gum.fn.mock.calls[1]![0]).toMatchObject({ audio: { echoCancellation: true } });
    await waitFor(() => expect(screen.getByTestId("status-mic")).toHaveTextContent("Microphone: on for call"));
    expect(screen.getByTestId("status-helper")).toHaveTextContent("Your helper, on the call");
    expect(liveRegionsText()).toContain("You are now speaking to your helper.");

    const bar = screen.getByRole("region", { name: "Call" });
    expect(bar).toHaveTextContent("Speaking with your helper");
    const mute = within(bar).getByRole("button", { name: "Mute my microphone" });
    await user.click(mute);
    expect(mute).toHaveAttribute("aria-pressed", "true");
    expect(mic.enabled).toBe(false);
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: true });
    expect(screen.getByTestId("status-mic")).toHaveTextContent("Microphone: muted (call)");

    await user.click(within(bar).getByRole("button", { name: "End call" }));
    expect(ws.sentOfType("call_end")).toHaveLength(1);
    expect(audioSender.replaceTrack).toHaveBeenLastCalledWith(null);
    expect(mic.readyState).toBe("ended");
    act(() => ws.receive(callState("idle", null, "hangup:phone")));
    await waitFor(() => expect(liveRegionsText()).toContain("The call has ended."));
    expect(screen.queryByRole("region", { name: "Call" })).not.toBeInTheDocument();
    expect(screen.getByTestId("status-mic")).toHaveTextContent("Microphone: off");
    expect((document.querySelector("[data-testid=remote-audio]") as HTMLAudioElement).muted).toBe(true); // in-flight helper audio after hang-up is never played
  });

  it("Decline: no microphone, and 'Call declined.' is announced", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    const { ws, audioSender } = await startConnected(user);
    act(() => ws.receive(callState("ringing", "operator")));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Decline" }));
    expect(ws.sentOfType("call_decline")).toHaveLength(1);
    act(() => ws.receive(callState("idle", null, "declined")));
    await waitFor(() => expect(liveRegionsText()).toContain("Call declined."));
    expect(audioSender.replaceTrack).not.toHaveBeenCalled();
    expect(gum.fn).toHaveBeenCalledTimes(1);
  });

  it("an unanswered ring times out server-side and is reported as a missed call; the dialog closes", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    const { ws } = await startConnected(user);
    act(() => ws.receive(callState("ringing", "operator")));
    await screen.findByRole("alertdialog");
    act(() => ws.receive(callState("idle", null, "no_answer")));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(liveRegionsText()).toContain("You missed a call from your helper.");
  });

  it("the last critical announcement can be repeated", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    const { ws } = await startConnected(user);
    act(() => ws.receive(callState("ringing", "operator")));
    act(() => ws.receive(callState("idle", null, "no_answer")));
    await user.click(screen.getByText("More options"));
    synth.log = [];
    await user.click(screen.getByRole("button", { name: "Repeat last announcement" }));
    expect(synth.spoken).toEqual(["You missed a call from your helper."]);
  });
});

describe("phone-initiated call and audio arbitration", () => {
  it("Speak to a person -> 'Calling your helper…' -> no helper online is announced", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    const { ws } = await startConnected(user);
    await user.click(screen.getByRole("button", { name: "Speak to a person" }));
    expect(ws.sentOfType("call_request")).toHaveLength(1);
    act(() => ws.receive({ type: "error", code: "call_not_allowed", message: "no helper is online" }));
    await waitFor(() => expect(liveRegionsText()).toContain("No helper is online right now."));
    // helper online: ringing -> the request can be cancelled from the call bar and the screen
    await user.click(screen.getByRole("button", { name: "Speak to a person" }));
    act(() => ws.receive(callState("ringing", "phone")));
    await waitFor(() => expect(liveRegionsText()).toContain("Calling your helper…"));
    expect(screen.getByRole("region", { name: "Call" })).toHaveTextContent("Calling your helper…");
    expect(screen.getAllByRole("button", { name: "Cancel call" }).length).toBe(2);
  });

  it("during a call: proactive notices are suppressed, Ask AI pauses the call mic, app speech ducks the helper", async () => {
    seedStorage({ token: "tok", sessionId: "s1", prefs: { proactive: true } });
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    const { ws, audioSender } = await startConnected(user);
    await user.click(screen.getByRole("button", { name: "Speak to a person" }));
    await act(async () => {
      ws.receive(callState("ringing", "phone"));
      ws.receive(callState("active", "phone"));
      await flush();
    });
    const mic = audioSender.track as FakeTrack;
    expect(mic.enabled).toBe(true);
    synth.end();
    synth.log = [];

    // proactive notice while on the call: not spoken
    const ev = FakeWS.events()[0]!;
    act(() => ev.receive({ type: "proactive_notice", ts: new Date().toISOString(), session_id: "s1", kind: "text", text: "New readable text appeared.", confidence: 0.9, frame_id: "f1", language: "en" }));
    expect(synth.spoken).not.toContain("New readable text appeared.");

    // Ask AI during the call: call mic paused (helper told), AI mic is a separate recording
    await user.click(screen.getByRole("button", { name: "Ask AI" }));
    await waitFor(() => expect(screen.getByTestId("status-mic")).toHaveTextContent("Microphone: on for AI question"));
    expect(mic.enabled).toBe(false);
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: true });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mic.enabled).toBe(true);
    expect(ws.sentOfType("mute").at(-1)).toEqual({ type: "mute", muted: false });

    // a typed question: while the answer is spoken the helper's voice is ducked, then restored
    const audio = document.querySelector<HTMLAudioElement>("[data-testid=remote-audio]")!;
    await user.click(screen.getByText("Type a question instead"));
    await user.type(screen.getByLabelText("Type a question"), "What does the sign say?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("article");
    expect(synth.spoken).toContain("The sign says SALLE B12.");
    expect(audio.volume).toBeCloseTo(0.25);
    act(() => synth.end());
    expect(audio.volume).toBe(1);
  });
});

describe("secure-context gate", () => {
  it("http on a phone: explains HTTPS + certificate, never suggests bypassing, offers no camera controls", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    renderApp("/live", { synth: new FakeSynth(), secure: "insecure" });
    expect(await screen.findByRole("heading", { level: 1, name: "Open the secure address" })).toBeInTheDocument();
    expect(screen.getByText(/local certificate authority is not installed/i)).toBeInTheDocument();
    expect(screen.getByText(/WINDOWS_HTTPS_PHONE_SETUP\.md/)).toBeInTheDocument();
    expect(screen.getByText(/do not bypass security warnings/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask AI" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hear instructions" })).toBeInTheDocument();
    expect(document.title).toContain("Open the secure address");
  });

  it("browser without camera API gets its own message", async () => {
    seedStorage({ token: "tok" });
    renderApp("/home", { secure: "no-media" });
    expect(await screen.findByRole("heading", { level: 1, name: "This browser cannot use the camera" })).toBeInTheDocument();
  });

  it("detectSecureState", () => {
    expect(detectSecureState()).toBe("ok"); // mediaDevices stubbed, isSecureContext undefined in jsdom
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true });
    expect(detectSecureState()).toBe("insecure");
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
    expect(detectSecureState()).toBe("no-media");
    // @ts-expect-error test cleanup
    delete window.isSecureContext;
  });
});

describe("welcome", () => {
  it("Hear instructions speaks only after a tap and can be stopped", async () => {
    localStorage.clear();
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/welcome", { synth });
    await screen.findByRole("heading", { level: 1, name: "Choose your language" });
    expect(synth.spoken).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Hear instructions" }));
    expect(synth.spoken[0]).toMatch(/^Welcome to World Out Loud/);
    await user.click(screen.getByRole("button", { name: "Stop instructions" }));
    expect(screen.getByRole("button", { name: "Hear instructions" })).toBeInTheDocument();
  });

  it("consent explains what is shared, the microphone rule and how to stop", async () => {
    seedStorage({ consent: false });
    renderApp("/consent");
    await screen.findByRole("heading", { level: 1, name: "Before you start" });
    expect(screen.getByText(/a helper signed in on the laptop dashboard can watch it/i)).toBeInTheDocument();
    expect(screen.getByText(/the helper can never turn on your camera or microphone/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "How to stop" })).toBeInTheDocument();
  });
});

describe("callEndKey", () => {
  const base = { durationS: null, lastEndReason: null, operatorName: "your helper" };
  it("maps end reasons to plain messages", () => {
    expect(callEndKey({ ...base, state: "ringing", initiator: "phone" }, "no_answer")).toBe("call.end.noAnswerHelper");
    expect(callEndKey({ ...base, state: "ringing", initiator: "operator" }, "no_answer")).toBe("call.end.missed");
    expect(callEndKey({ ...base, state: "ringing", initiator: "phone" }, "declined")).toBe("call.end.helperDeclined");
    expect(callEndKey({ ...base, state: "ringing", initiator: "operator" }, "declined")).toBe("call.end.youDeclined");
    expect(callEndKey({ ...base, state: "ringing", initiator: "phone" }, "hangup:phone")).toBe("call.end.cancelled");
    expect(callEndKey({ ...base, state: "active", initiator: "phone" }, "operator_disconnected")).toBe("call.end.helperLeft");
    expect(callEndKey({ ...base, state: "active", initiator: "phone" }, "phone_disconnected")).toBe("call.end.connectionLost");
    expect(callEndKey({ ...base, state: "active", initiator: "operator" }, "hangup:operator")).toBe("call.ended");
  });
});
