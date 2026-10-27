import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PASSWORD = process.env.WOL_E2E_PASSWORD ?? "devpass";
const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOTS = path.join(here, "screenshots");

export const BACKEND = process.env.WOL_E2E_BACKEND ?? "http://127.0.0.1:8011";
let cachedToken: string | null = null;

/**
 * One API login per worker, reused across tests: the backend rate-limits /auth/login (8 per minute), and
 * repeated UI logins made the suite flaky. The real login form is still exercised by loginViaUi().
 */
export async function adminToken(): Promise<string> {
  if (cachedToken) return cachedToken;
  const r = await fetch(`${BACKEND}/api/v1/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: PASSWORD }) });
  if (!r.ok) throw new Error(`admin login failed: HTTP ${r.status}`);
  cachedToken = ((await r.json()) as { token: string }).token;
  return cachedToken;
}

export async function login(page: Page) {
  const token = await adminToken();
  await page.addInitScript((t) => sessionStorage.setItem("wol.dashboard.token", t), token);
  await page.goto("./");
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
}

export async function loginViaUi(page: Page) {
  await page.goto("login");
  await expect(page.getByRole("heading", { name: "World Out Loud" })).toBeVisible();
  await page.getByLabel("Administrator password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
}

export async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, `${info.project.name}-${name}.png`), fullPage });
}

/** Run axe (WCAG 2.x A/AA rules) and fail on serious/critical violations. Returns all violations for logging. */
export async function axe(page: Page, label: string) {
  const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const summary = res.violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
  console.log(`[axe] ${label}: ${res.violations.length} violation(s)${summary.length ? "\n  " + summary.join("\n  ") : ""}`);
  expect(bad, `serious/critical axe violations on ${label}:\n${summary.join("\n")}`).toEqual([]);
  return res.violations;
}
