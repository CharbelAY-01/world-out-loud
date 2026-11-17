import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ringOnce, useRinger } from "./ringer";

function Ring({ on }: { on: boolean }) {
  useRinger(on);
  return null;
}

describe("incoming-call ringer", () => {
  afterEach(() => vi.useRealTimers());

  it("flashes the tab title while ringing and restores it after", () => {
    vi.useFakeTimers();
    document.title = "World Out Loud";
    const { rerender } = render(<Ring on />);
    expect(document.title).toBe("📞 Call from the user");
    act(() => vi.advanceTimersByTime(2500));
    expect(document.title).toBe("World Out Loud");
    act(() => vi.advanceTimersByTime(2500));
    expect(document.title).toBe("📞 Call from the user");
    rerender(<Ring on={false} />);
    expect(document.title).toBe("World Out Loud");
  });

  it("never throws when the browser has no sound (the visual alert still shows)", () => {
    expect(ringOnce()).toBe(false);
  });
});
