import { expect, test } from "@playwright/test";
import { axe, login, loginViaUi, shot } from "./helpers";

test.describe("dashboard journey (seeded data)", () => {
  test("login -> overview -> timeline -> frame -> search -> Q&A -> devices -> settings", async ({ page }, info) => {
    // Login page
    await page.goto("login");
    await axe(page, "login");
    await shot(page, info, "01-login");
    // Wrong password is rejected with a visible message
    await page.getByLabel("Administrator password").fill("not-the-password");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Incorrect password" })).toBeVisible();

    await loginViaUi(page);
    await expect(page.getByText("Frames stored")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Latest remembered frames" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "overview");
    await shot(page, info, "02-overview");

    // Timeline filtered by OCR text "exit"
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Timeline" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Timeline" })).toBeVisible();
    await page.getByLabel("Text read (OCR)").fill("exit");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/text=exit/);
    await expect(page.getByText(/frames? match/)).toBeVisible();
    const cards = page.getByRole("button", { name: /^Frame at .*Open details$/ });
    await expect(cards.first()).toBeVisible();
    const n = await cards.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) await expect(cards.nth(i)).toHaveAccessibleName(/exit/i);
    await page.waitForLoadState("networkidle");
    await axe(page, "timeline");
    await shot(page, info, "03-timeline-filtered");

    // Label filter "door"
    await page.getByLabel("Text read (OCR)").fill("");
    await page.getByLabel("Object label").fill("door");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/label=door/);
    await expect(cards.first()).toBeVisible();

    // Open a frame, toggle overlays
    await cards.first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: /Objects detected/ })).toBeVisible();
    const overlay = dialog.getByTestId("bbox-overlay").first();
    await expect(overlay).toBeAttached();
    const before = await overlay.locator("g[data-kind]").count();
    expect(before).toBeGreaterThan(0);
    await dialog.getByLabel(/Object boxes/).uncheck();
    await dialog.getByLabel(/OCR boxes/).uncheck();
    await expect(overlay.locator("g[data-kind]")).toHaveCount(0);
    await dialog.getByLabel(/Object boxes/).check();
    await expect(overlay.locator('g[data-kind="detection"]').first()).toBeAttached();
    await dialog.getByLabel(/OCR boxes/).check();
    await page.waitForTimeout(300);
    await axe(page, "frame drawer");
    await shot(page, info, "04-frame-drawer", false);
    // Delete asks for confirmation; cancel keeps the frame
    await dialog.getByRole("button", { name: "Delete frame" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete this frame?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();

    // Search
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Search" }).click();
    await page.getByLabel("What are you looking for?").fill("exit sign");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("list", { name: "Score breakdown by signal" }).first()).toBeVisible();
    await expect(page.getByText(/\d+ results?/)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "search");
    await shot(page, info, "05-search");

    // Q&A
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Q&A" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Questions & answers" })).toBeVisible();
    await expect(page.getByText("Policy refusal").first()).toBeVisible();
    await expect(page.getByText(/Abstained/).first()).toBeVisible();
    await page.getByLabel("Question", { exact: true }).fill("What does the sign say?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /Answer/ }).first()).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    await axe(page, "qa");
    await shot(page, info, "06-qa");

    // Devices: create a pairing code
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Devices & Sessions" }).click();
    await page.getByRole("button", { name: "Create pairing code" }).click();
    await expect(page.getByLabel(/^Pairing code \d( \d){5}$/)).toBeVisible();
    await expect(page.getByRole("img", { name: /QR code that opens .*\/m\/\?pair=\d{6}/ })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "devices");
    await shot(page, info, "07-devices");
    // Erase requires typed confirmation (cancel without erasing)
    await page.getByRole("button", { name: "Erase" }).first().click();
    const erase = page.getByRole("dialog", { name: /^Erase/ });
    await expect(erase.getByRole("button", { name: "Erase everything" })).toBeDisabled();
    await erase.getByLabel(/Type erase to confirm/).fill("eras");
    await expect(erase.getByRole("button", { name: "Erase everything" })).toBeDisabled();
    await erase.getByRole("button", { name: "Cancel" }).click();

    // Analytics
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Analytics" }).click();
    await expect(page.getByText("Frame analysis p50")).toBeVisible();
    await expect(page.getByRole("img", { name: /Frame analysis time: \d+ measurements/ })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "analytics");
    await shot(page, info, "08-analytics");

    // Settings
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings & Privacy" }).click();
    await expect(page.getByLabel("Retention (hours)")).toHaveValue(/\d/);
    await page.getByLabel("Retention (hours)").fill("0");
    await page.getByRole("button", { name: "Save retention" }).click();
    await expect(page.getByText("Retention must be greater than 0 hours.")).toBeVisible();
    await expect(page.getByText(/No face recognition/)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "settings");
    await shot(page, info, "09-settings");
    await page.getByRole("radio", { name: /Dark/ }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await axe(page, "settings (dark)");
    await shot(page, info, "09b-settings-dark");
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Overview" }).click();
    await page.waitForLoadState("networkidle");
    await shot(page, info, "02b-overview-dark");
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings & Privacy" }).click();
    await page.getByRole("radio", { name: /High contrast/ }).check();
    await axe(page, "settings (high contrast)");
    await page.getByRole("radio", { name: /System/ }).check();

    // Diagnostics
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Diagnostics" }).click();
    await expect(page.getByRole("heading", { name: "Vector index consistency" })).toBeVisible();
    await expect(page.getByText("Consistent").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await axe(page, "diagnostics");
    await shot(page, info, "10-diagnostics");
  });

  test("keyboard: skip link and dialog focus", async ({ page }) => {
    await login(page);
    await page.reload(); // fresh document: the first Tab must reach the skip link
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await page.goto("timeline");
    const card = page.getByRole("button", { name: /^Frame at .*Open details$/ }).first();
    await card.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // focus is inside the dialog
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    for (let i = 0; i < 25; i++) await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(card).toBeFocused();
  });

  test("degrades gracefully at phone width (390px)", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-1440", "one run is enough");
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);
    const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.waitForLoadState("networkidle");
    await shot(page, info, "12-phone-overview");
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const nav = page.getByRole("dialog").getByRole("navigation", { name: "Main" });
    await expect(nav).toBeVisible();
    await shot(page, info, "13-phone-menu", false);
    await nav.getByRole("link", { name: "Timeline" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Timeline" })).toBeVisible();
    await expect(page.getByRole("dialog")).toBeHidden();
    expect(await overflow()).toBeLessThanOrEqual(0);
    await axe(page, "timeline (390px)");
    await shot(page, info, "14-phone-timeline");
  });
});
