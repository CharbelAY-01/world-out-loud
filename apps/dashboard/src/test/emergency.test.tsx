import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp, session } from "./utils";

/** Live-events socket the test can push server events into. */
class EventsSocket {
  static last: EventsSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    EventsSocket.last = this;
  }
  send() {}
  close() {}
}

function useEventsSocket() {
  EventsSocket.last = null;
  vi.stubGlobal("WebSocket", EventsSocket);
}

async function serverSends(...events: Record<string, unknown>[]) {
  await waitFor(() => expect(EventsSocket.last?.onmessage).toBeTruthy());
  act(() => {
    const ws = EventsSocket.last!;
    ws.onopen?.();
    ws.onmessage!({ data: JSON.stringify({ type: "hello", role: "admin" }) });
    for (const e of events) ws.onmessage!({ data: JSON.stringify(e) });
  });
}

const ts = "2026-11-29T10:15:00+00:00";
const emergency = { type: "emergency", ts, session_id: "s1", audience: "admin", location: null };

describe("emergency banner (any page)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("appears on any page, names the phone, links to the live view and is dismissed", async () => {
    mockApi({
      "GET /api/v1/sessions": [session({ status: "live" })],
      "GET /api/v1/devices": [
        {
          id: "d1",
          name: "Maya's phone",
          created_at: ts,
          last_seen_at: ts,
          revoked: false,
          user_agent: null,
          live_session_id: "s1",
        },
      ],
    });
    useEventsSocket();
    renderApp("/timeline");
    expect(screen.queryByRole("alert", { name: /Emergency/ })).toBeNull();
    const title = document.title;
    await serverSends(emergency);

    const banner = await screen.findByRole("alert", { name: /Emergency from/ });
    expect(document.title).toBe("🚨 Emergency from the user"); // rings and flashes the tab like a call
    expect(banner).toHaveTextContent("Emergency: the user asked for help.");
    await waitFor(() => expect(banner).toHaveAccessibleName("Emergency from Maya's phone"));
    expect(banner).toHaveTextContent("The phone could not share a position.");
    expect(banner.querySelector("time")).toHaveAttribute("dateTime", ts);
    expect(screen.getByRole("link", { name: "Open live view" })).toHaveAttribute("href", "/live?session=s1");

    const results = await axe.run(banner, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);

    await userEvent.setup().click(screen.getByRole("button", { name: "I have seen it" }));
    await waitFor(() => expect(screen.queryByRole("alert", { name: /Emergency from/ })).toBeNull());
    expect(document.title).toBe(title);

    // a new emergency from the same session shows it again
    await serverSends({
      ...emergency,
      ts: "2026-11-29T10:20:00+00:00",
      location: { lat: 1, lon: 2, acc_m: 5, heading: null, time: ts },
    });
    expect(await screen.findByRole("alert", { name: /Emergency from/ })).toHaveTextContent(
      "Position shared in the live view.",
    );
  });

  it("is not shown without an emergency, even with other live events", async () => {
    mockApi({});
    useEventsSocket();
    renderApp("/");
    await serverSends({
      type: "obstacle_cue",
      ts,
      session_id: "s1",
      position: "ahead",
      level: 1,
      text: "Careful: a chair ahead.",
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByRole("alert", { name: /Emergency/ })).toBeNull();
  });
});

describe("live page: recent obstacle warnings", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists the last obstacle cues of the shown session only", async () => {
    mockApi({ "GET /api/v1/sessions": [session({ id: "s1" }), session({ id: "s2", label: "Other" })] });
    useEventsSocket();
    renderApp("/live?session=s1");
    expect(await screen.findByText("No obstacle warnings")).toBeInTheDocument();
    await serverSends(
      {
        type: "obstacle_cue",
        ts,
        session_id: "s1",
        position: "ahead",
        level: 1,
        text: "Careful: a chair ahead, about 1 meter away.",
      },
      {
        type: "obstacle_cue",
        ts,
        session_id: "s2",
        position: "left",
        level: 1,
        text: "Careful: a pole on your left.",
      },
      {
        type: "obstacle_cue",
        ts,
        session_id: "s1",
        position: "ahead",
        level: 2,
        text: "Stop! A chair very close ahead.",
      },
    );
    const list = await screen.findByRole("list", { name: "Recent obstacle warnings" });
    const items = list.querySelectorAll("li");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Stop! A chair very close ahead.");
    expect(items[0]).toHaveTextContent("Stop · Ahead");
    expect(items[1]).toHaveTextContent("Careful: a chair ahead, about 1 meter away.");
    expect(list).not.toHaveTextContent("pole");
  });
});
