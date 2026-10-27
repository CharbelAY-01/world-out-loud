import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { HitCard, signalLabel } from "../pages/Search";
import { filtersFromParams } from "../pages/Timeline";
import { validateRetention } from "../pages/Settings";
import { localInputToIso } from "../lib/format";
import { answer, frame, frameDetail, mockApi, renderApp, session, status, type Call } from "./utils";

describe("login and auth", () => {
  it("signs in, stores the token in sessionStorage and shows the overview", async () => {
    const calls = mockApi({ "POST /api/v1/auth/login": { token: "tok-1", role: "admin" } });
    renderApp("/login", { loggedIn: false });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Administrator password"), "secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(sessionStorage.getItem("wol.dashboard.token")).toBe("tok-1");
    expect(calls.find((c) => c.url.pathname === "/api/v1/auth/login")?.body).toEqual({ password: "secret" });
    const authed = calls.find((c) => c.url.pathname === "/api/v1/sessions");
    expect(authed).toBeTruthy();
  });

  it("shows an error for a wrong password and stays on the login page", async () => {
    mockApi({ "POST /api/v1/auth/login": status(401, { detail: "invalid credentials" }) });
    renderApp("/login", { loggedIn: false });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Administrator password"), "nope");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Incorrect password.")).toBeInTheDocument();
    expect(sessionStorage.getItem("wol.dashboard.token")).toBeNull();
  });

  it("validates an empty password without calling the API", async () => {
    const calls = mockApi({});
    renderApp("/login", { loggedIn: false });
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Enter the administrator password.")).toBeInTheDocument();
    expect(calls.some((c) => c.url.pathname === "/api/v1/auth/login")).toBe(false);
  });

  it("returns to login with an explanation when the API answers 401", async () => {
    mockApi({ "GET /api/v1/sessions": status(401, { detail: "expired" }) });
    renderApp("/");
    expect(await screen.findByText("Your session ended")).toBeInTheDocument();
    expect(screen.getByLabelText("Administrator password")).toBeInTheDocument();
    expect(sessionStorage.getItem("wol.dashboard.token")).toBeNull();
  });

  it("redirects to login when there is no token", async () => {
    mockApi({});
    renderApp("/timeline", { loggedIn: false });
    expect(await screen.findByLabelText("Administrator password")).toBeInTheDocument();
  });
});

describe("timeline", () => {
  it("maps URL params to API filters and rejects invalid sharpness", () => {
    const f = filtersFromParams(new URLSearchParams("session_id=s1&text=exit&label=door&min_sharpness=60&start=2026-01-01T10:00:00.000Z"));
    expect(f).toEqual({ session_id: "s1", text: "exit", label: "door", min_sharpness: 60, start: "2026-01-01T10:00:00.000Z" });
    expect(filtersFromParams(new URLSearchParams("min_sharpness=abc"))).toEqual({});
    expect(localInputToIso("2026-03-01T12:30")).toMatch(/Z$/);
    expect(localInputToIso("")).toBeUndefined();
  });

  it("sends filters as query params (time range as ISO with timezone)", async () => {
    const calls = mockApi({});
    renderApp("/timeline");
    const user = userEvent.setup();
    await screen.findByRole("heading", { level: 1, name: "Timeline" });
    await user.type(screen.getByLabelText("Text read (OCR)"), "exit");
    await user.type(screen.getByLabelText("Object label"), "door");
    await user.type(screen.getByLabelText("Min. sharpness"), "60");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-27T09:00" } });
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => {
      const c = calls.filter((x) => x.url.pathname === "/api/v1/frames").at(-1)!;
      expect(c.url.searchParams.get("text")).toBe("exit");
      expect(c.url.searchParams.get("label")).toBe("door");
      expect(c.url.searchParams.get("min_sharpness")).toBe("60");
      expect(c.url.searchParams.get("start")).toBe(new Date("2026-10-27T09:00").toISOString());
    });
  });

  it("rejects a start time after the end time", async () => {
    mockApi({});
    renderApp("/timeline");
    await screen.findByRole("heading", { level: 1, name: "Timeline" });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-27T10:00" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-27T09:00" } });
    await userEvent.setup().click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByText("The start time must be before the end time.")).toBeInTheDocument();
  });

  it("loads older pages with the cursor", async () => {
    const calls = mockApi({
      "GET /api/v1/frames": (c: Call) =>
        c.url.searchParams.get("cursor")
          ? { items: [frame({ id: "f2", text_content: "older" })], next_cursor: null, total: 2 }
          : { items: [frame({ id: "f1" })], next_cursor: "2026-10-27T09:00:00+00:00", total: 2 },
    });
    renderApp("/timeline");
    const more = await screen.findByRole("button", { name: "Load older frames" });
    await userEvent.setup().click(more);
    expect(await screen.findByRole("button", { name: /text “older”/ })).toBeInTheDocument();
    expect(calls.some((c) => c.url.searchParams.get("cursor") === "2026-10-27T09:00:00+00:00")).toBe(true);
    expect(screen.getByText(/End of timeline · 2 shown/)).toBeInTheDocument();
  });

  it("shows an empty state with a clear-filters action when nothing matches", async () => {
    mockApi({ "GET /api/v1/frames": { items: [], next_cursor: null, total: 0 } });
    renderApp("/timeline?text=zzz");
    expect(await screen.findByText("No frames match these filters")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Clear/ }).length).toBeGreaterThan(0);
  });

  it("shows an error state with retry", async () => {
    let n = 0;
    mockApi({ "GET /api/v1/frames": () => (n++ === 0 ? status(500, { detail: "boom" }) : { items: [], next_cursor: null, total: 0 }) });
    renderApp("/timeline");
    expect(await screen.findByText(/boom \(HTTP 500\)/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("The timeline is empty")).toBeInTheDocument();
  });
});

