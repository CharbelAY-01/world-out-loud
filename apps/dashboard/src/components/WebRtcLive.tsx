/**
 * WebRTC live viewer + two-way human call panel for the operator dashboard.
 * State comes from OperatorRtc (src/lib/rtc.ts); this file is presentation + user-gesture handling only.
 */
import { Alert, Badge, cx, LiveRegion, type Tone } from "@wol/ui";
import {
  AlertTriangle,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Radio,
  RefreshCw,
  Video,
  VideoOff,
  Volume2,
  WifiOff,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { fmtNum } from "../lib/format";
import {
  endReasonText,
  type OperatorRtc,
  type PhoneLocation,
  type RtcConn,
  type RtcSnapshot,
} from "../lib/rtc";
import type { StreamStatusRtc } from "../lib/useRtc";
import { GoogleMapEmbed, type GoogleMapType } from "./GoogleMapEmbed";
import { PhoneMap } from "./PhoneMap";
import { Btn, KeyValues } from "./ui";

const NA = "not available";

/** 75 -> "1:15" (call duration). */
export function fmtClock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const CONN_UI: Record<
  RtcConn,
  { label: string; tone: Tone; icon: typeof Radio; pulse?: boolean; help: string }
> = {
  idle: { label: "Not connected", tone: "neutral", icon: WifiOff, help: "Live video is not connected." },
  connecting: {
    label: "Connecting…",
    tone: "info",
    icon: Loader2,
    pulse: true,
    help: "Setting up the secure WebRTC connection to the server.",
  },
  waiting_phone: {
    label: "Waiting for the phone camera",
    tone: "warning",
    icon: VideoOff,
    pulse: true,
    help: "Connected to the server. The phone is not sending camera video yet; it appears here automatically.",
  },
  live: {
    label: "Live",
    tone: "success",
    icon: Radio,
    pulse: true,
    help: "Live phone camera video over WebRTC.",
  },
  reconnecting: {
    label: "Reconnecting…",
    tone: "warning",
    icon: RefreshCw,
    pulse: true,
    help: "The connection dropped. Retrying automatically.",
  },
  disconnected: {
    label: "Disconnected",
    tone: "neutral",
    icon: WifiOff,
    help: "Live video is disconnected.",
  },
  ended: {
    label: "Session ended",
    tone: "neutral",
    icon: VideoOff,
    help: "This session has ended. Its remembered frames stay in the timeline until they expire.",
  },
  error: {
    label: "Connection problem",
    tone: "danger",
    icon: AlertTriangle,
    help: "Live video could not be connected.",
  },
};

export function ConnBadge({ conn }: { conn: RtcConn }) {
  const u = CONN_UI[conn];
  const Icon = u.icon;
  return (
    <Badge tone={u.tone} dot pulse={u.pulse}>
      <Icon
        aria-hidden="true"
        className={cx("h-3 w-3", conn === "connecting" && "motion-safe:animate-spin")}
      />
      {u.label}
    </Badge>
  );
}

const v = (x: number | null | undefined, unit = "", digits = 0) =>
  x === null || x === undefined ? NA : `${fmtNum(x, digits)}${unit}`;

/** Live WebRTC video with labelled state and measured getStats() values. */
export function RtcVideo({
  client,
  snap,
  label,
  status,
}: {
  client: OperatorRtc;
  snap: RtcSnapshot;
  label: string;
  status?: StreamStatusRtc;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = snap.videoStream;
    setPlaying(false);
    if (snap.videoStream) void el.play?.()?.catch(() => undefined); // muted video: autoplay is allowed
  }, [snap.videoStream]);

  const u = CONN_UI[snap.conn];
  const s = snap.stats;
  const showOverlay = snap.conn !== "live" || !playing;
  const rtc = status?.rtc;
  const viewer = rtc?.viewer_video?.[0];
  return (
    <div>
      <div className="relative overflow-hidden rounded-md bg-black">
        <video
          ref={ref}
          data-testid="rtc-video"
          aria-label={label}
          aria-describedby="rtc-video-state"
          muted
          playsInline
          autoPlay
          onPlaying={() => setPlaying(true)}
          onEmptied={() => setPlaying(false)}
          className="aspect-video w-full bg-black object-contain"
        />
        {showOverlay && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70 p-6 text-center text-white">
            <u.icon
              aria-hidden="true"
              className={cx(
                "h-8 w-8",
                (snap.conn === "connecting" || snap.conn === "reconnecting") && "motion-safe:animate-spin",
              )}
            />
            <p className="font-semibold">{snap.conn === "live" ? "Starting video…" : u.label}</p>
            <p className="max-w-md text-sm text-white/85">{u.help}</p>
            {snap.conn === "reconnecting" && snap.nextRetryMs != null && (
              <p className="text-sm text-white/85">
                Next attempt in {fmtNum(snap.nextRetryMs / 1000, 1)} s (attempt {snap.attempt}).
              </p>
            )}
          </div>
        )}
        {snap.conn === "live" && playing && (
          <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-sm bg-black/70 px-2 py-1 text-xs font-semibold text-white">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red-500" />
            LIVE · WebRTC
          </span>
        )}
      </div>
      <p id="rtc-video-state" className="wol-sr-only">
        Video state: {u.label}
      </p>
      {(snap.conn === "error" || snap.conn === "reconnecting" || snap.conn === "disconnected") && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {snap.error && <p className="text-sm text-muted">{snap.error.message}</p>}
          <Btn
            size="sm"
            icon={<RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />}
            onClick={() => client.reconnectNow()}
          >
            Reconnect now
          </Btn>
        </div>
      )}
      <div className="mt-4 grid gap-x-8 gap-y-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
            Received video (measured, getStats)
          </h3>
          <KeyValues
            items={[
              ["Frame rate", v(s?.video?.fps, " fps")],
              ["Resolution", s?.video?.width && s.video.height ? `${s.video.width} × ${s.video.height}` : NA],
              ["Jitter", v(s?.video?.jitterMs, " ms", 1)],
              ["Packets lost", v(s?.video?.packetsLost)],
              ["Round-trip time", v(s?.rttMs, " ms")],
              ["Frames decoded", v(s?.video?.framesDecoded)],
              ["Codec", s?.video?.codec ?? NA],
            ]}
          />
        </div>
        <div>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Server (reported)</h3>
          <KeyValues
            items={[
              [
                "Transport",
                status?.transport === "webrtc" ? "WebRTC" : (status?.transport ?? "WebRTC (phone not live)"),
              ],
              ["Phone frames received", v(rtc?.video_frames_in)],
              ["Frames sampled for analysis", v(rtc?.frames_sampled)],
              ["Phone video startup", rtc?.startup_s != null ? `${fmtNum(rtc.startup_s, 2)} s` : NA],
              [
                "Frames relayed to this view",
                viewer
                  ? `${fmtNum(viewer.forwarded, 0)} · ${fmtNum(viewer.placeholder, 0)} placeholder · ${fmtNum(viewer.dropped, 0)} dropped`
                  : NA,
              ],
              ["Dashboards watching", v(rtc?.operators ?? snap.operators)],
            ]}
          />
        </div>
      </div>
    </div>
  );
}

