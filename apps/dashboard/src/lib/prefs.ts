import { applyTheme, type ThemePref } from "@wol/ui";
import { useCallback, useSyncExternalStore } from "react";

/** Per-browser dashboard preferences (theme, mobile origin). Never security relevant. */
const THEME_KEY = "wol.dashboard.theme";
const ORIGIN_KEY = "wol.dashboard.mobileOrigin";

const listeners = new Set<() => void>();
function emit() {
  listeners.forEach((l) => l());
}
function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v);
  } catch {
    /* ignore: storage blocked */
  }
  emit();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

const THEMES: ThemePref[] = ["system", "light", "dark", "hc"];
export function getTheme(): ThemePref {
  const v = read(THEME_KEY) as ThemePref | null;
  return v && THEMES.includes(v) ? v : "system";
}
export function setTheme(t: ThemePref) {
  applyTheme(t);
  write(THEME_KEY, t);
}
export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const t = useSyncExternalStore(subscribe, getTheme);
  return [t, useCallback((v: ThemePref) => setTheme(v), [])];
}

export function defaultMobileOrigin(): string {
  return typeof location !== "undefined" ? location.origin : "";
}
export function getMobileOrigin(): string {
  return read(ORIGIN_KEY) || defaultMobileOrigin();
}
export function setMobileOrigin(v: string | null) {
  write(ORIGIN_KEY, v ? v.replace(/\/+$/, "") : null);
}
export function useMobileOrigin(): string {
  return useSyncExternalStore(subscribe, getMobileOrigin);
}

/** Validate an origin like https://192.168.1.20:5173 (no path). */
export function validateOrigin(v: string): string | null {
  const s = v.trim();
  if (!s) return "Enter an origin, for example https://192.168.1.20:5173";
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return "This is not a valid URL.";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "Use http:// or https://";
  if (u.pathname !== "/" || u.search || u.hash) return "Enter only the origin (scheme, host and port), without a path.";
  return null;
}
