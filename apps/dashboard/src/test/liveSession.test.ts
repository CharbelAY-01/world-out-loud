import type { SessionOut } from "@wol/shared-types";
import { describe, expect, it } from "vitest";
import { resolveLiveSession } from "../pages/Live";

const s = (id: string, device: string | null, status: SessionOut["status"], started: string): SessionOut =>
  ({ id, device_id: device, status, started_at: started, language: "en", is_demo: false, label: null }) as unknown as SessionOut;

describe("Live page follows the phone (real-phone finding: the page stayed on an ended session)", () => {
  const old = s("old", "phone1", "ended", "2026-11-29T00:19:50Z");
  const next = s("next", "phone1", "live", "2026-11-29T00:34:26Z");
  const other = s("other", "phone2", "live", "2026-11-29T00:40:00Z");

  it("replaces an ended session with the same phone's newer live session", () => {
    expect(resolveLiveSession([other, next, old], "old")).toBe("next");
  });

  it("also follows an interrupted session that was replaced by a new one", () => {
    const interrupted = s("int", "phone1", "interrupted", "2026-11-29T00:24:09Z");
    expect(resolveLiveSession([next, interrupted], "int")).toBe("next");
  });

  it("never jumps to another phone, and keeps a session that is still live", () => {
    expect(resolveLiveSession([other, old], "old")).toBe("old");
    expect(resolveLiveSession([other, next], "next")).toBe("next");
  });

  it("without a choice, picks the live session; while loading keeps the request", () => {
    expect(resolveLiveSession([old, next], null)).toBe("next");
    expect(resolveLiveSession(undefined, "old")).toBe("old");
  });
});
