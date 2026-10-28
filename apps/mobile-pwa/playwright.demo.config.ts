import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ACADEMIC DEMO E2E over HTTPS (production builds served by FastAPI with the local-CA certificate) with REAL
 * models: a "phone" browser (fake camera = EXIT sign clip, fake mic = spoken question) and a "dashboard" browser.
 * This Chromium does not have the local CA installed, so certificate errors are ignored IN THE TEST ONLY; the
 * chain/SAN/trust itself is verified by scripts/https_check.py. Still not a physical-phone test.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const base = process.env.WOL_DEMO_BASE ?? "https://127.0.0.1:8445";
export default defineConfig({
  testDir: "./e2e-integrated",
  testMatch: "demo.spec.ts",
  outputDir: "./e2e-integrated/.results",
  timeout: 300_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: base,
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        `--use-file-for-fake-video-capture=${path.join(ROOT, ".dev-e2e", "exit_sign.y4m")}`,
        `--use-file-for-fake-audio-capture=${path.join(ROOT, "datasets", "speech_fixtures", "en_sign_v0.wav")}`,
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  },
});
