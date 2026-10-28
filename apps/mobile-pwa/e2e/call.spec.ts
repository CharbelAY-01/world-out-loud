/**
 * Human call over REAL WebRTC: the phone page (this app) and an OPERATOR implemented in a second browser
 * context with its own RTCPeerConnection + Chromium's fake microphone, both talking to the real aiortc backend.
 * Proves: incoming-call dialog focus/name, microphone attached only after Accept, operator audio arriving on the
 * phone (inbound-rtp), mute, End call detaching the mic, and the phone-initiated path. Also the secure-context
 * gate (simulated by overriding window.isSecureContext - Chromium treats localhost as secure).
 * NOT a real phone and NOT a screen-reader test.
 */
import { test, expect, type Browser, type Page, type APIRequestContext } from "@playwright/test";
import { BACKEND, adminToken, axe, pairingCode, rtcStats, shot } from "./helpers";

async function pairedPhone(page: Page, request: APIRequestContext) {
  const code = await pairingCode(request);
  const r = await request.post(`${BACKEND}/api/v1/devices/pair`, { data: { code, name: "E2E phone" } });
  expect(r.ok()).toBeTruthy();
  const { token } = (await r.json()) as { token: string };
  await page.addInitScript((tok) => {
    if (sessionStorage.getItem("e2e.seeded")) return; // seed once; later reloads keep the app's own state
    sessionStorage.setItem("e2e.seeded", "1");
    localStorage.setItem("wol.prefs.v1", JSON.stringify({ lang: "en", langChosen: true }));
    localStorage.setItem("wol.consentAt", new Date().toISOString());
    localStorage.setItem("wol.deviceToken", tok);
  }, token);
  return token;
}

