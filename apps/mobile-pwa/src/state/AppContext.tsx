import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createApiClient, type ApiClient } from "@wol/shared-types";
import { applyTheme } from "@wol/ui";
import { LOCALES, translate, type MsgKey } from "../i18n/strings";
import { createWebSynth, SpeechScheduler, type Synth } from "../lib/speech";
import { loadPrefs, savePrefs, store, type Prefs } from "./storage";

export type ServerState = "checking" | "ok" | "down";

export interface AppCtx {
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
  t: (key: MsgKey, vars?: Record<string, string | number>) => string;
  token: string | null;
  deviceId: string | null;
  setAuth: (token: string | null, deviceId: string | null) => void;
  /** set when the server answered 401 (device revoked / token unknown) */
  authLost: boolean;
  consentAt: string | null;
  acceptConsent: () => void;
  sessionId: string | null;
  setSessionId: (id: string | null) => void;
  api: ApiClient;
  speech: SpeechScheduler;
  online: boolean;
  server: ServerState;
  recheckServer: () => void;
}

const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside AppProvider");
  return c;
}
export const useT = () => useApp().t;

export interface AppProviderProps {
  children: ReactNode;
  /** tests inject a fake synthesizer (or null to simulate a browser without speechSynthesis) */
  synth?: Synth | null;
  healthIntervalMs?: number;
}

export function AppProvider({ children, synth, healthIntervalMs = 10000 }: AppProviderProps) {
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [token, setToken] = useState<string | null>(store.token);
  const [deviceId, setDeviceId] = useState<string | null>(store.deviceId);
  const [authLost, setAuthLost] = useState(false);
  const [consentAt, setConsentAt] = useState<string | null>(store.consentAt);
  const [sessionId, setSessionIdState] = useState<string | null>(store.sessionId);
  const [online, setOnline] = useState<boolean>(typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const [server, setServer] = useState<ServerState>("checking");

  const tokenRef = useRef(token);
  tokenRef.current = token;

  const setAuth = useCallback((tok: string | null, dev: string | null) => {
    store.setToken(tok);
    store.setDeviceId(dev);
    tokenRef.current = tok;
    setToken(tok);
    setDeviceId(dev);
    if (tok) setAuthLost(false);
    if (!tok) {
      store.setSessionId(null);
      setSessionIdState(null);
    }
  }, []);

  const api = useMemo(
    () =>
      createApiClient({
        getToken: () => tokenRef.current,
        onUnauthorized: () => {
          if (!tokenRef.current) return;
          setAuthLost(true);
          setAuth(null, null);
        },
      }),
    [setAuth],
  );

  const speech = useMemo(() => new SpeechScheduler(synth === undefined ? createWebSynth() : synth), [synth]);
  useEffect(() => {
    speech.rate = prefs.rate;
    speech.voiceURI = prefs.voiceURI;
    speech.setMuted(prefs.noticesMuted);
  }, [speech, prefs.rate, prefs.voiceURI, prefs.noticesMuted]);

  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  // theme, text size, document language/direction
  useEffect(() => applyTheme(prefs.theme), [prefs.theme]);
  useEffect(() => {
    document.documentElement.style.fontSize = prefs.textScale === 100 ? "" : `${prefs.textScale}%`;
  }, [prefs.textScale]);
  useEffect(() => {
    const loc = LOCALES[prefs.lang];
    document.documentElement.lang = loc.bcp47;
    document.documentElement.dir = loc.dir;
  }, [prefs.lang]);

  const t = useCallback((key: MsgKey, vars?: Record<string, string | number>) => translate(prefs.lang, key, vars), [prefs.lang]);

  const acceptConsent = useCallback(() => {
    const now = new Date().toISOString();
    store.setConsentAt(now);
    setConsentAt(now);
  }, []);

  const setSessionId = useCallback((id: string | null) => {
    store.setSessionId(id);
    setSessionIdState(id);
  }, []);

  // connectivity: navigator.onLine + /health polling
  const checking = useRef(false);
  const recheckServer = useCallback(() => {
    if (checking.current) return;
    checking.current = true;
    setServer((s) => (s === "ok" ? s : "checking"));
    api
      .request("GET", "/health", undefined, { timeoutMs: 5000 })
      .then(() => setServer("ok"))
      .catch(() => setServer("down"))
      .finally(() => {
        checking.current = false;
      });
  }, [api]);

  useEffect(() => {
    const on = () => {
      setOnline(true);
      recheckServer();
    };
    const off = () => {
      setOnline(false);
      setServer("down");
    };
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    recheckServer();
    const id = setInterval(recheckServer, healthIntervalMs);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(id);
    };
  }, [recheckServer, healthIntervalMs]);

  const value: AppCtx = {
    prefs,
    setPrefs,
    t,
    token,
    deviceId,
    setAuth,
    authLost,
    consentAt,
    acceptConsent,
    sessionId,
    setSessionId,
    api,
    speech,
    online,
    server,
    recheckServer,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
