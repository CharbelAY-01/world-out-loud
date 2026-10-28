/** Screen Wake Lock while assisting (where supported). Browsers release it when the page is hidden. */
type WakeLockSentinelLike = { release: () => Promise<void>; released?: boolean };
type WakeLockApi = { request: (t: "screen") => Promise<WakeLockSentinelLike> };

export class ScreenWakeLock {
  private sentinel: WakeLockSentinelLike | null = null;
  constructor(private readonly onChange: (held: boolean) => void) {}

  static supported(): boolean {
    return typeof navigator !== "undefined" && "wakeLock" in navigator;
  }

  async acquire(): Promise<void> {
    const wl = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!wl || (this.sentinel && !this.sentinel.released)) return;
    try {
      this.sentinel = await wl.request("screen");
      this.onChange(true);
    } catch {
      this.onChange(false); // battery saver, page hidden, or not allowed
    }
  }

  async release(): Promise<void> {
    const s = this.sentinel;
    this.sentinel = null;
    if (s) {
      try {
        await s.release();
      } catch {
        /* ignore */
      }
      this.onChange(false);
    }
  }

  get held(): boolean {
    return this.sentinel !== null && !this.sentinel.released;
  }
}