/** Operator = a dashboard-like WebRTC peer: sends its mic, receives the phone video, uses the admin token. */
async function startOperator(browser: Browser, baseURL: string, token: string, sessionId: string) {
  const ctx = await browser.newContext({ permissions: ["microphone"] });
  const op = await ctx.newPage();
  await op.goto(`${baseURL}welcome`); // any same-origin HTML document: the operator code runs in page.evaluate
  await op.mouse.click(5, 5); // user activation, so the operator page may play audio (autoplay policy)
  await op.evaluate(
    async ({ token, sessionId }) => {
      const w = window as unknown as { __op: Record<string, unknown> };
      const msgs: Record<string, unknown>[] = [];
      const pc = new RTCPeerConnection();
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      // open signaling only after the async mic request, so onopen is attached before the socket can open
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/rtc/signal`);
      pc.addTrack(mic.getAudioTracks()[0]!, mic);
      pc.addTransceiver("video", { direction: "recvonly" });
      // play the phone user's voice like the dashboard does (Chromium computes audio energy for played tracks)
      const speaker = document.createElement("audio");
      document.body.appendChild(speaker);
      pc.ontrack = (e) => {
        if (e.track.kind === "audio") {
          speaker.srcObject = new MediaStream([e.track]);
          void speaker.play().catch(() => undefined);
        }
      };
      pc.onicecandidate = (e) => {
        if (e.candidate && ws.readyState === 1) ws.send(JSON.stringify({ type: "candidate", candidate: e.candidate.toJSON() }));
      };
      w.__op = { ws, pc, msgs };
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => ws.send(JSON.stringify({ token, session_id: sessionId }));
        ws.onclose = (e) => reject(new Error(`operator signaling closed ${e.code}`));
        ws.onmessage = async (m) => {
          const d = JSON.parse(m.data as string) as Record<string, unknown>;
          msgs.push(d);
          if (d.type === "ready") {
            await pc.setLocalDescription(await pc.createOffer());
            ws.send(JSON.stringify({ type: "offer", sdp: pc.localDescription!.sdp }));
          } else if (d.type === "answer") {
            await pc.setRemoteDescription({ type: "answer", sdp: d.sdp as string });
            resolve();
          }
        };
      });
    },
    { token, sessionId },
  );
  await expect.poll(() => op.evaluate(() => ((window as unknown as { __op: { pc: RTCPeerConnection } }).__op.pc.connectionState)), { timeout: 20_000 }).toBe("connected");
  const send = (msg: Record<string, unknown>) => op.evaluate((m) => (window as unknown as { __op: { ws: WebSocket } }).__op.ws.send(JSON.stringify(m)), msg);
  const inboundAudio = () =>
    op.evaluate(async () => {
      const pc = (window as unknown as { __op: { pc: RTCPeerConnection } }).__op.pc;
      let packets = 0;
      let energy = 0;
      (await pc.getStats()).forEach((s: Record<string, unknown>) => {
        if (s.type === "inbound-rtp" && s.kind === "audio") {
          packets = Number(s.packetsReceived ?? 0);
          energy = Number(s.totalAudioEnergy ?? 0);
        }
      });
      return { packets, energy };
    });
  return { op, ctx, send, inboundAudio };
}

const assertiveText = (page: Page) => page.locator('[aria-live="assertive"]').allInnerTexts().then((x) => x.join(" | "));

test("human call over WebRTC: incoming dialog, accept -> mic, audio both ways, mute, end; phone-initiated call", async ({ page, request, browser, baseURL }, info) => {
  await pairedPhone(page, request);
  await page.goto("./home");
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await page.getByRole("button", { name: "Start assistance" }).click();
  await expect(page.getByTestId("stream-state")).toHaveAttribute("data-state", "live", { timeout: 30_000 });
  const sessionId = (await page.evaluate(() => localStorage.getItem("wol.sessionId")))!;

  // no helper online yet: truthful message
  await page.getByRole("button", { name: "Speak to a person" }).click();
  await expect.poll(() => assertiveText(page)).toContain("No helper is online right now.");

  const admin = await adminToken(request);
  const { op, ctx, send, inboundAudio } = await startOperator(browser, baseURL!, admin, sessionId);

  // ---- operator calls the phone
  await send({ type: "call_request" });
  const dlg = page.getByRole("alertdialog", { name: "Your helper wants to talk" });
  await expect(dlg).toBeVisible();
  await expect(dlg).toBeFocused();
  await expect(dlg).toHaveAccessibleDescription(/Accept or decline/);
  expect((await rtcStats(page)).audioSenderTrack, "no phone mic while ringing").toBeNull();
  await axe(page, info, "13-incoming-call");
  await shot(page, info, "13-incoming-call", false);

  const phoneBefore = await rtcStats(page);
  await dlg.getByRole("button", { name: "Accept" }).click();
  await expect(dlg).toBeHidden();
  await expect.poll(async () => (await rtcStats(page)).audioSenderTrack, { timeout: 15_000 }).toMatchObject({ kind: "audio", readyState: "live", enabled: true });
  await expect(page.getByTestId("status-mic")).toHaveText(/Microphone: on for call/);
  await expect(page.getByRole("region", { name: "Call" })).toContainText("Speaking with your helper");
  await expect.poll(() => assertiveText(page)).toContain("You are now speaking to your helper.");

  // operator -> phone: inbound audio packets keep arriving AND carry sound (fake mic beep), not just silence
  await expect.poll(async () => (await rtcStats(page)).inboundAudioPackets ?? 0, { timeout: 15_000 }).toBeGreaterThan((phoneBefore.inboundAudioPackets ?? 0) + 50);
  await expect.poll(async () => (await rtcStats(page)).inboundAudioEnergy ?? 0, { timeout: 15_000 }).toBeGreaterThan(phoneBefore.inboundAudioEnergy ?? 0);
  // phone -> operator: the phone's (fake) microphone reaches the operator only now that the call is active
  await op.evaluate(() => void document.querySelector("audio")?.play().catch(() => undefined));
  const opBefore = await inboundAudio();
  await expect.poll(async () => (await inboundAudio()).energy, { timeout: 15_000 }).toBeGreaterThan(opBefore.energy);
  info.annotations.push({ type: "call-audio", description: JSON.stringify({ phone: await rtcStats(page), operator: await inboundAudio() }) });
  await axe(page, info, "14-active-call");
  await shot(page, info, "14-active-call", false);
  await shot(page, info, "14-active-call");

  // mute: the sender track is disabled (no audio leaves the phone), state is exposed
  const bar = page.getByRole("region", { name: "Call" });
  await bar.getByRole("button", { name: "Mute my microphone" }).click();
  await expect(bar.getByRole("button", { name: "Mute my microphone" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await rtcStats(page)).audioSenderTrack?.enabled).toBe(false);
  await expect(page.getByTestId("status-mic")).toHaveText(/muted/);

  // end call: mic detached from the sender and stopped
  await bar.getByRole("button", { name: "End call" }).click();
  await expect.poll(async () => (await rtcStats(page)).audioSenderTrack, { timeout: 10_000 }).toBeNull();
  await expect.poll(() => assertiveText(page)).toContain("The call has ended.");
  await expect(page.getByTestId("status-mic")).toHaveText(/Microphone: off/);
  const st = await request.get(`${BACKEND}/api/v1/sessions/${sessionId}/stream`, { headers: { Authorization: `Bearer ${admin}` } });
  expect(((await st.json()) as { rtc: { call: { state: string } } }).rtc.call.state).toBe("idle");

  // ---- phone asks for a person, operator accepts
  await page.getByRole("button", { name: "Speak to a person" }).click();
  await expect(page.getByRole("region", { name: "Call" })).toContainText("Calling your helper");
  expect((await rtcStats(page)).audioSenderTrack, "mic only once the call is active").toBeNull();
  await send({ type: "call_accept" });
  await expect.poll(async () => (await rtcStats(page)).audioSenderTrack, { timeout: 15_000 }).toMatchObject({ kind: "audio", readyState: "live" });
  // the operator hangs up
  await send({ type: "call_end" });
  await expect.poll(async () => (await rtcStats(page)).audioSenderTrack, { timeout: 10_000 }).toBeNull();
  await expect.poll(() => assertiveText(page)).toContain("The call has ended.");

  await ctx.close();
  // stop assistance: camera released
  await page.getByRole("button", { name: "Stop assistance" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop assistance" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session ended" })).toBeVisible();
  expect((await rtcStats(page)).connectionState).not.toBe("connected");
});

test("secure-context gate (simulated http on a phone)", async ({ page }, info) => {
  await page.addInitScript(() => Object.defineProperty(window, "isSecureContext", { value: false, configurable: true }));
  await page.goto("./");
  await expect(page.getByRole("heading", { level: 1, name: "Open the secure address" })).toBeVisible();
  await expect(page).toHaveTitle(/Open the secure address/);
  await expect(page.getByText(/Do not bypass security warnings/)).toBeVisible();
  await axe(page, info, "00-secure-context");
  await shot(page, info, "00-secure-context");
});