describe("frame detail drawer", () => {
  it("renders overlays, toggles them, switches original/enhanced, traps focus and confirms delete", async () => {
    const calls = mockApi({
      "GET /api/v1/frames/f1": frameDetail(),
      "DELETE /api/v1/frames/f1": { frames: 1, vectors: 2, files: 2, queries: 0, sessions: 0 },
    });
    renderApp("/timeline?frame=f1");
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Objects detected");
    const overlay = within(dialog).getByTestId("bbox-overlay");
    expect(overlay.querySelectorAll('g[data-kind="ocr"]').length).toBe(1);
    expect(overlay.querySelectorAll('g[data-kind="detection"]').length).toBe(2);
    expect(within(dialog).getByText("97.0%")).toBeInTheDocument();
    expect(within(dialog).getByText(/No face recognition/)).toBeInTheDocument();

    await user.click(within(dialog).getByLabelText(/OCR boxes/));
    expect(overlay.querySelectorAll('g[data-kind="ocr"]').length).toBe(0);
    await user.click(within(dialog).getByLabelText(/Object boxes/));
    expect(overlay.querySelectorAll("g[data-kind]").length).toBe(0);

    const img = () => within(dialog).getAllByRole("img").filter((i) => i.tagName === "IMG");
    expect(img()[0]).toHaveAttribute("src", expect.stringContaining("variant=original"));
    await user.click(within(dialog).getByLabelText("Enhanced"));
    expect(img()[0]).toHaveAttribute("src", expect.stringContaining("variant=enhanced"));
    await user.click(within(dialog).getByLabelText("Side by side"));
    expect(img()).toHaveLength(2);

    expect(dialog.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 15; i++) await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Delete frame" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete this frame?" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(within(confirm).getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText("Frame deleted")).toBeInTheDocument();
    expect(screen.getByText(/2 vector index entries/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "DELETE" && c.url.pathname === "/api/v1/frames/f1")).toHaveLength(1);
  });

  it("disables the enhanced view when no enhanced copy exists", async () => {
    mockApi({ "GET /api/v1/frames/f1": frameDetail({ enhanced_url: null, enhancement_ops: [] }) });
    renderApp("/timeline?frame=f1");
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No enhancement was needed for this frame.")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Enhanced")).toBeDisabled();
  });
});

describe("search", () => {
  it("renders the per-signal score breakdown with numbers", () => {
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ol>
            <HitCard rank={1} hit={{ frame: frame(), score: 0.72, age_s: 61, breakdown: { lexical: 1, sem_text: 0.79, recency: 0.01, novel_signal: 0.3 } }} />
          </ol>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const list = screen.getByRole("list", { name: "Score breakdown by signal" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["Keyword (OCR)1.00", "Meaning (text)0.79", "Novel signal0.30", "Recency0.01"]);
    expect(screen.getByText("0.720")).toBeInTheDocument();
    expect(signalLabel("sem_image")).toBe("Meaning (image)");
  });

  it("posts the query with language and shows parsed intent", async () => {
    const calls = mockApi({
      "POST /api/v1/search": { intent: "read_text", temporal: "recent", objects: ["sign"], keywords: ["sortie"], hits: [], timings: { total_ms: 12 } },
    });
    renderApp("/search");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("What are you looking for?"), "panneau sortie");
    await user.selectOptions(screen.getByLabelText("Query language"), "fr");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("No matching frames")).toBeInTheDocument();
    expect(screen.getByText("keyword: sortie")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ query: "panneau sortie", language: "fr" });
  });
});

