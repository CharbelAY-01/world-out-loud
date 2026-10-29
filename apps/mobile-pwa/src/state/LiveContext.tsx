/**
 * Owns the live connection for the current session so navigating between screens (History, Settings) does not
 * drop the stream or a call:
 *  - PRIMARY transport: WebRTC (`PhoneRtcClient`): camera video to the server, the helper's voice back, and the
 *    phone microphone only during a human call the user accepted or requested.
 *  - FALLBACK (only when `RTCPeerConnection` does not exist): the legacy MediaRecorder -> WebSocket ingest
 *    streamer (`LiveStreamer`). It has no calls. The UI labels it as a fallback.
 * Also: live-events socket (answer stages, proactive notices), an announcement queue for critical messages
 * (incoming call, call ended, connection lost) with "repeat last announcement", audio arbitration (helper voice
 * ducked while the app speaks; proactive notices suppressed during a call; call mic paused while recording an
 * AI question), and the remote-audio element (kept here so it survives route changes).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { connectEvents, type LiveEvent, type StreamStatus } from "@wol/shared-types";
import { LiveRegion } from "@wol/ui";
import { LiveStreamer, type AnalysisAck, type StreamErrorKind, type StreamState, type StreamStats } from "../lib/streamer";
import { PhoneRtcClient, webrtcSupported, type CallInfo, type RtcErrorKind, type RtcEvent, type RtcSnapshot } from "../lib/rtcClient";
import { useApp } from "./AppContext";
import type { MsgKey } from "../i18n/strings";
import { IncomingCallDialog } from "../components/CallUi";

export interface ProactiveItem {
  text: string;
  at: string;
  outcome: string;
}

export type LiveErrorKind = StreamErrorKind | RtcErrorKind;
export type Transport = "webrtc" | "fallback";

/** Transport-independent view of the stream for the UI. */
export interface LiveStats {
  transport: Transport;
  state: StreamState;
  error: LiveErrorKind | null;
  nextRetryMs: number | null;
  attempt: number;
  maxAttempts: number | null;
  wakeLock: boolean;
  analysis: AnalysisAck | null;
}

export type MicIndicator = "off" | "ai" | "call" | "call-muted" | "call-starting" | "call-denied";

export interface Announcement {
  id: number;
  text: string;
  critical: boolean;
}

/** `/sessions/{id}/stream` now also reports the WebRTC side (backend routes_sessions.stream_status). */
type StreamStatusRtc = StreamStatus & { transport?: string; rtc?: { frames_sampled?: number; video_frames_in?: number } };

interface LiveCtx {
  stats: LiveStats | null;
  rtc: RtcSnapshot | null;
  media: MediaStream | null;
  transport: Transport;
  start: (sessionId: string) => Promise<void>;
  /** stop sending (camera off, call ended); the session itself stays open ("Pause assistance") */
  stop: () => void;
  retryNow: () => void;
  eventsState: "connecting" | "open" | "closed";
  lastNotice: ProactiveItem | null;
  onEvent: (fn: (e: LiveEvent) => void) => () => void;
  mic: MicIndicator;
  cameraOn: boolean;
  call: CallInfo | null;
  callActiveSince: number | null;
  requestCall: () => void;
  acceptCall: () => void;
  declineCall: () => void;
  endCall: () => void;
  setCallMuted: (muted: boolean) => void;
  soundBlocked: boolean;
  enableSound: () => void;
  setAiRecording: (on: boolean) => void;
  announce: (text: string, opts?: { critical?: boolean; speak?: boolean; live?: boolean }) => void;
  lastAnnouncement: Announcement | null;
  repeatAnnouncement: () => void;
  serverFramesSampled: number | null;
}

const Ctx = createContext<LiveCtx | null>(null);
export function useLive(): LiveCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useLive outside LiveProvider");
  return c;
}

/** Sentence-case the server's operator name ("your helper" -> "Your helper") for the start of a sentence. */
export function capitalize(s: string): string {
  return s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s;
}

