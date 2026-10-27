import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { DICTS } from "../src/i18n/strings";

const BACKEND = process.env.WOL_E2E_BACKEND ?? "http://127.0.0.1:8013";
const OUT = path.join(__dirname, "results");
fs.mkdirSync(OUT, { recursive: true });

const EXPECTED = { en: { text: "EXIT", answer: /The sign says: “?EXIT/ }, fr: { text: "SORTIE DE SECOURS", answer: /Le panneau indique : «?\s?SORTIE DE SECOURS/ } };

test("voice question about the sign in view is answered from the stored frame", async ({ page, request }, info) => {
  const lang = info.project.name as "en" | "fr";
  const t = DICTS[lang];
  const login = await request.post(`${BACKEND}/api/v1/auth/login`, { data: { password: process.env.WOL_ADMIN_PASSWORD ?? "devpass" } });
  const admin = { Authorization: `Bearer ${(await login.json()).token}` };
  const code = (await (await request.post(`${BACKEND}/api/v1/devices/pairing-codes`, { headers: admin })).json()).code;
  const t0 = Date.now();
  const marks: Record<string, number> = {};

  await page.goto(`./?pair=${code}`);
  await page.getByText(lang === "fr" ? "Français" : "English", { exact: true }).click();
  await page.getByRole("button", { name: t["common.continue"] }).click();
  await page.getByRole("checkbox", { name: new RegExp(t["consent.checkbox"].slice(0, 12)) }).check();
  await page.getByRole("button", { name: t["consent.accept"] }).click();
  await page.getByRole("button", { name: t["pair.submit"] }).click();
  await expect(page.getByRole("heading", { level: 1, name: t["perm.title"] })).toBeVisible();
  await page.getByRole("button", { name: t["perm.continue"] }).click();
  await page.getByRole("button", { name: t["home.start"] }).click();
  await expect(page.getByTestId("stream-state")).toHaveAttribute("data-state", "live", { timeout: 30_000 });
  marks.live_ms = Date.now() - t0;
  const token = await page.evaluate(() => localStorage.getItem("wol.deviceToken"));
  const sid = await page.evaluate(() => localStorage.getItem("wol.sessionId"));
  const dev = { Authorization: `Bearer ${token}` };

  // REMEMBER: the server selects and analyses a frame with the sign text (real EasyOCR)
  await expect
    .poll(async () => {
      const r = await request.get(`${BACKEND}/api/v1/frames?session_id=${sid}`, { headers: dev });
      const items = (await r.json()).items as { text_content: string }[];
      return items.map((f) => f.text_content).join(" ");
    }, { timeout: 120_000, intervals: [2000] })
    .toContain(EXPECTED[lang].text.toLowerCase());
  marks.first_text_frame_ms = Date.now() - t0;
  const frames = (await (await request.get(`${BACKEND}/api/v1/frames?session_id=${sid}`, { headers: dev })).json()).total;

  // ASK by voice (fake mic plays the spoken question) -> real Whisper -> ANSWER
  const tAsk = Date.now();
  await page.getByRole("button", { name: t["ask.button"], exact: true }).click();
  await page.waitForTimeout(3500);
  await page.getByRole("button", { name: t["ask.buttonStop"] }).click();
  const answer = page.getByRole("article");
  await expect(answer).toBeVisible({ timeout: 120_000 });
  await expect(answer).toContainText(EXPECTED[lang].answer, { timeout: 60_000 });
  marks.ask_to_answer_ms = Date.now() - tAsk;

  const hist = (await (await request.get(`${BACKEND}/api/v1/questions?session_id=${sid}`, { headers: dev })).json())[0];
  expect(hist.input_mode).toBe("voice");
  expect(hist.mode).toBe("evidence");
  expect(hist.abstained).toBe(false);
  expect(hist.evidence[0].used_text).toContain(EXPECTED[lang].text);
  await page.screenshot({ path: path.join(OUT, `${lang}-answer.png`) });
  const result = { lang, transcript: hist.question, transcript_original: hist.transcript_original, answer: hist.text,
    asr_ms: hist.timings.asr_ms, server_answer_ms: hist.timings.total_ms, frames_stored: frames, ...marks };
  fs.writeFileSync(path.join(OUT, `${lang}.json`), JSON.stringify(result, null, 2));
  info.annotations.push({ type: "result", description: JSON.stringify(result) });

  // cleanup: erase the session through the API (media, rows, vectors)
  expect((await request.delete(`${BACKEND}/api/v1/sessions/${sid}`, { headers: dev })).ok()).toBeTruthy();
});
