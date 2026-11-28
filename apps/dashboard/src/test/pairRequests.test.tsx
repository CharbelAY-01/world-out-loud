import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderApp, status } from "./utils";

const now = new Date().toISOString();
const req = { id: "r1", name: "My phone", created_at: now, expires_at: now, number: "427", status: "pending" };

describe("phone approval banner (pairing without typing)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the spoken number on every page and approves the phone", async () => {
    let pending = [req];
    const calls = mockApi({
      "GET /api/v1/devices/pair-requests": () => pending,
      "POST /api/v1/devices/pair-requests/r1/approve": () => {
        pending = [];
        return status(204);
      },
    });
    renderApp("/timeline");
    const banner = await screen.findByRole("alert", { name: "New phone wants to connect, number 4 2 7" });
    expect(banner).toHaveTextContent("New phone wants to connect");
    expect(banner).toHaveTextContent("427");
    expect(banner).toHaveTextContent("Approve only if the phone says the same number.");

    const results = await axe.run(banner, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);

    await userEvent.setup().click(screen.getByRole("button", { name: "Approve phone 4 2 7" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.pathname === "/api/v1/devices/pair-requests/r1/approve")).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("alert", { name: /New phone wants to connect/ })).toBeNull());
    expect(await screen.findByText(/Phone 427 approved\. It is connecting now\./)).toBeInTheDocument();
  });

  it("denies a phone the helper does not recognise", async () => {
    let pending = [req];
    const calls = mockApi({
      "GET /api/v1/devices/pair-requests": () => pending,
      "POST /api/v1/devices/pair-requests/r1/deny": () => {
        pending = [];
        return status(204);
      },
    });
    renderApp("/");
    await userEvent.setup().click(await screen.findByRole("button", { name: "Deny phone 4 2 7" }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname === "/api/v1/devices/pair-requests/r1/deny")).toBe(true));
    expect(calls.some((c) => c.url.pathname.endsWith("/approve"))).toBe(false);
    expect(await screen.findByText(/Phone 427 was not approved\./)).toBeInTheDocument();
  });

  it("shows nothing when no phone is waiting", async () => {
    mockApi({});
    renderApp("/");
    expect(await screen.findByRole("heading", { level: 1, name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByRole("alert", { name: /New phone wants to connect/ })).toBeNull();
  });
});
