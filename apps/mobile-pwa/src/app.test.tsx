import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockFetch, renderApp, seedStorage } from "./test-utils";
import { fakeAnswer, FakeSynth } from "./test-fixtures";

beforeEach(() => {
  mockFetch(() => undefined);
});

describe("onboarding gates", () => {
  it("first launch asks for the language, and switching to French updates text and <html lang>", async () => {
    localStorage.clear();
    const user = userEvent.setup();
    renderApp("/home");
    expect(await screen.findByRole("heading", { level: 1, name: /choose your language|choisissez votre langue/i })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Français" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Choisissez votre langue" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("fr");
    await user.click(screen.getByRole("radio", { name: "English" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Choose your language" })).toBeInTheDocument();
    expect(document.documentElement.lang).toBe("en");
  });

  it("no screen behind the consent gate is reachable before consent", async () => {
    seedStorage({ consent: false, token: "tok" });
    renderApp("/live");
    expect(await screen.findByRole("heading", { level: 1, name: "Before you start" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ask/i })).not.toBeInTheDocument();
    expect(localStorage.getItem("wol.consentAt")).toBeNull();
  });

  it("consent requires ticking the box, then continues to pairing", async () => {
    seedStorage({ consent: false });
    const user = userEvent.setup();
    renderApp("/consent");
    await screen.findByRole("heading", { level: 1, name: "Before you start" });
    expect(screen.getByText(/cannot tell you whether a path, door or crossing is safe/i)).toBeInTheDocument();
    expect(screen.getByText(/never identifies people/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please tick the box");
    expect(localStorage.getItem("wol.consentAt")).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: /i understand and agree/i }));
    await user.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Pair this phone" })).toBeInTheDocument();
    expect(localStorage.getItem("wol.consentAt")).not.toBeNull();
  });
});

describe("pairing", () => {
  it("validates the code format locally", async () => {
    seedStorage();
    const user = userEvent.setup();
    renderApp("/pair");
    await user.type(await screen.findByLabelText(/pairing code/i), "12a3");
    await user.click(screen.getByRole("button", { name: "Pair phone" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("exactly 6 digits");
  });

  it("shows invalid/expired and rate-limit errors from the server", async () => {
    seedStorage();
    let status = 400;
    mockFetch((url) => (url.endsWith("/api/v1/devices/pair") ? { status, body: { detail: "invalid or expired pairing code" } } : undefined));
    const user = userEvent.setup();
    renderApp("/pair");
    await user.type(await screen.findByLabelText(/pairing code/i), "123456");
    await user.click(screen.getByRole("button", { name: "Pair phone" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("invalid or has expired");
    status = 429;
    await user.click(screen.getByRole("button", { name: "Pair phone" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts"));
  });

  it("prefills ?pair= codes and stores the device token on success", async () => {
    seedStorage();
    const f = mockFetch((url) => (url.endsWith("/api/v1/devices/pair") ? { body: { token: "devtok", role: "device", device_id: "d1" } } : undefined));
    const user = userEvent.setup();
    renderApp("/pair", { pendingPair: "654321" });
    expect(await screen.findByLabelText(/pairing code/i)).toHaveValue("654321");
    expect(screen.getByText(/received from the QR code/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Pair phone" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Camera and microphone" })).toBeInTheDocument();
    expect(localStorage.getItem("wol.deviceToken")).toBe("devtok");
    const body = JSON.parse((f.mock.calls.find((c) => String(c[0]).endsWith("/pair"))![1] as RequestInit).body as string);
    expect(body.code).toBe("654321");
  });
});

describe("permissions", () => {
  it("never requests devices on its own and explains how to recover from a denial", async () => {
    seedStorage({ token: "tok" });
    const gum = vi.fn().mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: gum }, configurable: true });
    const user = userEvent.setup();
    renderApp("/permissions");
    await screen.findByRole("heading", { level: 1, name: "Camera and microphone" });
    expect(gum).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Allow camera" }));
    await waitFor(() => expect(screen.getAllByText("Blocked").length).toBeGreaterThan(0));
    expect(screen.getByText(/open your browser's site settings/i)).toBeInTheDocument();
    expect(gum).toHaveBeenCalledWith({ video: { facingMode: "environment" } });
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
  });
});

describe("ask and answer", () => {
  const withAnswer = (a: ReturnType<typeof fakeAnswer>) =>
    mockFetch((url, init) => {
      if (url.endsWith("/api/v1/questions") && init.method === "POST") return { body: a };
      if (url.includes("/api/v1/sessions/s1") && init.method === "PATCH") return { body: {} };
      return undefined;
    });

  it("typed question renders a grounded answer and speaks the spoken_text", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const f = withAnswer(fakeAnswer());
    const synth = new FakeSynth();
    const user = userEvent.setup();
    renderApp("/live", { synth });
    await user.type(await screen.findByLabelText("Type a question"), "What does the sign say?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("article");
    expect(within(card).getByText("The sign says: “SALLE B12”.")).toBeInTheDocument();
    expect(within(card).getByText("From what the camera saw")).toBeInTheDocument();
    expect(synth.spoken).toEqual(["The sign says SALLE B12."]);
    const call = f.mock.calls.find((c) => String(c[0]).endsWith("/api/v1/questions"))!;
    expect(JSON.parse((call[1] as RequestInit).body as string)).toMatchObject({ session_id: "s1", input_mode: "text", language: "en", text: "What does the sign say?" });
    // speaking state offers stop; finishing returns to done
    expect(screen.getByTestId("ask-phase")).toHaveAttribute("data-phase", "speaking");
    act(() => synth.end());
    await waitFor(() => expect(screen.getByTestId("ask-phase")).toHaveAttribute("data-phase", "done"));
  });

  it("abstained answers are styled as uncertain with a harmless rescan tip", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    withAnswer(fakeAnswer({ abstained: true, confidence: 0.1, reasons: ["no_ocr_text_in_window"], text: "I'm not sure. I could not read any text recently." }));
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    await user.type(await screen.findByLabelText("Type a question"), "What does the sign say?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("article");
    expect(within(card).getByText("Not sure")).toBeInTheDocument();
    expect(within(card).getByText(/move the camera closer to the text/i)).toBeInTheDocument();
    expect(within(card).queryByText("From what the camera saw")).not.toBeInTheDocument();
  });

  it("refusals (identity / safety) are labelled and get no rescan tip", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    withAnswer(fakeAnswer({ abstained: true, mode: "refusal", text: "I can't identify people." }));
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    await user.type(await screen.findByLabelText("Type a question"), "Who is that?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const card = await screen.findByRole("article");
    expect(within(card).getByText("Cannot answer this")).toBeInTheDocument();
    expect(within(card).queryByText(/tip/i)).not.toBeInTheDocument();
  });

  it("falls back to visible + announced text when speechSynthesis is missing", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    withAnswer(fakeAnswer());
    const user = userEvent.setup();
    renderApp("/live", { synth: null });
    await user.type(await screen.findByLabelText("Type a question"), "What does the sign say?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/spoken answers are not available on this device/i)).toBeInTheDocument();
    expect(screen.getByTestId("ask-phase")).toHaveAttribute("data-phase", "done");
    expect(screen.queryByRole("button", { name: "Replay" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelectorAll("[aria-live]")).toSatisfy((nodes: NodeListOf<Element>) => [...nodes].some((n) => n.textContent?.includes("SALLE B12"))),
    );
  });

  it("session ended (409) is explained", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    mockFetch((url, init) => (url.endsWith("/api/v1/questions") && init.method === "POST" ? { status: 409, body: { detail: "this session has ended" } } : undefined));
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    await user.type(await screen.findByLabelText("Type a question"), "Hello?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByTestId("ask-phase")).toHaveTextContent(/this session has ended. start a new session/i));
  });

  it("microphone denial suggests typing instead", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { name: "NotAllowedError" })) },
      configurable: true,
    });
    vi.stubGlobal("MediaRecorder", class {});
    const user = userEvent.setup();
    renderApp("/live", { synth: new FakeSynth() });
    const ask = await screen.findByRole("button", { name: "Ask AI" });
    expect(ask).toHaveAttribute("aria-pressed", "false");
    await user.click(ask);
    await waitFor(() => expect(screen.getByTestId("ask-phase")).toHaveTextContent(/microphone permission is blocked. you can type/i));
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
  });
});

describe("network state", () => {
  it("shows an offline banner and recovers when back online", async () => {
    seedStorage({ token: "tok" });
    renderApp("/home");
    await screen.findByRole("heading", { level: 1, name: "Home" });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(await screen.findByText("You are offline")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /start assistance/i })).toBeDisabled();
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(screen.queryByText("You are offline")).not.toBeInTheDocument());
  });

  it("shows server unreachable when /health fails", async () => {
    seedStorage({ token: "tok" });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderApp("/home");
    expect(await screen.findByText("Server unreachable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("privacy: erase my session", () => {
  const sess = {
    id: "s1",
    device_id: "d1",
    language: "en",
    status: "ended",
    started_at: "2026-10-27T10:00:00Z",
    ended_at: null,
    consent_at: "2026-10-27T10:00:00Z",
    proactive_enabled: false,
    stream_mime: null,
    stream_epoch: 1,
    is_demo: false,
    label: null,
    frame_count: 7,
    question_count: 2,
  };

  it("requires confirmation, can be cancelled, then shows the deletion counts", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const f = mockFetch((url, init) => {
      if (url.includes("/api/v1/sessions?")) return { body: [sess] };
      if (url.endsWith("/api/v1/settings/retention")) return { body: { retention_hours: 24 } };
      if (url.endsWith("/api/v1/sessions/s1") && init.method === "DELETE") return { body: { frames: 7, vectors: 14, files: 9, queries: 2, sessions: 1 } };
      return undefined;
    });
    const user = userEvent.setup();
    renderApp("/privacy");
    expect(await screen.findByText(/kept for 24 hours/i)).toBeInTheDocument();
    await screen.findByText("7 frames");
    await user.click(screen.getByRole("button", { name: "Erase my session" }));
    const dlg = await screen.findByRole("alertdialog", { name: "Erase this session?" });
    expect(within(dlg).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(f.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Erase my session" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Yes, erase permanently" }));
    expect(await screen.findByText("Session erased: 7 frames, 14 search vectors, 9 files and 2 questions deleted.")).toBeInTheDocument();
    expect(localStorage.getItem("wol.sessionId")).toBeNull();
  });

  it("Escape closes the dialog without deleting", async () => {
    seedStorage({ token: "tok", sessionId: "s1" });
    const f = mockFetch((url) => (url.includes("/api/v1/sessions?") ? { body: [sess] } : undefined));
    const user = userEvent.setup();
    renderApp("/privacy");
    await screen.findByText("7 frames");
    await user.click(screen.getByRole("button", { name: "Erase my session" }));
    await screen.findByRole("alertdialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(f.mock.calls.some((c) => (c[1] as RequestInit | undefined)?.method === "DELETE")).toBe(false);
  });
});

describe("settings", () => {
  it("switching language to French updates navigation labels and html lang, and persists", async () => {
    seedStorage({ token: "tok" });
    const user = userEvent.setup();
    renderApp("/settings");
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    const langGroup = screen.getAllByRole("group", { name: "Language" })[0]!;
    await user.click(within(langGroup).getByRole("radio", { name: "Français" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Réglages" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Principale" })).toHaveTextContent("Historique");
    expect(document.documentElement.lang).toBe("fr");
    expect(JSON.parse(localStorage.getItem("wol.prefs.v1")!).lang).toBe("fr");
  });

  it("theme and toggles expose their state to assistive tech", async () => {
    seedStorage({ token: "tok" });
    const user = userEvent.setup();
    renderApp("/settings");
    await user.click(await screen.findByRole("radio", { name: "High contrast" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("hc");
    const notices = screen.getByRole("button", { name: "Spoken notices" });
    expect(notices).toHaveAttribute("aria-pressed", "false"); // proactive notices are OFF by default
    await user.click(notices);
    expect(notices).toHaveAttribute("aria-pressed", "true");
  });
});