/** Measured level meter (0..1). Numeric value is exposed to assistive tech; colour is never the only signal. */
export function LevelMeter({ label, value, hint }: { label: string; value: number | null; hint?: string }) {
  const pct = value === null ? 0 : Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="tabular-nums text-muted">{value === null ? NA : `${pct}%`}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={value === null ? NA : `${pct} percent`}
        className="mt-1 h-2 w-full overflow-hidden rounded-full border border-border bg-surface-2"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-100"
          style={{ width: `${pct}%` }}
        />
      </div>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

/** Short two-tone chime for an incoming call. Best effort: silently skipped when audio is not allowed yet. */
export function playChime() {
  try {
    const AC =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    if (ctx.state !== "running") {
      void ctx.close();
      return;
    }
    const g = ctx.createGain();
    g.gain.value = 0.08;
    g.connect(ctx.destination);
    [660, 880].forEach((hz, i) => {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(g);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.15);
    });
    setTimeout(() => void ctx.close(), 800);
  } catch {
    /* chime is optional; the visual + screen-reader alert is the real signal */
  }
}

function useTicker(active: boolean, ms: number) {
  const [, setN] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setN((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [active, ms]);
}

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span aria-hidden="true" className="text-muted">
        {icon}
      </span>
      {children}
    </li>
  );
}

