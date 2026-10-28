import { test, expect, type Page, type APIRequestContext } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, "results");
fs.mkdirSync(OUT, { recursive: true });
const PW = process.env.WOL_ADMIN_PASSWORD ?? "devpass";

/** test-only instrumentation: remember every RTCPeerConnection the page creates (the production build has no hook) */
const CAPTURE_PCS = `(() => { const O = window.RTCPeerConnection; window.__pcs = [];
  window.RTCPeerConnection = function (...a) { const pc = new O(...a); window.__pcs.push(pc); return pc; };
  window.RTCPeerConnection.prototype = O.prototype; })();`;

type Stats = { state: string; videoIn: number; videoOut: number; audioInEnergy: number; audioSender: string | null };
const stats = (page: Page) =>
  page.evaluate(async () => {
    const pcs = (window as unknown as { __pcs?: RTCPeerConnection[] }).__pcs ?? [];
    const pc = pcs.filter((p) => p.connectionState !== "closed").at(-1);
    const r: Stats = { state: pc?.connectionState ?? "none", videoIn: 0, videoOut: 0, audioInEnergy: 0, audioSender: null };
    if (!pc) return r;
    (await pc.getStats()).forEach((s: Record<string, unknown>) => {
      if (s.type === "inbound-rtp" && s.kind === "video") r.videoIn = Number(s.framesDecoded ?? 0);
      if (s.type === "outbound-rtp" && s.kind === "video") r.videoOut = Number(s.framesEncoded ?? 0);
      if (s.type === "inbound-rtp" && s.kind === "audio") r.audioInEnergy = Number(s.totalAudioEnergy ?? 0);
    });
    const snd = pc.getSenders().find((x) => x.track?.kind === "audio");
    r.audioSender = snd?.track ? `${snd.track.readyState}:${snd.track.enabled}` : null;
    return r;
  });

async function api(request: APIRequestContext, token: string, method: "get" | "post" | "delete", url: string, data?: unknown) {
  const r = await request[method](url, { headers: { Authorization: `Bearer ${token}` }, data, ignoreHTTPSErrors: true });
  expect(r.ok(), `${method} ${url} -> ${r.status()}`).toBeTruthy();
  return r.status() === 204 ? null : r.json();
}

