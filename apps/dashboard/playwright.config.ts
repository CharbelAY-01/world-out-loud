import { defineConfig, devices } from "@playwright/test";

/**
 * Dashboard E2E. Requires a running backend + dashboard dev server (see e2e/README section in the final report):
 *   backend:   WOL_DATA_DIR=../.dev-dash WOL_ADMIN_PASSWORD=devpass python -m uvicorn app.main:app --port 8011
 *   dashboard: WOL_BACKEND=http://127.0.0.1:8011 npx vite --port 5174
 * Override with DASH_URL / WOL_E2E_BACKEND / WOL_E2E_PASSWORD.
 */
// Playwright's bundled Chromium has no H.264 decoder, and the server packages HLS as H.264, so the live test needs
// branded Chrome (default) or Edge. Set WOL_E2E_CHANNEL=msedge, or "chromium" for the bundled build.
const channel = process.env.WOL_E2E_CHANNEL ?? "chrome";
const browser = channel === "chromium" ? {} : { channel };

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/.results",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.DASH_URL ?? "http://localhost:5174/dashboard/",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], ...browser, viewport: { width: 1440, height: 900 } } },
    { name: "tablet-1024", use: { ...devices["Desktop Chrome"], ...browser, viewport: { width: 1024, height: 768 } } },
  ],
});
