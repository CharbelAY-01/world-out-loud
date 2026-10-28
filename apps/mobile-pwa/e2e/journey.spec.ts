import { test, expect } from "@playwright/test";
import { BACKEND, TRACK_SPY, axe, liveTracks, pairingCode, rtcStats, shot } from "./helpers";

test("consent -> pair -> stream -> ask -> stop -> erase", async ({ page, request }, info) => {
  const code = await pairingCode(request);
  await page.addInitScript(TRACK_SPY);

  // QR-code style link: the code is taken from ?pair= and the URL is cleaned
  await page.goto(`./?pair=${code}`);
  await expect(page.getByRole("heading", { level: 1, name: "Choose your language" })).toBeVisible();
  expect(page.url()).not.toContain("pair=");
  await page.getByText("English", { exact: true }).click();
  await axe(page, info, "01-language");
  await shot(page, info, "01-language");
  await page.getByRole("button", { name: "Continue" }).click();

  // consent
  await expect(page.getByRole("heading", { level: 1, name: "Before you start" })).toBeVisible();
  await axe(page, info, "02-consent");
  await shot(page, info, "02-consent");
  await page.getByRole("button", { name: "Accept and continue" }).click();
  await expect(page.getByText("Please tick the box")).toBeVisible();
  await page.getByRole("checkbox", { name: /I understand and agree/ }).check();
  await page.getByRole("button", { name: "Accept and continue" }).click();

  // pairing (prefilled from the link)
  await expect(page.getByRole("heading", { level: 1, name: "Pair this phone" })).toBeVisible();
  await expect(page.getByLabel(/Pairing code/)).toHaveValue(code);
  await axe(page, info, "03-pair");
  await shot(page, info, "03-pair");
  await page.getByRole("button", { name: "Pair phone" }).click();

  // permissions: nothing is requested until a button is pressed
  await expect(page.getByRole("heading", { level: 1, name: "Camera and microphone" })).toBeVisible();
  // the test context pre-grants permissions, so the Permissions API reports "granted" and the request
  // buttons are hidden; when a browser reports "prompt"/"unknown" the button is shown and pressed here
  for (const name of ["Allow camera", "Allow microphone"]) {
    const b = page.getByRole("button", { name });
    if (await b.isVisible().catch(() => false)) await b.click();
  }
  await expect(page.getByText("Allowed", { exact: true })).toHaveCount(2);
  expect(await liveTracks(page), "permission check must not keep devices open").toEqual([]);
  await axe(page, info, "04-permissions");
  await shot(page, info, "04-permissions");
  await page.getByRole("button", { name: "Continue to home" }).click();

  // home
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await axe(page, info, "05-home");
  await shot(page, info, "05-home");
  await page.getByRole("button", { name: "Start assistance" }).click();

  // live: a REAL RTCPeerConnection to the aiortc server reaches "connected"
  await expect(page.getByRole("heading", { level: 1, name: "Assistance" })).toBeVisible();
  await expect(page.getByTestId("stream-state")).toHaveAttribute("data-state", "live", { timeout: 30_000 });
  const token = await page.evaluate(() => localStorage.getItem("wol.deviceToken"));
  const sessionId = await page.evaluate(() => localStorage.getItem("wol.sessionId"));
  expect(token && sessionId).toBeTruthy();
  const rtc1 = await rtcStats(page);
  expect(rtc1.connectionState).toBe("connected");
  expect(rtc1.audioSenderTrack, "no microphone on the call transceiver before any call").toBeNull();
  await expect.poll(async () => (await rtcStats(page)).framesEncoded ?? 0, { timeout: 15_000 }).toBeGreaterThan((rtc1.framesEncoded ?? 0) + 10);
  await expect(page.getByTestId("status-camera")).toHaveText(/Camera: on/);
  await expect(page.getByTestId("status-mic")).toHaveText(/Microphone: off/);

  // the server really receives and samples the phone's WebRTC video (into the frame-analysis pipeline)
  let status: { transport?: string; rtc?: { frames_sampled?: number; video_frames_in?: number; startup_s?: number | null } } = {};
  await expect
    .poll(
      async () => {
        const r = await request.get(`${BACKEND}/api/v1/sessions/${sessionId}/stream`, { headers: { Authorization: `Bearer ${token}` } });
        status = await r.json();
        return status.transport === "webrtc" ? Number(status.rtc?.frames_sampled ?? 0) : 0;
      },
      { timeout: 60_000, intervals: [1000, 2000] },
    )
    .toBeGreaterThan(0);
  info.annotations.push({ type: "webrtc", description: JSON.stringify({ phone: await rtcStats(page), server: status.rtc }) });
  await page.waitForTimeout(2500); // let getStats() produce rate values for the screenshot
  await page.getByText("More options").click();
  await expect(page.getByTestId("transport")).toHaveAttribute("data-transport", "webrtc");
  await axe(page, info, "06-live");
  await shot(page, info, "06-live", false);
  await shot(page, info, "06-live");
  await page.getByText("More options").click();

  // typed question -> grounded answer or explicit uncertainty, never a crash
  await page.getByText("Type a question instead").click();
  await page.getByLabel("Type a question").fill("What does the sign say?");
  await page.getByRole("button", { name: "Send" }).click();
  const answer = page.getByRole("article");
  await expect(answer).toBeVisible({ timeout: 120_000 });
  await expect(answer.getByText(/From what the camera saw|Not sure|Cannot answer this/)).toBeVisible();
  await expect(page.getByTestId("ask-phase")).toHaveAttribute("data-phase", /speaking|done/);
  info.annotations.push({ type: "answer", description: (await answer.innerText()).replace(/\s+/g, " ").slice(0, 300) });
  await axe(page, info, "07-answer");
  await shot(page, info, "07-answer");
  expect(await liveTracks(page)).toEqual(["video"]); // only the camera is open; no ambient audio

  // voice path: Chromium's fake microphone (a beep) -> real /questions/transcribe on the backend.
  // A beep has no words, so an honest outcome is "I did not hear anything" or an ASR-unavailable message;
  // a transcript that is then answered is also accepted. What must hold: mic opened only while recording.
  if (info.project.name === "phone-390") {
    await page.getByRole("button", { name: "Ask AI" }).click();
    await expect(page.getByTestId("ask-phase")).toHaveAttribute("data-phase", "listening");
    await expect(page.getByRole("button", { name: "Stop and send" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await liveTracks(page)).sort()).toEqual(["audio", "video"]);
    await page.waitForTimeout(2500);
    await page.getByRole("button", { name: "Stop and send" }).click();
    await expect(page.getByTestId("ask-phase")).toHaveAttribute("data-phase", /error|review|done|speaking/, { timeout: 120_000 });
    expect(await liveTracks(page), "microphone released after the question").toEqual(["video"]);
    info.annotations.push({ type: "voice", description: (await page.getByTestId("ask-phase").innerText()).replace(/\s+/g, " ") });
    await shot(page, info, "07b-voice-result", false);
  }

  // history
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
  await expect(page.getByRole("article").first()).toBeVisible();
  await axe(page, info, "08-history");
  await shot(page, info, "08-history");

  // settings
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await axe(page, info, "09-settings");
  await shot(page, info, "09-settings");

  // back to live: the stream survived navigation
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Live" }).click();
  await expect(page.getByTestId("stream-state")).toHaveAttribute("data-state", "live");

  // stop the session: camera released, server marks it ended
  await page.getByRole("button", { name: "Stop assistance" }).click();
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Stop assistance" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Session ended" })).toBeVisible();
  expect(await page.evaluate(() => document.querySelectorAll("video").length)).toBe(0);
  expect(await liveTracks(page), "camera released after stop").toEqual([]);
  const ended = await request.get(`${BACKEND}/api/v1/sessions/${sessionId}`, { headers: { Authorization: `Bearer ${token}` } });
  expect((await ended.json()).status).toBe("ended");
  await expect(page.getByText(/frames? remembered and/)).toBeVisible();
  await axe(page, info, "10-ended");
  await shot(page, info, "10-ended");

  // erase: confirmation, counts, and the session is really gone server-side
  await page.getByRole("button", { name: "Erase my session" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, erase permanently" }).click();
  await expect(page.getByText(/Session erased: \d+ frames?, \d+ search vectors?/)).toBeVisible();
  await shot(page, info, "11-erased");
  const gone = await request.get(`${BACKEND}/api/v1/sessions/${sessionId}`, { headers: { Authorization: `Bearer ${token}` } });
  expect(gone.status()).toBe(404);

  // privacy screen
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
  await expect(page.getByText(/kept for \d+ hours/)).toBeVisible();
  await axe(page, info, "12-privacy");
  await shot(page, info, "12-privacy");
});

