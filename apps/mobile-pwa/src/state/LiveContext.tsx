/**
 * Owns the camera streamer and the live-events socket for the current session, so navigating between
 * screens (History, Settings) does not drop the stream. Releases the camera on pagehide/unmount.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { connectEvents, type LiveEvent } from "@wol/shared-types";
import { LiveStreamer, type StreamStats } from "../lib/streamer";
import { useApp } from "./AppContext";

export interface ProactiveItem {
  text: string;
  at: string;
  outcome: string;
}

interface LiveCtx {
  stats: StreamStats | null;
  media: MediaStream | null;
  start: (sessionId: string) => Promise<void>;
  stop: () => void;
  retryNow: () => void;
  eventsState: "connecting" | "open" | "closed";
  lastNotice: ProactiveItem | null;
  /** subscribe to raw live events (e.g. answer_stage) */
  onEvent: (fn: (e: LiveEvent) => void) => () => void;
}

const Ctx = createContext<LiveCtx | null>(null);
export function useLive(): LiveCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useLive outside LiveProvider");
  return c;
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const { token, sessionId, speech, prefs, api } = useApp();
  const [stats, setStats] = useState<StreamStats | null>(null);
  const [media, setMedia] = useState<MediaStream | null>(null);
  const [eventsState, setEventsState] = useState<"connecting" | "open" | "closed">("closed");
  const [lastNotice, setLastNotice] = useState<ProactiveItem | null>(null);
  const streamer = useRef<LiveStreamer | null>(null);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const proactiveRef = useRef(prefs.proactive);
  proactiveRef.current = prefs.proactive;

  const stop = useCallback(() => {
    streamer.current?.stop();
    streamer.current = null;
    setMedia(null);
  }, []);

  const start = useCallback(
    async (sid: string) => {
      streamer.current?.stop();
      const s = new LiveStreamer({
        sessionId: sid,
        getToken: () => tokenRef.current,
        onChange: (st) => {
          setStats(st);
          if (streamer.current === s) setMedia(s.media);
        },
      });
      streamer.current = s;
      await s.start();
      if (streamer.current === s) setMedia(s.media);
    },
    [],
  );

  const retryNow = useCallback(() => streamer.current?.retryNow(), []);

  // camera must be released when the page goes away; wake lock re-acquired when visible again
  useEffect(() => {
    const hide = () => stop();
    const vis = () => {
      if (document.visibilityState === "visible") streamer.current?.onVisible();
    };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", vis);
      stop();
    };
  }, [stop]);

  // stop streaming if we lose the token or the session
  useEffect(() => {
    if (!token || !sessionId) stop();
  }, [token, sessionId, stop]);

  // live events for the current session
  useEffect(() => {
    if (!token || !sessionId) return;
    const close = connectEvents({
      getToken: () => tokenRef.current,
      watchSessionId: () => sessionId,
      onState: setEventsState,
      onEvent: (e) => {
        listeners.current.forEach((fn) => fn(e));
        if (e.type === "proactive_notice" && e.session_id === sessionId) {
          if (!proactiveRef.current) return; // opt-in only
          const outcome = speech.offerNotice(e.text, e.language);
          setLastNotice({ text: e.text, at: e.ts, outcome });
        }
      },
    });
    return close;
  }, [token, sessionId, speech]);

  // keep the server-side session in sync with the user's language / proactive opt-in
  const synced = useRef<{ sid: string | null; lang: string; proactive: boolean } | null>(null);
  useEffect(() => {
    if (!sessionId || !token) return;
    const prev = synced.current;
    synced.current = { sid: sessionId, lang: prefs.lang, proactive: prefs.proactive };
    if (!prev || prev.sid !== sessionId) {
      // first time we see this session: push the current preferences once
      void api.patchSession(sessionId, { language: prefs.lang, proactive_enabled: prefs.proactive }).catch(() => undefined);
      return;
    }
    if (prev.lang !== prefs.lang || prev.proactive !== prefs.proactive) {
      void api.patchSession(sessionId, { language: prefs.lang, proactive_enabled: prefs.proactive }).catch(() => undefined);
    }
  }, [sessionId, token, prefs.lang, prefs.proactive, api]);

  const onEvent = useCallback((fn: (e: LiveEvent) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  return <Ctx.Provider value={{ stats, media, start, stop, retryNow, eventsState, lastNotice, onEvent }}>{children}</Ctx.Provider>;
}
