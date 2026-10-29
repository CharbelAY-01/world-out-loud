import { chromium, expect, test, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adminToken, axe, BACKEND, login, shot } from "./helpers";

/**
 * Real-browser WebRTC E2E against a REAL backend: scripts/rtc_phone_sim.py is a genuine aiortc peer acting as the
 * phone (rendered sign scenes as camera video + a 440 Hz tone as its microphone). Proves dashboard <-> server
 * WebRTC (video relay, two-way call audio, call signalling); it is NOT evidence that a physical phone works.
 *
 * Chromium's fake devices: --use-fake-device-for-media-stream gives a beeping fake microphone,
 * --use-fake-ui-for-media-stream auto-accepts the permission prompt (the app still only asks on Call/Accept).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const python = process.env.WOL_PYTHON ?? path.join(repo, "backend", ".venv", "Scripts", "python.exe");
const PASSWORD = process.env.WOL_E2E_PASSWORD ?? "devpass";
const FAKE_MEDIA = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"];

test.use({ launchOptions: { args: FAKE_MEDIA } });

interface SimStatus {
  session_id: string;
  call_states: string[];
  heard_peak_during_call: number;
  heard_peak_outside_call: number;
  heard_peak_hangup_tail?: number;
}

async function startSim(opts: {
  autoAccept: boolean;
  seconds: number;
}): Promise<{ proc: ChildProcess; sessionId: string; statusFile: string }> {
  const statusFile = path.join(os.tmpdir(), `wol-rtc-sim-${process.pid}-${Date.now()}.json`);
  const args = [
    path.join(repo, "scripts", "rtc_phone_sim.py"),
    "--base",
    BACKEND,
    "--admin-password",
    PASSWORD,
    "--status-file",
    statusFile,
    "--seconds",
    String(opts.seconds),
  ];
  if (opts.autoAccept) args.push("--auto-accept");
  const proc = spawn(python, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  proc.stderr?.on("data", (d) => (stderr += String(d)));
  const sessionId = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`phone simulator did not start: ${stderr}`)), 45_000);
    proc.stdout?.on("data", (d) => {
      for (const line of String(d).split(/\r?\n/)) {
        try {
          const j = JSON.parse(line) as { session_id?: string };
          if (j.session_id) {
            clearTimeout(t);
            resolve(j.session_id);
          }
        } catch {
          /* partial line */
        }
      }
    });
    proc.on("exit", (code) => reject(new Error(`simulator exited ${code}: ${stderr}`)));
  });
  return { proc, sessionId, statusFile };
}

const readSim = (f: string) => JSON.parse(fs.readFileSync(f, "utf-8")) as SimStatus;

/** Test-only instrumentation: keep references to peer connections and getUserMedia calls/tracks. */
async function instrument(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __pcs: RTCPeerConnection[];
      __gum: number;
      __micTracks: MediaStreamTrack[];
    };
    w.__pcs = [];
    w.__gum = 0;
    w.__micTracks = [];
    const Orig = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Orig {
      constructor(cfg?: RTCConfiguration) {
        super(cfg);
        w.__pcs.push(this);
      }
    } as typeof RTCPeerConnection;
    const md = navigator.mediaDevices;
    if (md?.getUserMedia) {
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = async (c?: MediaStreamConstraints) => {
        w.__gum++;
        const s = await orig(c);
        w.__micTracks.push(...s.getAudioTracks());
        return s;
      };
    }
  });
}

/** Inbound stats from the newest open peer connection. */
async function inbound(page: Page) {
  return page.evaluate(async () => {
    const w = window as unknown as { __pcs: RTCPeerConnection[] };
    const pc = [...w.__pcs].reverse().find((p) => p.connectionState !== "closed");
    if (!pc) return null;
    const out: {
      framesDecoded: number;
      width: number;
      audioLevel: number;
      totalAudioEnergy: number;
      senderTrack: string | null;
    } = {
      framesDecoded: 0,
      width: 0,
      audioLevel: 0,
      totalAudioEnergy: 0,
      senderTrack: null,
    };
    (await pc.getStats()).forEach((s: Record<string, unknown>) => {
      if (s.type === "inbound-rtp" && s.kind === "video") {
        out.framesDecoded = Number(s.framesDecoded ?? 0);
        out.width = Number(s.frameWidth ?? 0);
      }
      if (s.type === "inbound-rtp" && s.kind === "audio") {
        out.audioLevel = Number(s.audioLevel ?? 0);
        out.totalAudioEnergy = Number(s.totalAudioEnergy ?? 0);
      }
    });
    const tx = pc.getTransceivers().find((x) => x.receiver.track.kind === "audio");
    out.senderTrack = tx?.sender.track ? tx.sender.track.readyState : null;
    return out;
  });
}