/** Which message to give when a call returns to idle. */
export function callEndKey(prev: CallInfo, reason: string | null): MsgKey {
  const r = reason ?? "";
  if (prev.state === "ringing") {
    if (r === "no_answer") return prev.initiator === "phone" ? "call.end.noAnswerHelper" : "call.end.missed";
    if (r === "declined") return prev.initiator === "phone" ? "call.end.helperDeclined" : "call.end.youDeclined";
    if (r.startsWith("hangup") && prev.initiator === "phone") return "call.end.cancelled";
    if (r.startsWith("hangup") && prev.initiator === "operator") return "call.end.helperCancelled";
  }
  if (r === "phone_disconnected") return "call.end.connectionLost";
  if (r === "operator_disconnected") return "call.end.helperLeft";
  return "call.ended";
}

const DUCK_VOLUME = 0.25;
/** zero-width space: makes an identical repeated message a DOM change so live regions re-announce it */
const ZWSP = "​";

export function LiveProvider({ children }: { children: ReactNode }) {
  const { token, sessionId, speech, prefs, api, t } = useApp();
  const [rtc, setRtc] = useState<RtcSnapshot | null>(null);
  const [legacy, setLegacy] = useState<StreamStats | null>(null);
  const [transport, setTransport] = useState<Transport>(() => (webrtcSupported() ? "webrtc" : "fallback"));
  const [media, setMedia] = useState<MediaStream | null>(null);
  const [eventsState, setEventsState] = useState<"connecting" | "open" | "closed">("closed");
  const [lastNotice, setLastNotice] = useState<ProactiveItem | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisAck | null>(null);
  const [serverFramesSampled, setServerFramesSampled] = useState<number | null>(null);
  const [aiRecording, setAiRecordingState] = useState(false);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [callActiveSince, setCallActiveSince] = useState<number | null>(null);
  const [polite, setPolite] = useState("");
  const [assertive, setAssertive] = useState("");
  const [lastAnnouncement, setLastAnnouncement] = useState<Announcement | null>(null);

  const rtcClient = useRef<PhoneRtcClient | null>(null);
  const streamer = useRef<LiveStreamer | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());
  const announceSeq = useRef(0);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const tRef = useRef(t);
  tRef.current = t;
  const callRef = useRef<CallInfo | null>(null);
  callRef.current = rtc?.call ?? null;

  // ------------------------------------------------------------------ announcements
  const announce = useCallback(
    (text: string, opts: { critical?: boolean; speak?: boolean; live?: boolean } = {}) => {
      if (!text) return;
      const id = ++announceSeq.current;
      const critical = !!opts.critical;
      if (opts.live !== false) (critical ? setAssertive : setPolite)(text + (id % 2 ? "" : ZWSP));
      setLastAnnouncement({ id, text, critical });
      // optional app speech (screen readers still get the text above); off via Settings > Spoken status messages
      if (opts.speak !== false && prefsRef.current.speakStatus) speech.speakStatus(text, prefsRef.current.lang, critical);
    },
    [speech],
  );
  const repeatAnnouncement = useCallback(() => {
    const a = lastAnnouncement;
    if (!a) return;
    speech.unlock();
    const n = ++announceSeq.current;
    (a.critical ? setAssertive : setPolite)(a.text + (n % 2 ? "" : ZWSP));
    if (prefsRef.current.speakStatus) speech.speakStatus(a.text, prefsRef.current.lang, true);
  }, [lastAnnouncement, speech]);

  // ------------------------------------------------------------------ remote audio (helper's voice)
  // created imperatively and attached to <body>: it must survive route changes, and a live call has no
  // caption track (the call itself is the content; the app announces who is speaking)
  useEffect(() => {
    const el = document.createElement("audio");
    el.autoplay = true;
    el.setAttribute("playsinline", "");
    el.setAttribute("aria-hidden", "true");
    el.dataset.testid = "remote-audio";
    el.hidden = true;
    document.body.appendChild(el);
    audioRef.current = el;
    return () => {
      try {
        if (!el.paused) el.pause();
      } catch {
        /* jsdom */
      }
      el.srcObject = null;
      el.remove();
      audioRef.current = null;
    };
  }, []);
  const playRemote = useCallback(async (): Promise<void> => {
    const el = audioRef.current;
    if (!el || !el.srcObject) return;
    try {
      await el.play();
      setSoundBlocked(false);
    } catch (e) {
      if ((e as { name?: string } | null)?.name === "NotAllowedError") setSoundBlocked(true);
    }
  }, []);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.srcObject !== remoteStream) el.srcObject = remoteStream;
    if (remoteStream) void playRemote();
  }, [remoteStream, playRemote]);
  // the server forwards the helper's voice only during an active call; also mute locally outside a call so
  // packets still in flight / in the jitter buffer after a hang-up are never heard
  const callPhase = rtc?.call?.state ?? "idle";
  useEffect(() => {
    const el = audioRef.current;
    if (el) el.muted = callPhase !== "active";
  }, [callPhase]);
  // duck the helper's voice while the app speaks (answers / statuses / notices). iOS ignores element volume.
  useEffect(
    () =>
      speech.subscribe(() => {
        const el = audioRef.current;
        if (el) el.volume = speech.speaking ? DUCK_VOLUME : 1;
      }),
    [speech],
  );

  // ------------------------------------------------------------------ RTC events -> announcements
  const onRtcEvent = useCallback(
    (e: RtcEvent) => {
      const tt = tRef.current;
      switch (e.type) {
        case "connected":
          announce(e.first ? tt("live.announce.connected") : tt("live.announce.restored"));
          break;
        case "reconnecting":
          announce(tt("live.announce.reconnectingAttempt", { n: e.attempt, max: e.max }), { critical: true, speak: e.attempt === 1 });
          break;
        case "failed":
          announce(tt(`live.err.${e.error}` as MsgKey), { critical: true });
          break;
        case "remote-track": {
          let s = e.stream;
          if (!s && typeof MediaStream !== "undefined") s = new MediaStream([e.track]);
          setRemoteStream(s);
          break;
        }
        case "call-error":
          announce(tt(e.code === "no-helper" ? "call.noHelper" : e.code === "offline" ? "call.offline" : "call.notAllowed"), { critical: true });
          break;
        case "call-mic-denied":
          announce(tt("call.micDenied"), { critical: true });
          break;
        case "call": {
          const { prev, next } = e;
          const name = capitalize(next.operatorName);
          if (next.state === "ringing" && next.initiator === "operator") {
            // the alertdialog takes focus and is read by the screen reader; app speech only if enabled
            announce(tt("call.incoming", { name }), { critical: true, live: false });
          } else if (next.state === "ringing" && next.initiator === "phone") {
            announce(tt("call.calling"));
          } else if (next.state === "active") {
            setCallActiveSince(Date.now());
            announce(tt("call.connected"), { critical: true });
            void playRemote();
          } else if (next.state === "idle") {
            setCallActiveSince(null);
            announce(tt(callEndKey(prev, next.lastEndReason), { name, who: next.operatorName }), { critical: true });
          }
          break;
        }
      }
    },
    [announce, playRemote],
  );

  // ------------------------------------------------------------------ start / stop
  const stop = useCallback(() => {
    rtcClient.current?.stop();
    rtcClient.current = null;
    streamer.current?.stop();
    streamer.current = null;
    setMedia(null);
    setRemoteStream(null);
    setCallActiveSince(null);
  }, []);

  const start = useCallback(
    async (sid: string) => {
      rtcClient.current?.stop();
      streamer.current?.stop();
      rtcClient.current = null;
      streamer.current = null;
      setAnalysis(null);
      setServerFramesSampled(null);
      if (webrtcSupported()) {
        setTransport("webrtc");
        setLegacy(null);
        const c = new PhoneRtcClient({
          sessionId: sid,
          getToken: () => tokenRef.current,
          onChange: (s) => {
            if (rtcClient.current !== c) return;
            setRtc(s);
            setMedia(c.camera);
          },
          onEvent: (ev) => {
            if (rtcClient.current === c) onRtcEvent(ev);
          },
        });
        rtcClient.current = c;
        await c.start();
        if (rtcClient.current === c) setMedia(c.camera);
        return;
      }
      // FALLBACK: no RTCPeerConnection in this browser -> legacy MediaRecorder upload (no calls)
      setTransport("fallback");
      setRtc(null);
      const s = new LiveStreamer({
        sessionId: sid,
        getToken: () => tokenRef.current,
        onChange: (st) => {
          if (streamer.current !== s) return;
          setLegacy(st);
          setMedia(s.media);
          setAnalysis(st.analysis);
        },
      });
      streamer.current = s;
      await s.start();
      if (streamer.current === s) setMedia(s.media);
    },
    [onRtcEvent],
  );

  const retryNow = useCallback(() => {
    rtcClient.current?.retryNow();
    streamer.current?.retryNow();
  }, []);

  // camera must be released when the page goes away; wake lock re-acquired when visible again
  useEffect(() => {
    const hide = () => stop();
    const vis = () => {
      if (document.visibilityState === "visible") {
        rtcClient.current?.onVisible();
        streamer.current?.onVisible();
      }
    };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", vis);
      stop();
    };
  }, [stop]);

  useEffect(() => {
    if (!token || !sessionId) stop();
  }, [token, sessionId, stop]);

  // ------------------------------------------------------------------ server-side analysis counters (WebRTC)
  const rtcLive = transport === "webrtc" && rtc?.state === "live";
  useEffect(() => {
    if (!rtcLive || !sessionId || !token) return;
    let alive = true;
    const poll = () =>
      api
        .streamStatus(sessionId)
        .then((r) => {
          if (!alive) return;
          const st = r as StreamStatusRtc;
          setAnalysis(st.analysis ?? null);
          setServerFramesSampled(typeof st.rtc?.frames_sampled === "number" ? st.rtc.frames_sampled : null);
        })
        .catch(() => undefined);
    void poll();
    const id = setInterval(poll, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [rtcLive, sessionId, token, api]);

  // ------------------------------------------------------------------ live events
  useEffect(() => {
    if (!token || !sessionId) return;
    const close = connectEvents({
      getToken: () => tokenRef.current,
      watchSessionId: () => sessionId,
      onState: setEventsState,
      onEvent: (e) => {
        listeners.current.forEach((fn) => fn(e));
        if (e.type === "proactive_notice" && e.session_id === sessionId) {
          if (!prefsRef.current.proactive) return; // opt-in only
          if (callRef.current && callRef.current.state !== "idle") {
            setLastNotice({ text: e.text, at: e.ts, outcome: "suppressed-call" }); // never talk over the helper
            return;
          }
          const outcome = speech.offerNotice(e.text, e.language);
          setLastNotice({ text: e.text, at: e.ts, outcome });
        }
      },
    });
    return close;
  }, [token, sessionId, speech]);

  const synced = useRef<{ sid: string | null; lang: string; proactive: boolean } | null>(null);
  useEffect(() => {
    if (!sessionId || !token) return;
    const prev = synced.current;
    synced.current = { sid: sessionId, lang: prefs.lang, proactive: prefs.proactive };
    if (!prev || prev.sid !== sessionId || prev.lang !== prefs.lang || prev.proactive !== prefs.proactive) {
      void api.patchSession(sessionId, { language: prefs.lang, proactive_enabled: prefs.proactive }).catch(() => undefined);
    }
  }, [sessionId, token, prefs.lang, prefs.proactive, api]);

  const onEvent = useCallback((fn: (e: LiveEvent) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  // ------------------------------------------------------------------ call actions (always the user's own taps)
  const requestCall = useCallback(() => {
    speech.unlock();
    void playRemote(); // inside the tap: lets the helper's voice play later on strict autoplay browsers
    rtcClient.current?.requestCall();
  }, [speech, playRemote]);
  const acceptCall = useCallback(() => {
    speech.unlock();
    speech.stop(); // stop the "wants to talk" announcement
    void playRemote();
    rtcClient.current?.acceptCall();
  }, [speech, playRemote]);
  const declineCall = useCallback(() => {
    speech.stop();
    rtcClient.current?.declineCall();
  }, [speech]);
  const endCall = useCallback(() => {
    rtcClient.current?.endCall();
  }, []);
  const setCallMuted = useCallback((m: boolean) => rtcClient.current?.setCallMuted(m), []);
  const setAiRecording = useCallback((on: boolean) => {
    setAiRecordingState(on);
    rtcClient.current?.pauseCallMicForAi(on);
  }, []);
  const enableSound = useCallback(() => void playRemote(), [playRemote]);

  // ------------------------------------------------------------------ derived view
  const stats: LiveStats | null = useMemo(() => {
    if (transport === "webrtc") {
      if (!rtc) return null;
      return {
        transport,
        state: rtc.state,
        error: rtc.error,
        nextRetryMs: rtc.nextRetryMs,
        attempt: rtc.attempt,
        maxAttempts: rtc.maxAttempts,
        wakeLock: rtc.wakeLock,
        analysis,
      };
    }
    if (!legacy) return null;
    return { transport, state: legacy.state, error: legacy.error, nextRetryMs: legacy.nextRetryMs, attempt: legacy.reconnects, maxAttempts: null, wakeLock: legacy.wakeLock, analysis };
  }, [transport, rtc, legacy, analysis]);

  const callMic = rtc?.callMic ?? "off";
  const mic: MicIndicator = aiRecording
    ? "ai"
    : callMic === "on"
      ? "call"
      : callMic === "muted" || callMic === "paused-for-ai"
        ? "call-muted"
        : callMic === "starting"
          ? "call-starting"
          : callMic === "denied"
            ? "call-denied"
            : "off";
  const cameraOn = !!media && media.getVideoTracks().some((tr) => tr.readyState === "live");

  // read-only diagnostics for the automated browser tests (dev builds only; never exposes the peer connection)
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __wolRtc?: unknown };
    Object.defineProperty(w, "__wolRtc", {
      configurable: true,
      get: () => ({
        transport,
        state: rtcClient.current?.snapshot.state ?? legacy?.state ?? "idle",
        call: rtcClient.current?.snapshot.call.state ?? "idle",
        callMic: rtcClient.current?.snapshot.callMic ?? "off",
        stats: () => rtcClient.current?.debugStats() ?? Promise.resolve(null),
      }),
    });
    return () => {
      delete w.__wolRtc;
    };
  }, [transport, legacy]);

  const call = rtc?.call ?? null;
  const value: LiveCtx = {
    stats,
    rtc,
    media,
    transport,
    start,
    stop,
    retryNow,
    eventsState,
    lastNotice,
    onEvent,
    mic,
    cameraOn,
    call,
    callActiveSince,
    requestCall,
    acceptCall,
    declineCall,
    endCall,
    setCallMuted,
    soundBlocked,
    enableSound,
    setAiRecording,
    announce,
    lastAnnouncement,
    repeatAnnouncement,
    serverFramesSampled,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      <LiveRegion message={polite} />
      <LiveRegion message={assertive} assertive />
      {call?.state === "ringing" && call.initiator === "operator" && (
        <IncomingCallDialog name={capitalize(call.operatorName)} onAccept={acceptCall} onDecline={declineCall} />
      )}
    </Ctx.Provider>
  );
}
