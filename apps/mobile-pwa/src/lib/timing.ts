/** Reconnect backoff and clock-offset estimation (pure, unit-tested). */

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 15000;

/**
 * Exponential backoff: 500 ms, 1 s, 2 s, 4 s, 8 s, 15 s (capped). Optional jitter (0..1) spreads
 * reconnects of several devices; `random` is injectable for deterministic tests.
 */
export function backoffDelay(attempt: number, opts: { base?: number; cap?: number; jitter?: number; random?: () => number } = {}): number {
  const base = opts.base ?? BACKOFF_BASE_MS;
  const cap = opts.cap ?? BACKOFF_CAP_MS;
  const n = Math.max(0, Math.floor(attempt));
  const raw = Math.min(cap, base * 2 ** Math.min(n, 30));
  const jitter = opts.jitter ?? 0;
  if (jitter <= 0) return raw;
  const r = (opts.random ?? Math.random)();
  return Math.round(Math.min(cap, raw * (1 - jitter / 2 + r * jitter)));
}

/**
 * NTP-style single-sample offset: the server stamped `serverMs` roughly half-way through the round trip.
 * offset = server_ms - (t_sent + rtt/2). Positive means the server clock is ahead.
 */
export function clockOffset(sentMs: number, serverMs: number, receivedMs: number): { offsetMs: number; rttMs: number } {
  const rtt = Math.max(0, receivedMs - sentMs);
  return { offsetMs: serverMs - (sentMs + rtt / 2), rttMs: rtt };
}

/**
 * Keeps the offset from the lowest-RTT samples (those are the least distorted by queuing).
 */
export class OffsetEstimator {
  private samples: { offsetMs: number; rttMs: number }[] = [];
  constructor(private readonly size = 8) {}
  add(sentMs: number, serverMs: number, receivedMs: number): number {
    this.samples.push(clockOffset(sentMs, serverMs, receivedMs));
    if (this.samples.length > this.size) this.samples.shift();
    return this.offset as number;
  }
  get offset(): number | null {
    if (!this.samples.length) return null;
    const best = [...this.samples].sort((a, b) => a.rttMs - b.rttMs).slice(0, Math.max(1, Math.ceil(this.samples.length / 3)));
    return Math.round(best.reduce((s, x) => s + x.offsetMs, 0) / best.length);
  }
  get rtt(): number | null {
    const last = this.samples[this.samples.length - 1];
    return last ? Math.round(last.rttMs) : null;
  }
  reset(): void {
    this.samples = [];
  }
}
