/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { VitePWA } from "vite-plugin-pwa";

const backend = process.env.WOL_BACKEND ?? "http://127.0.0.1:8000";
const https = process.env.WOL_HTTPS === "1";

export default defineConfig({
  base: "/m/",
  plugins: [
    react(),
    ...(https ? [basicSsl()] : []),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "World Out Loud",
        short_name: "Out Loud",
        description: "Assistive camera helper that reads signs and describes what it saw. Not a mobility aid.",
        start_url: "/m/",
        scope: "/m/",
        display: "standalone",
        orientation: "any",
        background_color: "#0a1422",
        theme_color: "#12325c",
        icons: [
          { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        // offline *shell* only - API calls are never cached (no false offline-AI claims)
        navigateFallback: "/m/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
      },
    }),
  ],
  server: {
    port: 5173,
    host: true,
    // Playwright writes traces under e2e/.results while the tests run; watching them can crash the dev server (EBUSY)
    watch: { ignored: ["**/e2e/.results/**", "**/e2e-integrated/results/**", "**/test-results/**"] },
    proxy: {
      "/api": { target: backend, changeOrigin: true, ws: true },
      "/health": { target: backend, changeOrigin: true },
    },
  },
  preview: { port: 4173, host: true },
  test: { environment: "jsdom", globals: true, setupFiles: ["./src/setupTests.ts"], testTimeout: 20000, include: ["src/**/*.test.{ts,tsx}"] },
});
