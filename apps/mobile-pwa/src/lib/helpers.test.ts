import { describe, expect, it } from "vitest";
import { pickAudioMime, pickVideoMime, classifyMediaError, VIDEO_MIME_CANDIDATES } from "./media";
import { backoffDelay, clockOffset, OffsetEstimator, BACKOFF_CAP_MS } from "./timing";

describe("MediaRecorder MIME selection", () => {
  it("prefers WebM VP8 when supported (Chrome / Android)", () => {
    expect(pickVideoMime(() => true)).toBe("video/webm;codecs=vp8");
  });
  it("falls back in the documented order", () => {
    const only = (allowed: string[]) => (m: string) => allowed.includes(m);
    expect(pickVideoMime(only(["video/webm;codecs=vp9", "video/webm"]))).toBe("video/webm;codecs=vp9");
    expect(pickVideoMime(only(["video/webm"]))).toBe("video/webm");
    expect(pickVideoMime(only(["video/mp4;codecs=avc1", "video/mp4"]))).toBe("video/mp4;codecs=avc1");
    expect(pickVideoMime(only(["video/mp4"]))).toBe("video/mp4"); // iOS Safari
  });
  it("returns null when nothing is supported or MediaRecorder is missing", () => {
    expect(pickVideoMime(() => false)).toBeNull();
    expect(pickVideoMime(null)).toBeNull();
  });
  it("survives browsers that throw on unknown codec strings", () => {
    const thrower = (m: string) => {
      if (m.includes("codecs")) throw new Error("bad");
      return m === "video/webm";
    };
    expect(pickVideoMime(thrower)).toBe("video/webm");
  });
  it("audio: opus webm first, mp4 for Safari", () => {
    expect(pickAudioMime(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickAudioMime((m) => m === "audio/mp4")).toBe("audio/mp4");
  });
  it("candidate list matches the server protocol order", () => {
    expect(VIDEO_MIME_CANDIDATES).toEqual(["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm", "video/mp4;codecs=avc1", "video/mp4"]);
  });
  it("classifies getUserMedia errors", () => {
    expect(classifyMediaError({ name: "NotAllowedError" })).toBe("denied");
    expect(classifyMediaError({ name: "NotFoundError" })).toBe("not-found");
    expect(classifyMediaError({ name: "NotReadableError" })).toBe("in-use");
    expect(classifyMediaError(new Error("x"))).toBe("unknown");
  });
});

describe("reconnect backoff", () => {
  it("doubles from 500 ms and caps at 15 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map((a) => backoffDelay(a))).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
  it("never exceeds the cap with jitter and handles bad input", () => {
    for (let a = 0; a < 40; a++) {
      for (const r of [0, 0.5, 0.999]) {
        const d = backoffDelay(a, { jitter: 0.2, random: () => r });
        expect(d).toBeGreaterThan(0);
        expect(d).toBeLessThanOrEqual(BACKOFF_CAP_MS);
      }
    }
    expect(backoffDelay(-3)).toBe(500);
    expect(backoffDelay(1e9)).toBe(15000);
  });
  it("jitter is centred on the raw delay", () => {
    expect(backoffDelay(2, { jitter: 0.2, random: () => 0.5 })).toBe(2000);
    expect(backoffDelay(2, { jitter: 0.2, random: () => 0 })).toBe(1800);
  });
});

describe("clock offset", () => {
  it("uses the midpoint of the round trip", () => {
    // client sends at 1000, server stamps 6050, reply arrives at 1100 -> rtt 100, offset 6050 - 1050 = 5000
    expect(clockOffset(1000, 6050, 1100)).toEqual({ offsetMs: 5000, rttMs: 100 });
  });
  it("negative offset when the server clock is behind", () => {
    expect(clockOffset(10_000, 9_020, 10_040).offsetMs).toBe(-1000);
  });
  it("clamps negative RTT (clock jumps) to 0", () => {
    expect(clockOffset(1000, 1000, 900).rttMs).toBe(0);
  });
  it("estimator favours low-RTT samples", () => {
    const e = new OffsetEstimator(6);
    expect(e.offset).toBeNull();
    e.add(0, 5010, 20); // rtt 20 -> offset 5000
    e.add(100, 5500, 900); // rtt 800, distorted -> offset 5000 +... = 4900
    e.add(1000, 6005, 1010); // rtt 10 -> offset 5000
    expect(e.offset).toBe(5000);
    expect(e.rtt).toBe(10);
    e.reset();
    expect(e.offset).toBeNull();
  });
});

describe("i18n plurals", async () => {
  const { translate } = await import("../i18n/strings");
  it("English: 1 is singular, 0 and 2 plural", () => {
    expect(translate("en", "session.frames", { n: 1 })).toBe("1 frame");
    expect(translate("en", "session.frames", { n: 0 })).toBe("0 frames");
    expect(translate("en", "live.framesKept", { n: 2 })).toBe("2 frames remembered");
  });
  it("French: 0 and 1 are singular", () => {
    expect(translate("fr", "live.framesKept", { n: 0 })).toBe("0 image mémorisée");
    expect(translate("fr", "live.framesKept", { n: 1 })).toBe("1 image mémorisée");
    expect(translate("fr", "live.framesKept", { n: 5 })).toBe("5 images mémorisées");
  });
  it("erase summary pluralises each count", () => {
    expect(translate("en", "privacy.erased", { frames: 1, vectors: 2, files: 1, queries: 0 })).toBe(
      "Session erased: 1 frame, 2 search vectors, 1 file and 0 questions deleted.",
    );
  });
});