/** Two-way human voice call between the operator and the phone user (relayed by the server, only while active). */
export function CallPanel({ client, snap }: { client: OperatorRtc; snap: RtcSnapshot }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const callBtnRef = useRef<HTMLButtonElement>(null);
  const hangRef = useRef<HTMLButtonElement>(null);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [micLevel, setMicLevel] = useState<number | null>(null);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [assertive, setAssertive] = useState("");
  const [lastEnded, setLastEnded] = useState<string | null>(null);
  const devSelId = useId();
  const dialogTitle = useId();
  const dialogDesc = useId();

  const call = snap.call;
  const incoming = call.state === "ringing" && call.initiator === "phone";
  const outgoing = call.state === "ringing" && call.initiator === "operator";
  const activeMine = call.state === "active" && snap.ownsCall;
  const phone = snap.phone;
  const phoneConnected = !!phone?.connected;
  const canCall = call.state === "idle" && phoneConnected && snap.signaling === "open";

  // remote (phone) voice -> <audio>
  useEffect(() => {
    const el = audioRef.current;
    if (el) el.srcObject = snap.audioStream;
  }, [snap.audioStream]);

  const unlockSound = () => {
    const el = audioRef.current;
    if (!el || typeof el.play !== "function") return;
    const p = el.play();
    if (p && typeof p.then === "function")
      p.then(() => setSoundBlocked(false)).catch((e: { name?: string }) => {
        if (e?.name === "NotAllowedError") setSoundBlocked(true);
      });
  };

  // When a call becomes active make sure playback is running (it may have been blocked by autoplay policy).
  useEffect(() => {
    if (call.state === "active" && audioRef.current?.paused) unlockSound();
  }, [call.state]);

  // announcements, chime, focus, end reasons
  const prev = useRef(call.state);
  const prevIncoming = useRef(false);
  useEffect(() => {
    const was = prev.current;
    prev.current = call.state;
    if (incoming && !prevIncoming.current) {
      setAssertive("Incoming call: the user asks to speak to you. Accept or decline.");
      playChime();
      setTimeout(() => acceptRef.current?.focus(), 0);
      setLastEnded(null);
    }
    const wasIncoming = prevIncoming.current;
    prevIncoming.current = incoming;
    if (was !== call.state) {
      if (call.state === "ringing" && call.initiator === "operator")
        setAssertive("Calling the user. Waiting for them to accept.");
      if (call.state === "active") {
        setLastEnded(null);
        setAssertive(
          snap.ownsCall
            ? "Call connected. Your microphone is live to the user."
            : "Another dashboard is now in a call with the user.",
        );
        if (wasIncoming || was === "ringing") setTimeout(() => hangRef.current?.focus(), 0);
      }
      if (call.state === "idle" && was !== "idle") {
        const why = endReasonText(call.last_end_reason) ?? "The call ended.";
        setLastEnded(why);
        setAssertive(why);
        if (wasIncoming || document.activeElement === document.body)
          setTimeout(() => callBtnRef.current?.focus(), 0);
      }
    }
  }, [call.state, call.initiator, call.last_end_reason, incoming, snap.ownsCall]);

  // measured local mic level (WebAudio AnalyserNode)
  useEffect(() => {
    if (snap.mic.status !== "live") {
      setMicLevel(null);
      return;
    }
    const t = setInterval(() => setMicLevel(client.micLevel()), 150);
    return () => clearInterval(t);
  }, [client, snap.mic.status]);

  // microphone inputs (labels become available after permission)
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    const refresh = () =>
      void md
        .enumerateDevices()
        .then((ds) => setInputs(ds.filter((d) => d.kind === "audioinput")))
        .catch(() => undefined);
    refresh();
    md.addEventListener?.("devicechange", refresh);
    return () => md.removeEventListener?.("devicechange", refresh);
  }, [snap.mic.status]);

  useTicker(call.state === "active", 1000);
  const duration =
    call.state === "active" && call.duration_s != null
      ? call.duration_s + (Date.now() - snap.callReceivedAt) / 1000
      : null;

  const onCall = async () => {
    unlockSound();
    setBusy(true);
    setLastEnded(null);
    try {
      await client.callUser();
    } finally {
      setBusy(false);
    }
  };
  const onAccept = async () => {
    unlockSound();
    setBusy(true);
    try {
      await client.acceptCall();
    } finally {
      setBusy(false);
    }
  };

  const micErr = snap.mic.error;
  const err = snap.error && snap.error.code !== "signal_closed" ? snap.error : null;
  const remoteLevel = snap.stats?.audio?.level ?? null;

  return (
    <div className="space-y-4">
      <LiveRegion message={assertive} assertive />
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- live two-way human call: no caption track can exist; call state is shown as text */}
      <audio ref={audioRef} data-testid="rtc-audio" autoPlay aria-label="Voice of the phone user" />

      {snap.emergencyAt !== null && (
        <div
          role="alert"
          className="rounded-xl border-2 border-danger bg-danger/10 p-4"
          data-testid="emergency-alert"
        >
          <p className="text-lg font-bold">Emergency: the user asked for help</p>
          <p className="text-sm">
            {new Date(snap.emergencyAt).toLocaleTimeString()} — the phone is calling you.
            {snap.location ? " Position below." : " The phone could not get a GPS position."}
          </p>
          <button
            type="button"
            className="mt-2 min-h-11 rounded-lg border px-3 font-medium"
            onClick={() => client.clearEmergency()}
          >
            I have seen it
          </button>
        </div>
      )}
      {snap.location && <LocationCard loc={snap.location} />}

      <ul className="space-y-1.5" aria-label="Phone status">
        <Row icon={phoneConnected ? <Phone className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}>
          {phoneConnected ? "Phone connected" : "Phone not connected"}
          {phone?.connection && phoneConnected && phone.connection !== "connected" ? (
            <span className="text-muted">· {phone.connection}</span>
          ) : null}
        </Row>
        <Row icon={phone?.video_live ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}>
          {phone?.video_live ? "Camera video live" : "No camera video"}
        </Row>
        {call.state === "active" && (
          <Row icon={phone?.mic_muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}>
            {phone?.mic_muted ? "The user muted their microphone" : "User microphone on"}
          </Row>
        )}
      </ul>

      {incoming && (
        <div
          role="alertdialog"
          aria-modal="false"
          aria-labelledby={dialogTitle}
          aria-describedby={dialogDesc}
          className="rounded-md border-2 border-accent bg-info-bg p-4"
        >
          <p id={dialogTitle} className="flex items-center gap-2 text-base font-semibold">
            <PhoneIncoming aria-hidden="true" className="h-5 w-5 motion-safe:animate-pulse" />
            User asks to speak to you
          </p>
          <p id={dialogDesc} className="mt-1 text-sm">
            Accepting turns on your microphone for this call only. The request expires if not answered.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Btn
              ref={acceptRef}
              variant="primary"
              loading={busy}
              icon={<Phone aria-hidden="true" className="h-4 w-4" />}
              onClick={() => void onAccept()}
            >
              Accept call
            </Btn>
            <Btn
              variant="secondary"
              icon={<PhoneOff aria-hidden="true" className="h-4 w-4" />}
              onClick={() => client.declineCall()}
            >
              Decline
            </Btn>
          </div>
        </div>
      )}

      {call.state === "idle" && (
        <div>
          <Btn
            ref={callBtnRef}
            variant="primary"
            loading={busy || snap.mic.status === "requesting"}
            disabled={!canCall}
            aria-describedby={!canCall ? "call-disabled-why" : undefined}
            icon={<Phone aria-hidden="true" className="h-4 w-4" />}
            onClick={() => void onCall()}
          >
            Call user
          </Btn>
          {!canCall && (
            <p id="call-disabled-why" className="mt-2 text-sm text-muted">
              {snap.signaling !== "open"
                ? "Waiting for the live connection to the server."
                : "The phone must be connected to this session before you can call."}
            </p>
          )}
        </div>
      )}

      {outgoing && snap.ownsCall && (
        <div role="status" className="rounded-md border border-border bg-surface-2 p-4">
          <p className="flex items-center gap-2 font-semibold">
            <Phone aria-hidden="true" className="h-4 w-4 motion-safe:animate-pulse" />
            Ringing… waiting for the user to accept
          </p>
          <p className="mt-1 text-sm text-muted">
            The user hears and reads the request on the phone and decides.
          </p>
          <Btn
            className="mt-3"
            icon={<PhoneOff aria-hidden="true" className="h-4 w-4" />}
            onClick={() => client.hangUp()}
          >
            Cancel call
          </Btn>
        </div>
      )}
      {outgoing && !snap.ownsCall && (
        <p className="text-sm text-muted">Another dashboard is calling the user.</p>
      )}
      {call.state === "active" && !snap.ownsCall && (
        <p className="text-sm text-muted">Another dashboard is in a call with the user.</p>
      )}

      {activeMine && (
        <div className="space-y-4">
          <div
            role="status"
            className={cx(
              "flex items-center gap-2 rounded-md border-l-4 p-3 text-sm font-semibold",
              snap.mic.muted ? "border-border-strong bg-surface-2" : "border-danger bg-danger-bg",
            )}
          >
            {snap.mic.muted ? (
              <MicOff aria-hidden="true" className="h-4 w-4" />
            ) : (
              <Mic aria-hidden="true" className="h-4 w-4 text-danger" />
            )}
            {snap.mic.muted
              ? "Your microphone is muted. The user cannot hear you."
              : "Your microphone is live to the user."}
          </div>
          <dl className="flex items-baseline justify-between">
            <dt className="text-sm text-muted">Call duration</dt>
            <dd className="text-xl font-semibold tabular-nums" aria-live="off" data-testid="call-duration">
              {duration != null ? fmtClock(duration) : "—"}
            </dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Btn
              aria-pressed={snap.mic.muted}
              icon={
                snap.mic.muted ? (
                  <MicOff aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <Mic aria-hidden="true" className="h-4 w-4" />
                )
              }
              onClick={() => client.setMuted(!snap.mic.muted)}
            >
              Mute my mic
            </Btn>
            <Btn
              ref={hangRef}
              variant="danger"
              icon={<PhoneOff aria-hidden="true" className="h-4 w-4" />}
              onClick={() => client.hangUp()}
            >
              Hang up
            </Btn>
          </div>
          <div className="space-y-3">
            <LevelMeter
              label="Your microphone level (measured)"
              value={micLevel}
              hint={snap.mic.label ?? undefined}
            />
            <LevelMeter
              label="User's voice level (measured)"
              value={remoteLevel}
              hint="From received audio statistics"
            />
          </div>
          {inputs.length > 0 && (
            <div>
              <label htmlFor={devSelId} className="mb-1 block text-sm font-medium">
                Microphone input
              </label>
              <select
                id={devSelId}
                className="field w-full"
                value={snap.mic.deviceId ?? ""}
                onChange={(e) => void client.switchInput(e.target.value)}
              >
                {!snap.mic.deviceId && <option value="">Default microphone</option>}
                {inputs.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `Microphone ${i + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {soundBlocked && (
        <Alert
          tone="warning"
          title="Sound is blocked by the browser"
          action={
            <Btn
              size="sm"
              icon={<Volume2 aria-hidden="true" className="h-3.5 w-3.5" />}
              onClick={unlockSound}
            >
              Enable sound
            </Btn>
          }
        >
          Press Enable sound to hear the user.
        </Alert>
      )}
      {micErr && (
        <Alert tone="danger" title="Microphone problem">
          {micErr}
        </Alert>
      )}
      {err && (
        <Alert
          tone={err.code === "call_not_allowed" || err.code === "phone_not_connected" ? "warning" : "danger"}
          title="Call could not continue"
        >
          {err.message}
        </Alert>
      )}
      {lastEnded && call.state === "idle" && (
        <p role="status" className="text-sm text-muted">
          {lastEnded}
        </p>
      )}

      <p className="flex items-start gap-2 border-t border-border pt-3 text-xs text-muted">
        <Headphones aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Use a headset to avoid echo. Your microphone is only used after you press Call user or Accept call,
          and is released when the call ends. Leaving this page ends the call. The call is not recorded.
        </span>
      </p>
    </div>
  );
}

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Shared only when the phone user turned location sharing on (or said "emergency"). */
type MapView = GoogleMapType | "osm";
const MAP_VIEW_KEY = "wol.mapView";
const MAP_VIEWS: [MapView, string][] = [
  ["road", "Google Maps"],
  ["satellite", "Google satellite"],
  ["osm", "OpenStreetMap (path & direction)"],
];

function readMapView(): MapView {
  try {
    const v = localStorage.getItem(MAP_VIEW_KEY);
    if (v === "road" || v === "satellite" || v === "osm") return v;
  } catch {
    // storage unavailable: default view
  }
  return "road";
}

export function LocationCard({ loc }: { loc: PhoneLocation }) {
  const map = `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lon}#map=18/${loc.lat}/${loc.lon}`;
  // Google's documented Maps URL: no API key, no billing account; opens Google Maps (app or web) at the pin
  const google = `https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lon}`;
  const dir = loc.heading === null ? null : COMPASS[Math.round(loc.heading / 45) % 8];
  const ageS = Math.max(0, (Date.now() - new Date(loc.time).getTime()) / 1000);
  const [view, setView] = useState<MapView>(readMapView);
  const choose = (v: MapView) => {
    setView(v);
    try {
      localStorage.setItem(MAP_VIEW_KEY, v);
    } catch {
      // private window / blocked storage: the choice just isn't remembered
    }
  };
  return (
    <section
      aria-label="Phone location"
      className="rounded-xl border p-3 text-sm"
      data-testid="location-card"
    >
      <p className="font-medium">
        Phone location: {loc.lat.toFixed(5)}, {loc.lon.toFixed(5)}
        {loc.acc_m !== null ? ` (± ${Math.round(loc.acc_m)} m)` : ""}
        {dir ? ` · facing ${dir}` : ""}
      </p>
      <p className="text-muted">
        Updated {new Date(loc.time).toLocaleTimeString()} · GPS is street-level, not sidewalk or indoor
        precise ·{" "}
        <a href={map} target="_blank" rel="noreferrer" className="underline">
          Open in OpenStreetMap
        </a>
      </p>
      {ageS > 120 && (
        <p className="font-medium text-danger">
          Last update {Math.round(ageS / 60)} min ago: the position may be out of date.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Map view">
        {MAP_VIEWS.map(([v, label]) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => choose(v)}
            className={`min-h-11 rounded-lg border px-3 font-medium ${view === v ? "bg-surface-2" : ""}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-2">
        {view === "osm" ? <PhoneMap loc={loc} /> : <GoogleMapEmbed loc={loc} type={view} />}
      </div>
      {view !== "osm" && (
        <p className="mt-1 text-xs text-muted">
          Google's pin is the shared position; it moves every ~8 m. Path and facing direction: OpenStreetMap
          view.
        </p>
      )}
      <a
        href={google}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-flex min-h-11 items-center rounded-lg border px-3 font-medium"
      >
        Open in Google Maps
      </a>
    </section>
  );
}