test("academic demo over HTTPS: phone WebRTC -> dashboard video -> two-way call -> AI question during call -> recall -> delete", async ({ browser, request }) => {
  const t0 = Date.now();
  const marks: Record<string, number | string | boolean> = {};
  const login = await request.post("/api/v1/auth/login", { data: { password: PW }, ignoreHTTPSErrors: true });
  const admin = (await login.json()).token as string;
  const { code } = await api(request, admin, "post", "/api/v1/devices/pairing-codes");

  // ---------- phone: guided onboarding through the real UI (pairing link prefilled, as from the dashboard QR)
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["camera", "microphone"] });
  const phone = await phoneCtx.newPage();
  await phone.addInitScript(CAPTURE_PCS);
  await phone.goto(`/m/?pair=${code}`);
  await phone.getByText("English", { exact: true }).click();
  await phone.getByRole("button", { name: "Continue" }).click();
  await phone.getByRole("checkbox").check();
  await phone.getByRole("button", { name: /Accept and continue/ }).click();
  await phone.getByRole("button", { name: /Pair phone/ }).click();
  await phone.getByRole("button", { name: /Continue to home/ }).click();
  await phone.getByRole("button", { name: "Start assistance" }).click();
  await expect(phone.getByTestId("stream-state")).toHaveAttribute("data-state", "live", { timeout: 40_000 });
  marks.phone_live_ms = Date.now() - t0;
  const sid = (await phone.evaluate(() => localStorage.getItem("wol.sessionId")))!;
  expect((await stats(phone)).audioSender, "no phone microphone before any call").toBeNull();

  // ---------- the server ingests real WebRTC frames into the memory pipeline (real EasyOCR)
  await expect
    .poll(
      async () => {
        const f = await api(request, admin, "get", `/api/v1/frames?session_id=${sid}`);
        return (f.items as { text_content: string }[]).map((x) => x.text_content).join(" ");
      },
      { timeout: 120_000, intervals: [2000] },
    )
    .toContain("exit");
  marks.first_text_frame_ms = Date.now() - t0;
  const st = await api(request, admin, "get", `/api/v1/sessions/${sid}/stream`);
  expect(st.transport).toBe("webrtc");
  marks.frames_sampled = st.rtc.frames_sampled;

  // ---------- dashboard: live WebRTC video of the phone
  const dashCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["microphone"] });
  const dash = await dashCtx.newPage();
  await dash.addInitScript(CAPTURE_PCS);
  await dash.addInitScript((t) => sessionStorage.setItem("wol.dashboard.token", t), admin);
  await dash.goto(`/dashboard/live?session=${sid}`);
  await dash.bringToFront();
  const video = dash.getByTestId("rtc-video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 40_000 }).toBeGreaterThan(0);
  const v1 = (await stats(dash)).videoIn;
  await dash.waitForTimeout(3000);
  const v2 = (await stats(dash)).videoIn;
  expect(v2 - v1, "dashboard keeps decoding live phone frames").toBeGreaterThan(10);
  marks.dashboard_fps_measured = Math.round((v2 - v1) / 3);

  // ---------- operator calls; the phone user accepts through the accessible dialog
  await dash.getByRole("button", { name: "Call user" }).click();
  await phone.bringToFront(); // two pages in one test: only the front page can hold focus
  const dlg = phone.getByRole("alertdialog", { name: /wants to talk/ });
  await expect(dlg).toBeVisible();
  await expect(dlg).toBeFocused(); // focus on the dialog: screen readers announce "...wants to talk. Accept or decline."
  await expect(dlg).toHaveAccessibleDescription(/Accept or decline/);
  expect((await stats(phone)).audioSender, "no phone microphone while ringing").toBeNull();
  await dlg.getByRole("button", { name: "Accept" }).click();
  const pBefore = await stats(phone);
  const dBefore = await stats(dash);
  await expect.poll(async () => (await stats(phone)).audioInEnergy, { timeout: 20_000 }).toBeGreaterThan(pBefore.audioInEnergy);
  await expect.poll(async () => (await stats(dash)).audioInEnergy, { timeout: 20_000 }).toBeGreaterThan(dBefore.audioInEnergy);
  expect((await stats(phone)).audioSender).toMatch(/^live/);
  marks.call_audio_both_ways = true;

  // ---------- AI question DURING the call (voice): call mic paused, real Whisper, grounded answer from the frame
  await phone.getByRole("button", { name: "Ask AI" }).click();
  await phone.waitForTimeout(3500);
  await phone.getByRole("button", { name: "Stop and send" }).click();
  await expect(phone.getByRole("article").first()).toContainText(/The sign says: “?EXIT/, { timeout: 120_000 });
  const hist = await api(request, admin, "get", `/api/v1/questions?session_id=${sid}`);
  expect(hist[0].input_mode).toBe("voice");
  expect(hist[0].evidence[0].used_text).toContain("EXIT");
  marks.answer = hist[0].text;
  marks.transcript = hist[0].question;
  marks.asr_ms = hist[0].timings.asr_ms;
  await expect.poll(async () => (await stats(phone)).audioSender, { timeout: 10_000 }).toBe("live:true");

  // ---------- recall a past sign (memory), then the phone user ends the call
  const recall = await api(request, admin, "post", "/api/v1/questions", { session_id: sid, text: "What did the sign say?", language: "en", input_mode: "text" });
  expect(recall.text).toContain("EXIT");
  await phone.getByRole("region", { name: "Call" }).getByRole("button", { name: "End call" }).click();
  await expect.poll(async () => (await stats(phone)).audioSender, { timeout: 10_000 }).toBeNull();
  await expect.poll(async () => (await stats(dash)).audioSender, { timeout: 10_000 }).toBeNull();

  // ---------- delete the session: media, rows, vectors and both peer connections
  const del = await api(request, admin, "delete", `/api/v1/sessions/${sid}`);
  expect(del.frames).toBeGreaterThan(0);
  const gone = await request.get(`/api/v1/sessions/${sid}`, { headers: { Authorization: `Bearer ${admin}` }, ignoreHTTPSErrors: true });
  expect(gone.status()).toBe(404);
  await phone.screenshot({ path: path.join(OUT, "demo-phone-final.png") });
  marks.total_ms = Date.now() - t0;
  fs.writeFileSync(path.join(OUT, "demo.json"), JSON.stringify(marks, null, 2));
  console.log("[demo]", JSON.stringify(marks));
  await phoneCtx.close();
  await dashCtx.close();
});
