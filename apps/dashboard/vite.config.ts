/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backend = process.env.WOL_BACKEND ?? "http://127.0.0.1:8000";

export default defineConfig({
  base: "/dashboard/",
  plugins: [react()],
  server: {
    port: 5174,
    host: true,
    proxy: {
      "/api": { target: backend, changeOrigin: true, ws: true },
      "/health": { target: backend, changeOrigin: true },
    },
  },
  preview: { port: 4174 },
  test: { environment: "jsdom", globals: true, setupFiles: ["./src/setupTests.ts"], include: ["src/**/*.test.{ts,tsx}"] },
});
