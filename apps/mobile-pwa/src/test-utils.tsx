import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { vi } from "vitest";
import { AppRoutes, Providers } from "./App";
import type { Synth } from "./lib/speech";
import type { SecureState } from "./screens/SecureContext";

type Handler = (url: string, init: RequestInit) => { status?: number; body?: unknown } | undefined;

/** Route fetch calls to small handlers; unhandled calls get 404. Returns the vi mock for assertions. */
export function mockFetch(handler: Handler) {
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/health")) return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    const r = handler(url, init) ?? { status: 404, body: { detail: "not found" } };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

export function seedStorage(opts: { lang?: "en" | "fr"; consent?: boolean; token?: string | null; sessionId?: string | null; prefs?: Record<string, unknown> } = {}) {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("wol.prefs.v1", JSON.stringify({ lang: opts.lang ?? "en", langChosen: true, ...(opts.prefs ?? {}) }));
  if (opts.consent !== false) localStorage.setItem("wol.consentAt", "2026-10-27T10:00:00Z");
  if (opts.token !== null && opts.token !== undefined) localStorage.setItem("wol.deviceToken", opts.token);
  if (opts.sessionId) localStorage.setItem("wol.sessionId", opts.sessionId);
}

export function renderApp(path: string, opts: { synth?: Synth | null; pendingPair?: string | null; secure?: SecureState } = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Providers synth={opts.synth === undefined ? null : opts.synth} healthIntervalMs={60000}>
        {/* jsdom has no navigator.mediaDevices: screens are tested as in a secure context unless a test says otherwise */}
        <AppRoutes pendingPair={opts.pendingPair ?? null} secure={opts.secure ?? "ok"} />
      </Providers>
    </MemoryRouter>,
  );
}
