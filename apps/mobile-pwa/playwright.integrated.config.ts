import { defineConfig, devices } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * INTEGRATED end-to-end test: real mobile UI -> real backend with REAL models (OCR, detection,
 * embeddings, Whisper). Chromium's fake camera plays a synthetic sign clip (.y4m) and its fake
 * microphone plays a synthetic spoken question (.wav). This proves STREAM -> REMEMBER -> ASK -> ANSWER
 * through the actual app, but it is still NOT a real-phone test.
 *
 * Prepare (repo root): see docs/PROJECT_REPORT.md "Test results" (y4m + wav fixtures in .dev-e2e/).
 * Backend: cd backend && WOL_DATA_DIR=../.dev-e2e/data WOL_ADMIN_PASSWORD=devpass HF_HUB_OFFLINE=1 \
 *          .venv/Scripts/python.exe -m uvicorn app.main:app --port 8013
 */
const ROOT = path.resolve(__dirname, "../..");
const FX = path.join(ROOT, ".dev-e2e");
const backend = process.env.WOL_E2E_BACKEND ?? "http://127.0.0.1:8013";
const port = 5198;
const media = (video: string, audio: string) => ({
  permissions: ["camera", "microphone"],
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${path.join(FX, video)}`,
      `--use-file-for-fake-audio-capture=${path.join(ROOT, "datasets", "speech_fixtures", audio)}`,
    ],
  },
});

export default defineConfig({
  testDir: "./e2e-integrated",
  testMatch: "integrated.spec.ts",
  outputDir: "./e2e-integrated/.results",
  timeout: 300_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${port}/m/`, trace: "retain-on-failure" },
  projects: [
    { name: "en", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, ...media("exit_sign.y4m", "en_sign_v0.wav") } },
    { name: "fr", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, ...media("sortie_secours.y4m", "fr_sign_v0.wav") } },
  ],
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: `http://localhost:${port}/m/`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { WOL_BACKEND: backend },
  },
});
