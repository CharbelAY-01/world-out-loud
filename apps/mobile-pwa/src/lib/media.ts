/** Feature detection and MediaRecorder format negotiation. Pure helpers are injectable for unit tests. */

/** Video container/codec preference: WebM (Chrome/Android/Firefox) first, MP4 last (iOS Safari). */
export const VIDEO_MIME_CANDIDATES = [
  "video/webm;codecs=vp8",
  "video/webm;codecs=vp9",
  "video/webm",
  "video/mp4;codecs=avc1",
  "video/mp4",
] as const;

export const AUDIO_MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"] as const;

type IsSupported = (mime: string) => boolean;

function defaultIsSupported(): IsSupported | null {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return null;
  return (m) => MediaRecorder.isTypeSupported(m);
}

/** First supported MIME type, or null when MediaRecorder is missing / nothing is supported. */
export function pickMime(candidates: readonly string[], isSupported: IsSupported | null = defaultIsSupported()): string | null {
  if (!isSupported) return null;
  for (const m of candidates) {
    try {
      if (isSupported(m)) return m;
    } catch {
      /* some browsers throw on unknown codecs strings */
    }
  }
  return null;
}

export const pickVideoMime = (isSupported?: IsSupported | null) =>
  pickMime(VIDEO_MIME_CANDIDATES, isSupported === undefined ? defaultIsSupported() : isSupported);
export const pickAudioMime = (isSupported?: IsSupported | null) =>
  pickMime(AUDIO_MIME_CANDIDATES, isSupported === undefined ? defaultIsSupported() : isSupported);

export interface Features {
  secureContext: boolean;
  getUserMedia: boolean;
  mediaRecorder: boolean;
  videoMime: string | null;
  audioMime: string | null;
  speechSynthesis: boolean;
  wakeLock: boolean;
  vibrate: boolean;
  permissionsApi: boolean;
}

export function detectFeatures(): Features {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    secureContext: typeof window !== "undefined" ? window.isSecureContext !== false : false,
    getUserMedia: !!nav?.mediaDevices && typeof nav.mediaDevices.getUserMedia === "function",
    mediaRecorder: typeof MediaRecorder !== "undefined",
    videoMime: pickVideoMime(),
    audioMime: pickAudioMime(),
    speechSynthesis: typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined",
    wakeLock: !!nav && "wakeLock" in nav,
    vibrate: !!nav && typeof nav.vibrate === "function",
    permissionsApi: !!nav?.permissions && typeof nav.permissions.query === "function",
  };
}

/** Classify a getUserMedia failure into a user-facing category. */
export type MediaErrorKind = "denied" | "not-found" | "in-use" | "insecure" | "unsupported" | "unknown";
export function classifyMediaError(e: unknown): MediaErrorKind {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return "not-found";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "in-use";
  if (name === "InsecureContext") return "insecure";
  if (name === "Unsupported") return "unsupported";
  return "unknown";
}

/** Short haptic tick: an optional extra, never the only feedback. */
export function haptic(pattern: number | number[], enabled: boolean): void {
  if (!enabled) return;
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
  } catch {
    /* unsupported */
  }
}