/** Mean luma of the current video frame (placeholder is dark; the simulated sign scenes are bright). */
async function frameBrightness(page: Page) {
  return page.getByTestId("rtc-video").evaluate((v: HTMLVideoElement) => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const g = c.getContext("2d")!;
    g.drawImage(v, 0, 0, 64, 36);
    const d = g.getImageData(0, 0, 64, 36).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
    return sum / (d.length / 4);
  });
}

test("WebRTC live video + two-way call with a synthetic aiortc phone", async ({ page, context }, info) => {
  test.setTimeout(240_000);
  await adminToken();
  const sim = await startSim({ autoAccept: true, seconds: 150 });
  try {
    await instrument(page);
    await login(page);
    const t0 = Date.now();
    await page.goto(`live?session=${sim.sessionId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Live" })).toBeVisible();
    const video = page.getByTestId("rtc-video");
    await expect(video).toBeVisible();

    // genuinely playing live phone frames
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 30_000 })
      .toBeGreaterThan(0);
    await expect(page.getByText("LIVE · WebRTC")).toBeVisible({ timeout: 30_000 });
    const liveAfterMs = Date.now() - t0;
    const a = await inbound(page);
    const ct1 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    await page.waitForTimeout(3000);
    const b = await inbound(page);
    const ct2 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    expect(ct2 - ct1).toBeGreaterThan(2);
    expect(b!.framesDecoded - a!.framesDecoded).toBeGreaterThan(10);
    const lum = await frameBrightness(page);
    expect(lum, "frame should be a bright simulated sign scene, not the dark placeholder").toBeGreaterThan(
      60,
    );
    console.log(
      `[webrtc] live after ${liveAfterMs} ms; ${b!.width}px wide; framesDecoded ${a!.framesDecoded} -> ${b!.framesDecoded} in 3 s; currentTime ${ct1.toFixed(2)} -> ${ct2.toFixed(2)}; mean luma ${lum.toFixed(0)}`,
    );
    // no microphone on page load; audio sender has no track
    expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(0);
    expect(b!.senderTrack).toBeNull();
    // measured stats rendered
    await expect(page.getByText(/^\d+ fps$/)).toBeVisible({ timeout: 10_000 });
    console.log(
      `[webrtc] stats panel: ${(await page.locator("dl").filter({ hasText: "Frame rate" }).first().innerText()).replace(/\n/g, " | ")}`,
    );
    await axe(page, "live-webrtc-idle");
    await shot(page, info, "21-webrtc-live");

    // overview + devices show WebRTC transport
    const p2 = await context.newPage();
    await login(p2);
    await expect(p2.getByText("WebRTC", { exact: true }).first()).toBeVisible({ timeout: 15_000 });

    // call the user; the simulator auto-accepts
    const sim0 = readSim(sim.statusFile);
    await page.getByRole("button", { name: "Call user" }).click();
    await expect(page.getByText("Your microphone is live to the user.", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("button", { name: "Hang up" })).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(1);
    // the phone's 440 Hz tone reaches the dashboard
    await expect
      .poll(async () => (await inbound(page))!.totalAudioEnergy, { timeout: 15_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await inbound(page))!.audioLevel, { timeout: 15_000 })
      .toBeGreaterThan(0.01);
    const audioStats = await inbound(page);
    expect(audioStats!.senderTrack).toBe("live");
    // the dashboard's fake-mic beep reaches the phone, only during the call
    await expect
      .poll(() => readSim(sim.statusFile).heard_peak_during_call, { timeout: 20_000 })
      .toBeGreaterThan(1000);
    const simA = readSim(sim.statusFile);
    expect(simA.heard_peak_outside_call).toBe(0);
    expect(simA.call_states).toContain("active");
    console.log(
      `[webrtc] call: phone audioLevel ${audioStats!.audioLevel.toFixed(3)}, totalAudioEnergy ${audioStats!.totalAudioEnergy.toFixed(3)}; sim heard peak during ${simA.heard_peak_during_call}, outside ${simA.heard_peak_outside_call} (before call: ${sim0.heard_peak_outside_call})`,
    );
    await expect(page.getByTestId("call-duration")).toHaveText(/^0:0[1-9]|^0:[1-5]\d/, { timeout: 5000 });
    await p2.reload();
    await expect(p2.getByText("Call active").first()).toBeVisible({ timeout: 15_000 });
    await shot(p2, info, "25-overview-webrtc-call");
    await p2.close();
    // the local level meter is measured from the fake mic (it beeps periodically, so poll for a non-zero reading)
    await expect
      .poll(
        async () =>
          Number(
            await page
              .getByRole("meter", { name: "Your microphone level (measured)" })
              .getAttribute("aria-valuenow"),
          ),
        { timeout: 10_000, intervals: [100] },
      )
      .toBeGreaterThan(0);
    await axe(page, "live-webrtc-call-active");
    await shot(page, info, "23-webrtc-call-active");

    // mute
    const mute = page.getByRole("button", { name: "Mute my mic" });
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByText("Your microphone is muted. The user cannot hear you.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("meter", { name: "Your microphone level (measured)" })).toHaveAttribute(
      "aria-valuenow",
      "0",
      { timeout: 3000 },
    );
    await mute.click();
    await expect(mute).toHaveAttribute("aria-pressed", "false");

    // hang up -> idle, mic released
    await page.getByRole("button", { name: "Hang up" }).click();
    await expect(page.getByRole("button", { name: "Call user" })).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole("status").filter({ hasText: "The call was ended from the dashboard." }),
    ).toBeVisible();
    const tracks = await page.evaluate(() =>
      (window as unknown as { __micTracks: MediaStreamTrack[] }).__micTracks.map((t) => t.readyState),
    );
    expect(tracks.length).toBeGreaterThan(0);
    expect(tracks.every((s) => s === "ended")).toBe(true);
    expect((await inbound(page))!.senderTrack).toBeNull();
    // video keeps playing after the call
    const c3 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    await page.waitForTimeout(1500);
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(c3 + 0.8);
    const fin = readSim(sim.statusFile);
    expect(fin.call_states.at(-1)).toBe("idle");
    // Before the call the phone heard exact silence (asserted above). The server stops forwarding and clears its
    // queue at hang-up, but audio already in flight / in the receiver's jitter buffer can still be decoded for a
    // few hundred ms after the phone saw "idle" (the real phone app also mutes the helper's audio locally then).
    // Measured separately as heard_peak_hangup_tail; outside that 0.5 s window only an inaudible residue is allowed.
    console.log(
      `[webrtc] after hang-up: tail peak ${fin.heard_peak_hangup_tail}, later peak ${fin.heard_peak_outside_call}`,
    );
    expect(fin.heard_peak_outside_call).toBeLessThan(100);
  } finally {
    sim.proc.kill();
  }
});

test("ringing state, cancel, and operator microphone denied", async ({ page }, info) => {
  test.setTimeout(180_000);
  await adminToken();
  const sim = await startSim({ autoAccept: false, seconds: 100 });
  try {
    await instrument(page);
    await login(page);
    await page.goto(`live?session=${sim.sessionId}`);
    await expect(page.getByText("LIVE · WebRTC")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Call user" }).click();
    await expect(page.getByText("Ringing… waiting for the user to accept")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => readSim(sim.statusFile).call_states).toContain("ringing");
    await axe(page, "live-webrtc-ringing");
    await shot(page, info, "22-webrtc-ringing");
    await page.getByRole("button", { name: "Cancel call" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "The call was ended from the dashboard." }),
    ).toBeVisible({ timeout: 10_000 });
    const tracks = await page.evaluate(() =>
      (window as unknown as { __micTracks: MediaStreamTrack[] }).__micTracks.map((t) => t.readyState),
    );
    expect(tracks.every((s) => s === "ended")).toBe(true);
    expect(readSim(sim.statusFile).heard_peak_outside_call).toBe(0);

    // Separate browser WITHOUT the auto-accept flag and no microphone permission: getUserMedia is refused.
    // (Headless Chromium has no prompt UI and rejects with NotSupportedError rather than NotAllowedError.)
    const channel = info.project.use.channel;
    const b2 = await chromium.launch({ channel, args: ["--use-fake-device-for-media-stream"] });
    try {
      const ctx = await b2.newContext({ viewport: info.project.use.viewport ?? undefined, permissions: [] });
      const p = await ctx.newPage();
      await login(p);
      await p.goto(`live?session=${sim.sessionId}`);
      await expect(p.getByText("LIVE · WebRTC")).toBeVisible({ timeout: 30_000 });
      await p.getByRole("button", { name: "Call user" }).click();
      await expect(
        p.getByText(/Microphone access was blocked|did not allow microphone access|No microphone was found/),
      ).toBeVisible({ timeout: 15_000 });
      console.log(
        `[webrtc] mic denied path: "${(await p.getByRole("alert").filter({ hasText: "Microphone problem" }).innerText()).replace(/\n/g, " ")}"`,
      );
      await expect(p.getByRole("button", { name: "Call user" })).toBeVisible();
      expect(readSim(sim.statusFile).call_states.at(-1)).toBe("idle");
      await axe(p, "live-webrtc-mic-denied");
      await shot(p, info, "24-webrtc-mic-denied");
    } finally {
      await b2.close();
    }
  } finally {
    sim.proc.kill();
  }
});