describe("Q&A", () => {
  it("renders evidence answers, abstentions and policy refusals with reasons", async () => {
    mockApi({
      "GET /api/v1/questions": [
        answer(),
        answer({ id: "a2", question: "Is it safe to cross?", mode: "refusal", model: "policy", abstained: true, reasons: ["safety_judgement"], evidence: [], text: "I can't make that judgement." }),
        answer({ id: "a3", question: "What colour is the car?", abstained: true, reasons: ["no_evidence"], evidence: [], text: "I'm not sure." }),
      ],
    });
    renderApp("/qa");
    expect(await screen.findByText("“Is it safe to cross?”")).toBeInTheDocument();
    expect(screen.getByText("Policy refusal")).toBeInTheDocument();
    expect(screen.getAllByText(/Abstained · “not sure”/)).toHaveLength(2);
    expect(screen.getByText("Asked for a safety judgement (never given)")).toBeInTheDocument();
    expect(screen.getByText("No stored frame supported an answer")).toBeInTheDocument();
    expect(screen.getByText("Answered by policy; no frame used.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Evidence 1: frame from .*Open frame/ })).toBeInTheDocument();
    expect(screen.getByText("3 answers · 2 abstained or refused")).toBeInTheDocument();
  });

  it("sends feedback and marks the button pressed", async () => {
    const calls = mockApi({ "GET /api/v1/questions": [answer()], "POST /api/v1/answers/a1/feedback": status(201, { ok: true }) });
    renderApp("/qa");
    const up = await screen.findByRole("button", { name: "Mark answer as correct" });
    await userEvent.setup().click(up);
    await waitFor(() => expect(up).toHaveAttribute("aria-pressed", "true"));
    expect(calls.find((c) => c.url.pathname.endsWith("/feedback"))?.body).toMatchObject({ rating: 1 });
  });

  it("asks a typed test question for the selected session", async () => {
    const calls = mockApi({ "POST /api/v1/questions": answer({ text: "The sign says EXIT." }) });
    renderApp("/qa");
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Question"), "What did the sign say?");
    await user.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText("The sign says EXIT.")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST" && c.url.pathname === "/api/v1/questions")?.body).toEqual({
      session_id: "s1",
      text: "What did the sign say?",
      language: "en",
      input_mode: "text",
    });
  });
});

describe("analytics", () => {
  it("shows an empty state, never placeholder numbers, when there is no data", async () => {
    mockApi({});
    renderApp("/analytics");
    expect(await screen.findByText("No measurements yet")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /measurements/ })).not.toBeInTheDocument();
  });

  it("renders real metrics with percentiles, charts and a data table", async () => {
    mockApi({
      "GET /api/v1/metrics": {
        frame_analysis_ms: [
          { t: "2026-10-27T10:00:00Z", ms: 1200, reason: "novel_scene" },
          { t: "2026-10-27T10:01:00Z", ms: 3400, reason: "new_text" },
        ],
        answer_latency_ms: [{ t: "2026-10-27T10:02:00Z", ms: 40, mode: "evidence", abstained: true }],
        summary: { frame_analysis_p50: 1200, frame_analysis_p95: 3400, frames_n: 2, answer_p50: 40, answer_p95: 40, answers_n: 1, abstention_rate: 1 },
        feedback: { "1": 3, "-1": 1 },
      },
    });
    renderApp("/analytics");
    expect(await screen.findByRole("img", { name: "Frame analysis time: 2 measurements. A data table follows." })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Answer latency: 1 measurements/ })).toBeInTheDocument();
    expect(screen.getAllByText("3.40 s").length).toBeGreaterThan(0);
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("3 up · 1 down")).toBeInTheDocument();
    expect(screen.getByText("Abstained or refused")).toBeInTheDocument();
    expect(screen.getAllByRole("table").length).toBe(2);
  });
});

