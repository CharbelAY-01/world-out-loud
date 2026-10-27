import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adminToken, axe, BACKEND, login, shot } from "./helpers";

/**
 * Streams a synthetic WebM through the real ingest WebSocket (stream_fixture.py, acting as a phone) and asserts
 * the dashboard's HLS <video> is really playing (currentTime advancing). Proves server + dashboard, not a real phone.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const python = process.env.WOL_PYTHON ?? path.join(repo, "backend", ".venv", "Scripts", "python.exe");
const video = process.env.WOL_E2E_VIDEO ?? path.join(repo, ".dev-dash", "walk.webm");

test("live page plays the HLS stream from a synthetic phone", async ({ page }, info) => {
  test.setTimeout(150_000);
  let proc: ChildProcess | null = null;
  try {
    const label = `E2E stream ${info.project.name} ${Date.now()}`;
    proc = spawn(python, [path.join(here, "stream_fixture.py"), "--base", BACKEND, "--token", await adminToken(), "--video", video, "--seconds", "60", "--label", label], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr?.on("data", (d) => (stderr += String(d)));
    const sessionId = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`stream fixture did not start: ${stderr}`)), 30_000);
      proc!.stdout?.on("data", (d) => {
        const line = String(d).trim().split("\n")[0] ?? "";
        try {
          const j = JSON.parse(line);
          clearTimeout(t);
          if (j.session_id) resolve(j.session_id);
          else reject(new Error(line));
        } catch {
          /* partial line */
        }
      });
      proc!.on("exit", (code) => reject(new Error(`fixture exited ${code}: ${stderr}`)));
    });

    await login(page);
    await page.goto(`live?session=${sessionId}`);
    await expect(page.getByRole("heading", { level: 1, name: "Live" })).toBeVisible();
    const vid = page.getByTestId("live-video");
    await expect(vid).toBeVisible({ timeout: 40_000 });
    // currentTime must advance: the video is genuinely playing, not just mounted
    await expect.poll(async () => vid.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 40_000 }).toBeGreaterThan(1);
    const t1 = await vid.evaluate((v: HTMLVideoElement) => v.currentTime);
    await page.waitForTimeout(3000);
    const t2 = await vid.evaluate((v: HTMLVideoElement) => v.currentTime);
    expect(t2 - t1).toBeGreaterThan(1.5);
    await expect(page.getByText("Live", { exact: true }).first()).toBeVisible();
    // measured player delay appears once PROGRAM-DATE-TIME is parsed
    await expect.poll(async () => page.getByText("Player delay (measured)").locator("..").textContent(), { timeout: 20_000 }).toMatch(/\d+(\.\d+)? (ms|s)/);
    // frames from the stream get kept and shown
    await expect(page.getByRole("list", { name: "Recent frames, newest first" })).toBeVisible({ timeout: 60_000 });
    console.log(`[live] currentTime advanced ${t1.toFixed(2)} -> ${t2.toFixed(2)} s; delay panel: ${await page.getByText("Player delay (measured)").locator("..").textContent()}`);
    await axe(page, "live");
    await shot(page, info, "11-live");
  } finally {
    proc?.kill();
  }
});
