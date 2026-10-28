/** Persisted per-device preferences (localStorage, wrapped: private mode / blocked storage must not crash). */
import type { Language } from "@wol/shared-types";
import type { ThemePref } from "@wol/ui";

export type TextScale = 100 | 115 | 130 | 150;

export interface Prefs {
  lang: Language;
  langChosen: boolean;
  theme: ThemePref;
  textScale: TextScale;
  rate: number;
  voiceURI: string | null;
  proactive: boolean; // bonus feature: OFF by default
  noticesMuted: boolean;
  autoSubmit: boolean;
  speakAnswers: boolean; // off for screen-reader users who prefer their own voice
  haptics: boolean;
  /** short app speech for status changes ("Camera connected"); screen readers get the text regardless */
  speakStatus: boolean;
  /** camera preview on the live screen (useful for a sighted helper; hidden from screen readers is not forced) */
  showPreview: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  lang: "en",
  langChosen: false,
  theme: "system",
  textScale: 100,
  rate: 1,
  voiceURI: null,
  proactive: false,
  noticesMuted: false,
  autoSubmit: true,
  speakAnswers: true,
  haptics: true,
  speakStatus: true,
  showPreview: true,
};

const K = {
  prefs: "wol.prefs.v1",
  token: "wol.deviceToken",
  deviceId: "wol.deviceId",
  consent: "wol.consentAt",
  session: "wol.sessionId",
} as const;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: keep in memory only */
  }
}

export function browserDefaultLang(): Language {
  const l = typeof navigator !== "undefined" ? (navigator.language || "en").toLowerCase() : "en";
  return l.startsWith("fr") ? "fr" : "en";
}

export function loadPrefs(): Prefs {
  const raw = read(K.prefs);
  const base = { ...DEFAULT_PREFS, lang: browserDefaultLang() };
  if (!raw) return base;
  try {
    const p = JSON.parse(raw) as Partial<Prefs>;
    const merged = { ...base, ...p };
    if (merged.lang !== "en" && merged.lang !== "fr") merged.lang = "en";
    if (![100, 115, 130, 150].includes(merged.textScale)) merged.textScale = 100;
    merged.rate = Math.min(1.6, Math.max(0.6, Number(merged.rate) || 1));
    return merged;
  } catch {
    return base;
  }
}
export const savePrefs = (p: Prefs) => write(K.prefs, JSON.stringify(p));

export const store = {
  token: () => read(K.token),
  setToken: (t: string | null) => write(K.token, t),
  deviceId: () => read(K.deviceId),
  setDeviceId: (d: string | null) => write(K.deviceId, d),
  consentAt: () => read(K.consent),
  setConsentAt: (d: string | null) => write(K.consent, d),
  sessionId: () => read(K.session),
  setSessionId: (s: string | null) => write(K.session, s),
};

/** `?pair=123456` from the dashboard QR code; kept in sessionStorage until used, then stripped from the URL. */
export function takePairCodeFromUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("pair");
    if (code && /^\d{6}$/.test(code)) {
      sessionStorage.setItem("wol.pendingPair", code);
    }
    if (code !== null) {
      url.searchParams.delete("pair");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    return sessionStorage.getItem("wol.pendingPair");
  } catch {
    return null;
  }
}
export function clearPendingPair(): void {
  try {
    sessionStorage.removeItem("wol.pendingPair");
  } catch {
    /* ignore */
  }
}