describe("devices & sessions", () => {
  it("requires typing 'erase' before erasing and shows the deletion report", async () => {
    const calls = mockApi({ "DELETE /api/v1/sessions/s1": { frames: 4, vectors: 8, files: 5, queries: 2, sessions: 1 } });
    renderApp("/devices");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Erase" }));
    const dialog = await screen.findByRole("dialog", { name: /Erase “Corridor walk”/ });
    const go = within(dialog).getByRole("button", { name: "Erase everything" });
    expect(go).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Type erase to confirm/), "Erase");
    expect(go).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/Type erase to confirm/));
    await user.type(within(dialog).getByLabelText(/Type erase to confirm/), "erase");
    expect(go).toBeEnabled();
    await user.click(go);
    expect(await screen.findByText("“Corridor walk” erased")).toBeInTheDocument();
    expect(screen.getByText(/Deleted 4 frame\(s\), 5 media file\(s\), 8 vector entries, 2 question\(s\)/)).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("creates a pairing code and shows it with expiry and the mobile link", async () => {
    mockApi({ "POST /api/v1/devices/pairing-codes": { code: "123456", expires_at: new Date(Date.now() + 300_000).toISOString() } });
    localStorage.setItem("wol.dashboard.mobileOrigin", "https://192.168.1.20:5173");
    renderApp("/devices");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Create pairing code" }));
    expect(await screen.findByLabelText("Pairing code 1 2 3 4 5 6")).toBeInTheDocument();
    expect(screen.getByText("https://192.168.1.20:5173/m/?pair=123456")).toBeInTheDocument();
    expect(screen.getByText(/Expires in [45]:\d\d/)).toBeInTheDocument();
  });

  it("toggles proactive notices through PATCH", async () => {
    const calls = mockApi({ "GET /api/v1/sessions": [session({ status: "live" })], "PATCH /api/v1/sessions/s1": session({ status: "live", proactive_enabled: true }) });
    renderApp("/devices");
    await userEvent.setup().click(await screen.findByRole("checkbox", { name: /proactive notices for Corridor walk/ }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ proactive_enabled: true }));
  });
});

describe("settings", () => {
  it("validates retention hours like the backend (0 < h <= 720)", () => {
    expect(validateRetention("")).toMatch(/Enter/);
    expect(validateRetention("0")).toMatch(/greater than 0/);
    expect(validateRetention("-3")).toMatch(/greater than 0/);
    expect(validateRetention("721")).toMatch(/at most 720/);
    expect(validateRetention("abc")).toMatch(/Enter/);
    expect(validateRetention("0.5")).toBeNull();
    expect(validateRetention("720")).toBeNull();
  });

  it("blocks invalid retention and saves a valid one", async () => {
    const calls = mockApi({
      "PUT /api/v1/settings/retention": (c: Call) => ({
        retention_hours: (c.body as { retention_hours: number }).retention_hours,
        sweep_interval_s: 300,
        blur_faces_in_stored_frames: true,
        keep_original_frames: true,
        oldest_frame_at: null,
        next_purge_estimate: null,
      }),
    });
    renderApp("/settings");
    const user = userEvent.setup();
    const input = await screen.findByLabelText("Retention (hours)");
    await waitFor(() => expect(input).toHaveValue(24));
    await user.clear(input);
    await user.type(input, "1000");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(screen.getByText(/at most 720 hours/)).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await user.clear(input);
    await user.type(input, "6");
    await user.click(screen.getByRole("button", { name: "Save retention" }));
    expect(await screen.findByText(/Saved. New retention: 6 hours/)).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ retention_hours: 6 });
  });

  it("switches theme on the root element and persists it", async () => {
    mockApi({});
    renderApp("/settings");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: /High contrast/ }));
    expect(document.documentElement).toHaveAttribute("data-theme", "hc");
    expect(localStorage.getItem("wol.dashboard.theme")).toBe("hc");
    await user.click(screen.getByRole("radio", { name: /System/ }));
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("validates the mobile origin used for QR codes", async () => {
    mockApi({});
    renderApp("/settings");
    const user = userEvent.setup();
    const input = await screen.findByLabelText("Mobile app origin");
    await user.clear(input);
    await user.type(input, "https://10.0.0.5:5173/m/");
    await user.click(screen.getAllByRole("button", { name: "Save" })[0]!);
    expect(screen.getByText(/without a path/)).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "https://10.0.0.5:5173");
    await user.click(screen.getAllByRole("button", { name: "Save" })[0]!);
    expect(localStorage.getItem("wol.dashboard.mobileOrigin")).toBe("https://10.0.0.5:5173");
  });
});

describe("connectivity", () => {
  it("shows an offline banner when the browser goes offline", async () => {
    mockApi({});
    renderApp("/");
    await screen.findByRole("heading", { level: 1, name: "Overview" });
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(await screen.findByText("You are offline.")).toBeInTheDocument();
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(screen.queryByText("You are offline.")).not.toBeInTheDocument());
  });

  it("shows a backend-unreachable banner when /health fails", async () => {
    mockApi({ "GET /health": () => Promise.reject(new TypeError("Failed to fetch")) });
    renderApp("/");
    expect(await screen.findByText("Backend unreachable.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry now" })).toBeInTheDocument();
  });

  it("indicates CPU + evidence-only runtime in the top bar", async () => {
    mockApi({});
    renderApp("/");
    expect(await screen.findByText("Evidence-only answers")).toBeInTheDocument();
    expect(screen.getByText("CPU")).toBeInTheDocument();
  });
});
