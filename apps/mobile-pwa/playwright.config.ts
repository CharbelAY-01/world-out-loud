import { defineConfig, devices } from "@playwright/test";

/**
 * E2E against a REAL backend (no mocks). Start the database (docker compose up -d db) and the backend first, e.g.:
 *   cd backend && WOL_DATA_DIR=../.dev-mobile2 WOL_ADMIN_PASSWORD=devpass WOL_OCR_BACKEND=none WOL_DETECTOR_BACKEND=none \
 *     WOL_EMBEDDING_BACKEND=hashing WOL_ASR_BACKEND=none WOL_CORS_ORIGINS='["http://localhost:5196","https://localhost:5196"]' \
 *     .venv/Scripts/python.exe -m uvicorn app.main:app --port 8032
 * The Vite dev proxy rewrites the Host header, so the signaling origin check needs the dev origin listed in
 * WOL_CORS_ORIGINS. Chromium's fake capture device provides a synthetic camera / microphone (this is NOT a
 * real-phone test).
 */
const backend = process.env.WOL_E2E_BACKEND ?? "http://127.0.0.1:8032";
const port = Number(process.env.WOL_E2E_PORT ?? 5196);
/** WOL_E2E_HTTPS=1 runs against the self-signed HTTPS dev server (same mode a real phone uses: https + wss). */
const https = process.env.WOL_E2E_HTTPS === "1";
const origin = `${https ? "https" : "http"}://localhost:${port}`;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/.results",
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `${origin}/m/`,
    ignoreHTTPSErrors: https,
    trace: "retain-on-failure",
    permissions: ["camera", "microphone"],
    launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
  projects: [
    { name: "phone-320", use: { ...devices["Desktop Chrome"], viewport: { width: 320, height: 640 }, isMobile: false, hasTouch: true } },
    { name: "phone-390", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: "landscape-844", use: { ...devices["Desktop Chrome"], viewport: { width: 844, height: 390 }, hasTouch: true } },
  ],
  webServer: {
    command: `npx vite --port ${port} --strictPort`,
    url: `${origin}/m/`,
    ignoreHTTPSErrors: https,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { WOL_BACKEND: backend, ...(https ? { WOL_HTTPS: "1" } : {}) },
  },
});
