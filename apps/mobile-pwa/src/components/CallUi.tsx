/**
 * Human-call UI: incoming-call alertdialog, the persistent call bar (End call / Mute my microphone) and the
 * always-visible status indicators (camera, microphone, connection, helper). Everything is plain text +
 * native buttons so TalkBack / VoiceOver read it; colour is never the only signal.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Volume2 } from "lucide-react";
import { Button, cx } from "@wol/ui";
import { useApp } from "../state/AppContext";
import { capitalize, useLive } from "../state/LiveContext";
import type { MsgKey } from "../i18n/strings";

/**
 * Incoming call from the dashboard. Focus moves to the dialog once when it opens (so the screen reader reads
 * "<name> wants to talk. Accept or decline."), Tab is trapped between the two buttons, Escape declines, and focus
 * returns to where it was when the dialog closes. Accepting is the only way the call microphone turns on.
 */
export function IncomingCallDialog({ name, onAccept, onDecline }: { name: string; onAccept: () => void; onDecline: () => void }) {
  const { t, prefs } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const declineRef = useRef(onDecline);
  declineRef.current = onDecline;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        declineRef.current();
      } else if (e.key === "Tab" && ref.current) {
        const f = ref.current.querySelectorAll<HTMLElement>("button:not([disabled])");
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (previous && document.contains(previous)) previous.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center" lang={prefs.lang}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        data-testid="incoming-call"
        className="w-full max-w-md rounded-lg border-2 border-accent bg-surface p-5 shadow-2 outline-none focus-visible:shadow-focus"
      >
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
            <Phone size={24} />
          </span>
          <h2 id={titleId} className="text-2xl font-bold text-text">
            {t("call.incomingTitle", { name })}
          </h2>
        </div>
        <p id={descId} className="mt-3 text-lg text-text">
          {t("call.incomingBody")}
        </p>
        <div className="mt-5 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
          <Button size="xl" variant="primary" className="w-full" onClick={onAccept} icon={<Phone size={24} aria-hidden="true" />}>
            {t("call.accept")}
          </Button>
          <Button size="xl" variant="secondary" className="w-full" onClick={onDecline} icon={<PhoneOff size={24} aria-hidden="true" />}>
            {t("call.decline")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function useCallClock(since: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  if (since === null) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Persistent bar shown on every screen while a call is ringing (phone-initiated) or active. It lives in the
 * header so "End call" is always the first control after the brand in reading order.
 */
export function CallBar() {
  const { t } = useApp();
  const live = useLive();
  const call = live.call;
  const clock = useCallClock(live.callActiveSince);
  if (!call || call.state === "idle" || (call.state === "ringing" && call.initiator !== "phone")) return null;
  const active = call.state === "active";
  const muted = live.mic === "call-muted";
  return (
    <section aria-label={t("call.region")} className={cx("border-t-2 px-4 py-2", active ? "border-success bg-success-bg" : "border-info bg-info-bg")} data-testid="call-bar">
      <div className="mx-auto max-w-5xl sm:flex sm:items-center sm:gap-3">
        <p className="font-semibold text-text sm:min-w-0 sm:flex-1">
          {active ? t("call.activeWith", { who: call.operatorName }) : t("call.callingShort")}
          {active && clock && (
            <span className="ml-2 font-mono text-sm text-muted">
              <span className="wol-sr-only">{t("call.duration")} </span>
              {clock}
            </span>
          )}
        </p>
        <div className={cx("mt-2 grid gap-2 sm:mt-0 sm:flex sm:justify-end [&_svg]:shrink-0", active ? "grid-cols-2" : "grid-cols-1")}>
          {active && live.soundBlocked && (
            <Button variant="primary" className="col-span-2" onClick={live.enableSound} icon={<Volume2 size={20} aria-hidden="true" />}>
              {t("call.enableSound")}
            </Button>
          )}
          {active && (
            <Button
              variant="secondary"
              aria-pressed={muted}
              disabled={live.mic === "ai" || live.mic === "call-denied" || live.mic === "call-starting"}
              onClick={() => live.setCallMuted(!muted)}
              icon={muted ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
              className="px-3 leading-tight"
            >
              {t("call.mute")}
            </Button>
          )}
          <Button variant="danger" onClick={live.endCall} icon={<PhoneOff size={20} aria-hidden="true" />} className="px-3">
            {active ? t("call.end") : t("call.cancel")}
          </Button>
        </div>
      </div>
    </section>
  );
}

const micKey: Record<string, MsgKey> = {
  off: "status.mic.off",
  ai: "status.mic.ai",
  call: "status.mic.call",
  "call-muted": "status.mic.callMuted",
  "call-starting": "status.mic.callStarting",
  "call-denied": "status.mic.callDenied",
};

/** Always-visible, screen-reader-discoverable privacy and connection indicators. */
export function StatusIndicators() {
  const { t } = useApp();
  const live = useLive();
  const st = live.stats;
  const state = st?.state ?? "idle";
  const conn =
    state === "reconnecting" && st?.maxAttempts
      ? t("status.conn.reconnecting", { n: st.attempt, max: st.maxAttempts })
      : t(`live.state.${state}` as MsgKey);
  const helper = live.call?.state === "active" ? capitalize(live.call.operatorName) : null;
  const dot = (on: boolean, warn?: boolean) => (
    <span aria-hidden="true" className={cx("inline-block h-3 w-3 shrink-0 rounded-full border-2", on ? (warn ? "border-warning bg-warning" : "border-danger bg-danger") : "border-border-strong")} />
  );
  return (
    <ul aria-label={t("home.status")} className="grid gap-1.5 rounded-lg border border-border bg-surface p-3 text-base" data-testid="status-indicators">
      <li className="flex items-center gap-2" data-testid="status-connection" data-state={state}>
        <span aria-hidden="true" className={cx("inline-block h-3 w-3 shrink-0 rounded-full", state === "live" ? "bg-success" : state === "error" ? "bg-danger" : state === "reconnecting" ? "bg-warning" : "bg-border-strong")} />
        <span className="text-text">
          <span className="font-semibold">{t("status.connection")}:</span> <span data-testid="stream-state" data-state={state}>{conn}</span>
          {state === "reconnecting" && st?.nextRetryMs != null && <span className="text-muted"> · {t("live.retryIn", { s: Math.ceil(st.nextRetryMs / 1000) })}</span>}
        </span>
      </li>
      <li className="flex items-center gap-2" data-testid="status-camera" data-on={live.cameraOn}>
        {dot(live.cameraOn)}
        <span className="text-text">
          <span className="font-semibold">{t("status.camera")}:</span> {live.cameraOn ? t("status.on") : t("status.off")}
        </span>
      </li>
      <li className="flex items-center gap-2" data-testid="status-mic" data-mic={live.mic}>
        {dot(live.mic !== "off" && live.mic !== "call-denied", live.mic === "call-muted")}
        <span className="text-text">
          <span className="font-semibold">{t("status.mic")}:</span> {t(micKey[live.mic] ?? "status.mic.off")}
        </span>
      </li>
      {helper && (
        <li className="flex items-center gap-2" data-testid="status-helper">
          {dot(true)}
          <span className="text-text">
            <span className="font-semibold">{t("status.helper")}:</span> {t("status.helperTalking", { name: helper })}
          </span>
        </li>
      )}
    </ul>
  );
}
