/** Shared E2E helpers: real backend access, axe scans, screenshots, media-track spy, WebRTC test hook. */
import { expect, type Page, type APIRequestContext, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const BACKEND = process.env.WOL_E2E_BACKEND ?? "http://127.0.0.1:8032";
export const ADMIN_PASSWORD = process.env.WOL_ADMIN_PASSWORD ?? "devpass";
const SHOTS = path.join(HERE, "screenshots");
const AXE_OUT = path.join(HERE, ".results", "axe");
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(AXE_OUT, { recursive: true });

export async function pairingCode(request: APIRequestContext): Promise<string> {
  const token = await adminToken(request);
  const res = await request.post(`${BACKEND}/api/v1/devices/pairing-codes`, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).code as string;
}

/** Axe scan (WCAG 2.0/2.1/2.2 A+AA rules); fails on serious/critical violations, records all results. */
export async function axe(page: Page, info: TestInfo, name: string) {
  // wait for transitions to settle so contrast is computed on final colours
  await page.waitForTimeout(250);
  const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  const summary = r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }));
  fs.writeFileSync(path.join(AXE_OUT, `${info.project.name}-${name}.json`), JSON.stringify({ passes: r.passes.length, violations: summary }, null, 2));
  const bad = summary.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad, `axe serious/critical on ${name}`).toEqual([]);
}

/** Viewport screenshot (what the user sees) + full-page one with the fixed bottom nav placed in flow. */
export async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  // no horizontal scrolling at any tested width (WCAG 1.4.10 reflow)
  const { sw, vw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }));
  expect(sw, `horizontal overflow on ${name}`).toBeLessThanOrEqual(vw);
  await page.screenshot({ path: path.join(SHOTS, `${info.project.name}-${name}.png`) });
  if (fullPage) {
    const style = await page.addStyleTag({ content: "nav[aria-label],header{position:static!important} main{padding-bottom:0!important}" });
    await page.screenshot({ path: path.join(SHOTS, `${info.project.name}-${name}-full.png`), fullPage: true });
    await style.evaluate((el) => el.remove());
  }
}

/** Record every MediaStream the app opens so the test can prove the tracks are released. */
export const TRACK_SPY = `
  (() => {
    const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.__wolStreams = [];
    navigator.mediaDevices.getUserMedia = async (c) => { const s = await orig(c); window.__wolStreams.push({ kind: c && c.video ? "video" : "audio", s }); return s; };
  })();`;
export const liveTracks = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __wolStreams: { kind: string; s: MediaStream }[] }).__wolStreams ?? []).flatMap((x) =>
      x.s.getTracks().filter((t) => t.readyState === "live").map(() => x.kind),
    ),
  );

export type RtcDebug = {
  connectionState: string;
  framesEncoded: number | null;
  bytesSent: number | null;
  inboundAudioPackets: number | null;
  inboundAudioEnergy: number | null;
  audioSenderTrack: { kind: string; readyState: string; enabled: boolean } | null;
};
/** read-only test hook exposed by the dev build (LiveContext): numbers come from RTCPeerConnection.getStats() */
export const rtcStats = (page: Page) =>
  page.evaluate(async () => {
    const h = (window as unknown as { __wolRtc?: { stats: () => Promise<unknown> } }).__wolRtc;
    return ((await h?.stats()) ?? { connectionState: "none", framesEncoded: null, bytesSent: null, inboundAudioPackets: null, inboundAudioEnergy: null, audioSenderTrack: null }) as RtcDebug;
  });


/** Admin (dashboard operator) token for the test backend; cached per worker (the login route is rate limited). */
let cachedAdmin: string | null = null;
export async function adminToken(request: APIRequestContext): Promise<string> {
  if (cachedAdmin) return cachedAdmin;
  const login = await request.post(`${BACKEND}/api/v1/auth/login`, { data: { password: ADMIN_PASSWORD } });
  expect(login.ok(), "admin login on the test backend").toBeTruthy();
  cachedAdmin = (await login.json()).token as string;
  return cachedAdmin;
}