test("French UI, themes and offline banner", async ({ page, request }, info) => {
  test.skip(info.project.name !== "phone-390", "one viewport is enough for theme/language checks");
  const code = await pairingCode(request);
  await page.goto(`./?pair=${code}`);
  await page.getByText("Français", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Choisissez votre langue" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("fr");
  await page.getByRole("button", { name: "Continuer" }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Accepter et continuer" }).click();
  await page.getByRole("button", { name: "Appairer" }).click();
  await page.getByRole("button", { name: "Continuer vers l'accueil" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Accueil" })).toBeVisible();
  await axe(page, info, "fr-home");
  await shot(page, info, "fr-home");

  for (const theme of ["Sombre", "Contraste élevé"]) {
    await page.getByRole("navigation", { name: "Principale" }).getByRole("link", { name: "Réglages" }).click();
    await page.getByText(theme, { exact: true }).click();
    await page.getByRole("navigation", { name: "Principale" }).getByRole("link", { name: "Accueil" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Accueil" })).toBeVisible();
    await axe(page, info, `fr-home-${theme === "Sombre" ? "dark" : "hc"}`);
    await shot(page, info, `fr-home-${theme === "Sombre" ? "dark" : "hc"}`);
  }

  // offline banner (network emulation) and recovery
  await page.context().setOffline(true);
  await expect(page.getByText("Vous êtes hors ligne")).toBeVisible();
  await expect(page.getByRole("button", { name: /Démarrer l'assistance/ })).toBeDisabled();
  await shot(page, info, "fr-offline");
  await page.context().setOffline(false);
  await expect(page.getByText("Vous êtes hors ligne")).toBeHidden({ timeout: 20_000 });

  // unpair to leave no stale device token around
  await page.getByRole("navigation", { name: "Principale" }).getByRole("link", { name: "Confidentialité" }).click();
  await page.getByRole("button", { name: "Désappairer ce téléphone" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Désappairer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Appairer ce téléphone" })).toBeVisible();
});
