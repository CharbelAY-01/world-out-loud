/**
 * Main assistance screen, designed to be used without seeing it. Reading / swipe order:
 *   heading -> status (connection, camera, microphone, helper) -> [error + recovery] -> Ask AI (tap to start,
 *   tap to stop) -> phase -> [transcript review] -> [answer] -> Speak to a person -> Repeat last answer ->
 *   Pause / Stop assistance -> "Type a question instead" disclosure -> "More options" disclosure.
 * Calls (incoming dialog, End call, Mute my microphone) are global (LiveContext / header call bar) so they work
 * from any screen.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { Mic, Pause, Phone, PhoneOff, Play, RotateCcw, Send, Square, VideoOff, Volume2, VolumeX, X, Megaphone } from "lucide-react";
import { ApiError } from "@wol/shared-types";
import { Alert, Button, LiveRegion, Spinner, cx } from "@wol/ui";
import { Screen } from "../components/Screen";
import { AnswerCard } from "../components/AnswerCard";
import { ConfirmDialog, ToggleRow } from "../components/controls";
import { StatusIndicators } from "../components/CallUi";
import { useApp } from "../state/AppContext";
import { useLive, type LiveErrorKind } from "../state/LiveContext";
import { useAsk } from "../lib/useAsk";
import { BUSY_PHASES } from "../lib/askMachine";
import type { StreamState } from "../lib/streamer";
import type { MsgKey } from "../i18n/strings";

function CameraPreview({ media, state }: { media: MediaStream | null; state: StreamState }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { t } = useApp();
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== media) v.srcObject = media;
    if (media) void v.play?.()?.catch(() => undefined);
  }, [media]);
  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-[#0a1422]">
      <video
        ref={ref}
        muted
        playsInline
        autoPlay
        aria-label={t("live.preview")}
        className={cx("block aspect-video max-h-[30vh] w-full object-cover landscape:max-h-[48vh]", !media && "invisible")}
      />
      {!media && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[#a3b1c6]">
          {state === "starting" ? <Spinner label="" /> : <VideoOff size={32} aria-hidden="true" />}
          <span className="text-sm font-semibold">{state === "starting" ? t("live.state.starting") : t("live.previewOff")}</span>
        </div>
      )}
    </div>
  );
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="font-mono font-semibold text-text">{value}</dd>
    </div>
  );
}

const disclosure =
  "group rounded-lg border border-border bg-surface [&_summary::-webkit-details-marker]:hidden";
const summaryCls =
  "flex min-h-target cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 text-lg font-semibold text-text focus-visible:shadow-focus outline-none";

export function LiveScreen() {
  const { t, api, sessionId, setSessionId, prefs, setPrefs, speech } = useApp();
  const live = useLive();
  const { stats, media, lastNotice, rtc, transport, call } = live;
  const nav = useNavigate();
  const loc = useLocation();
  const ask = useAsk(sessionId);
  const { state: askState } = ask;
  const [text, setText] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopErr, setStopErr] = useState<string | null>(null);
  const autostarted = useRef(false);

  // the user pressed "Start assistance" on Home: start the camera once (never automatically on reload)
  useEffect(() => {
    const st = loc.state as { autostart?: boolean } | null;
    if (st?.autostart && sessionId && !autostarted.current) {
      autostarted.current = true;
      nav(".", { replace: true, state: null });
      void live.start(sessionId);
    }
  }, [loc.state, sessionId, live, nav]);

  if (!sessionId) {
    return (
      <Screen title={t("live.title")}>
        <Alert tone="info" title={t("live.noSession")} action={<Button onClick={() => nav("/home")}>{t("live.goHome")}</Button>} />
      </Screen>
    );
  }

  const sstate: StreamState = stats?.state ?? "idle";
  const running = ["starting", "connecting", "live", "reconnecting"].includes(sstate);
  const kept = stats?.analysis?.kept ?? 0;
  const skipped = stats?.analysis ? Object.values(stats.analysis.rejected ?? {}).reduce((a, b) => a + b, 0) : 0;
  const err: LiveErrorKind | null = sstate === "error" ? (stats?.error ?? null) : null;
  // WebRTC announces connect / reconnect / failure itself (LiveContext); the fallback streamer uses these
  const streamAnnouncement =
    transport === "fallback"
      ? sstate === "live"
        ? t("live.announce.live")
        : sstate === "reconnecting"
          ? t("live.announce.reconnecting")
          : sstate === "error"
            ? t("live.announce.error")
            : ""
      : "";

  const phase = askState.phase;
  const listening = phase === "listening";
  const busy = BUSY_PHASES.includes(phase);
  const phaseText =
    phase === "error" && askState.error
      ? t(`ask.err.${askState.error}` as MsgKey, { detail: askState.errorDetail ?? "" })
      : t(`ask.phase.${phase}` as MsgKey);
  const speechNote =
    ask.speechSupport === "no-tts"
      ? t("answer.noVoice")
      : ask.speechSupport === "no-voice"
        ? t("answer.noVoiceLang", { lang: prefs.lang === "fr" ? "française" : "English" })
        : null;
  // the live region reads the answer only when the app does NOT speak it (no double announcement)
  const ttsSpeaksAnswers = prefs.speakAnswers && ask.speechSupport === "ok";
  const answerAnnouncement = askState.answer && phase === "done" && !ttsSpeaksAnswers ? askState.answer.text : "";
  const sessionGone = err === "session-ended" || err === "session-missing";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask.submitText(text, "text");
    setText("");
  };

  const repeatAnswer = () => {
    const a = askState.answer;
    if (!a) return;
    if (ask.speechSupport === "ok") ask.replay();
    else live.announce(a.text, { speak: false });
  };

  const pause = () => {
    ask.cancel();
    speech.stop();
    live.stop();
    live.announce(t("live.paused"), { speak: true });
  };

  const doStop = async () => {
    setStopping(true);
    setStopErr(null);
    live.stop();
    ask.cancel();
    speech.stop();
    const sid = sessionId;
    try {
      await api.endSession(sid);
    } catch (e) {
      // the camera is already off; the server marks the stream interrupted on its own if this fails
      if (!(e instanceof ApiError && e.status === 404)) setStopErr(e instanceof ApiError ? e.detail : String(e));
    }
    setStopping(false);
    setConfirmStop(false);
    setSessionId(null);
    nav("/ended", { state: { sessionId: sid } });
  };

  const callState = call?.state ?? "idle";
  const canCall = transport === "webrtc" && sstate === "live" && rtc?.signaling === "open";
  const m = rtc?.measured;
  const na = t("live.stats.na");

  return (
    <Screen title={t("live.title")} wide>
      <LiveRegion message={streamAnnouncement} assertive={sstate === "error"} />
      <LiveRegion message={phase === "idle" ? "" : phaseText} assertive={phase === "error"} />
      <LiveRegion message={answerAnnouncement} />
      <div className="grid grid-cols-1 gap-4 landscape:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* ---------------------------------------------------------------- status column */}
        <div className="space-y-3 self-start landscape:sticky landscape:top-16 short:top-12">
          <StatusIndicators />
          <p className="text-sm text-muted">
            <span className="font-semibold text-text" data-testid="frames-kept">
              {t("live.framesKept", { n: kept })}
            </span>
            {skipped > 0 && <span> · {t("live.framesSkipped", { n: skipped })}</span>}
            {stats?.wakeLock && <span> · {t("live.wakeLock")}</span>}
          </p>
          {err && (
            <Alert
              tone="danger"
              title={t(`live.err.${err}` as MsgKey)}
              action={
                sessionGone ? (
                  <Button
                    onClick={() => {
                      setSessionId(null);
                      nav("/home");
                    }}
                  >
                    {t("live.goHome")}
                  </Button>
                ) : err === "auth" ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => void live.start(sessionId)}>{t("common.retry")}</Button>
                    {(err === "denied" || err === "insecure") && (
                      <Link to="/permissions" className="inline-flex min-h-target items-center rounded-md px-4 font-semibold text-text underline">
                        {t("live.fixPermissions")}
                      </Link>
                    )}
                  </div>
                )
              }
            />
          )}
          {!running && !sessionGone && (
            <Button
              size="xl"
              variant="primary"
              className="min-h-[96px] w-full rounded-lg text-2xl"
              onClick={() => void live.start(sessionId)}
              icon={<Play size={28} aria-hidden="true" fill="currentColor" />}
            >
              {sstate === "idle" ? t("live.startCamera") : t("live.resumeCamera")}
            </Button>
          )}
          {sstate === "reconnecting" && (
            <Button size="lg" variant="secondary" className="w-full" onClick={live.retryNow}>
              {t("common.retry")}
            </Button>
          )}
          {prefs.showPreview && <CameraPreview media={media} state={sstate} />}
          {lastNotice && prefs.proactive && (
            <div className="flex items-start gap-3 rounded-md border border-info bg-info-bg p-3" role="status">
              <Megaphone size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-info" />
              <p className="text-base text-text">
                <span className="font-semibold">{t("notice.label")}: </span>
                {lastNotice.text}
              </p>
            </div>
          )}
        </div>

        {/* ---------------------------------------------------------------- actions column */}
        <div className="space-y-4">
          <div>
            <Button
              size="xl"
              variant={listening ? "danger" : "accent"}
              className={cx("min-h-[104px] w-full rounded-lg text-2xl shadow-2", listening && "ring-4 ring-danger/40")}
              aria-pressed={listening}
              aria-describedby="ask-hint"
              disabled={busy || sessionGone}
              onClick={ask.toggleListening}
              icon={listening ? <Square size={28} aria-hidden="true" fill="currentColor" /> : <Mic size={30} aria-hidden="true" />}
            >
              {listening ? t("ask.buttonStop") : t("ask.button")}
            </Button>
            <p id="ask-hint" className="mt-2 text-center text-sm text-muted">
              {t("ask.hint")}
            </p>
          </div>

          <div
            className={cx(
              "flex min-h-target items-center gap-3 rounded-md border px-4 py-2",
              phase === "error" ? "border-danger bg-danger-bg" : busy || listening ? "border-info bg-info-bg" : "border-border bg-surface",
            )}
            data-testid="ask-phase"
            data-phase={phase}
          >
            {busy && <Spinner label="" />}
            {listening && <span aria-hidden="true" className="inline-block h-3 w-3 rounded-full bg-danger" style={{ animation: "wol-pulse 1.2s ease-in-out infinite" }} />}
            <p className={cx("flex-1 font-semibold", phase === "error" ? "text-danger" : "text-text")}>{phaseText}</p>
            {(busy || listening) && (
              <Button variant="ghost" onClick={ask.cancel} icon={<X size={18} aria-hidden="true" />}>
                {t("ask.cancel")}
              </Button>
            )}
          </div>

          {phase === "review" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                ask.submitText(askState.transcript, "voice");
              }}
              className="space-y-2"
            >
              <label htmlFor="transcript" className="block font-semibold text-text">
                {t("ask.transcriptLabel")}
              </label>
              <textarea
                id="transcript"
                value={askState.transcript}
                onChange={(e) => ask.dispatch({ type: "EDIT", text: e.target.value })}
                rows={2}
                className="block w-full rounded-md border-2 border-border-strong bg-surface p-3 text-lg text-text"
              />
              <div className="flex gap-2">
                <Button type="submit" size="lg" variant="primary" className="flex-1" icon={<Send size={20} aria-hidden="true" />}>
                  {t("ask.send")}
                </Button>
                <Button type="button" size="lg" variant="secondary" onClick={ask.cancel}>
                  {t("common.cancel")}
                </Button>
              </div>
            </form>
          )}

          {askState.answer && (
            <AnswerCard
              answer={askState.answer}
              speaking={phase === "speaking"}
              speechNote={speechNote}
              onReplay={ask.speechSupport === "ok" ? ask.replay : undefined}
              onStop={ask.stopSpeaking}
            />
          )}

          <div className="grid grid-cols-1 items-start gap-3 min-[420px]:grid-cols-2">
            <div>
              {callState === "idle" && (
                <>
                  <Button
                    size="lg"
                    variant="secondary"
                    className="min-h-[64px] w-full"
                    disabled={!canCall}
                    aria-describedby="call-hint"
                    onClick={live.requestCall}
                    icon={<Phone size={22} aria-hidden="true" />}
                  >
                    {t("call.speak")}
                  </Button>
                  <p id="call-hint" className="mt-1.5 text-sm text-muted">
                    {transport === "fallback" ? t("call.unavailable") : t("call.speakHint")}
                  </p>
                </>
              )}
              {callState === "ringing" && call?.initiator === "phone" && (
                <Button size="lg" variant="secondary" className="min-h-[64px] w-full" onClick={live.endCall} icon={<PhoneOff size={22} aria-hidden="true" />}>
                  {t("call.cancel")}
                </Button>
              )}
            </div>
            <Button
              size="lg"
              variant="secondary"
              className="min-h-[64px] w-full"
              disabled={!askState.answer}
              onClick={repeatAnswer}
              icon={<RotateCcw size={22} aria-hidden="true" />}
            >
              {t("live.repeatAnswer")}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            {running && (
              <Button size="lg" variant="secondary" className="min-h-[64px] w-full" onClick={pause} icon={<Pause size={22} aria-hidden="true" />}>
                {t("live.pause")}
              </Button>
            )}
            <Button size="lg" variant="danger" className={cx("min-h-[64px] w-full", !running && "min-[420px]:col-span-2")} onClick={() => setConfirmStop(true)} icon={<Square size={20} aria-hidden="true" />}>
              {t("live.stop")}
            </Button>
          </div>
          {stopErr && <Alert tone="warning" title={stopErr} />}
          <p className="text-sm text-muted">{t("live.screenOn")}</p>

          <details className={disclosure}>
            <summary className={summaryCls}>
              {t("live.typeQuestion")}
              <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-180 motion-reduce:transition-none">
                ▾
              </span>
            </summary>
            <form onSubmit={submit} className="border-t border-border p-4">
              <label htmlFor="q-text" className="block font-semibold text-text">
                {t("ask.textLabel")}
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  id="q-text"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={t("ask.textPlaceholder")}
                  maxLength={500}
                  enterKeyHint="send"
                  autoComplete="off"
                  className="min-h-target min-w-0 flex-1 rounded-md border-2 border-border-strong bg-surface px-3 text-lg text-text placeholder:text-muted"
                />
                <Button type="submit" size="md" variant="primary" disabled={busy || listening || sessionGone} aria-label={t("ask.send")} icon={<Send size={20} aria-hidden="true" />}>
                  <span className="hidden min-[380px]:inline">{t("ask.send")}</span>
                </Button>
              </div>
            </form>
          </details>

          <details className={disclosure}>
            <summary className={summaryCls}>
              {t("live.more")}
              <span aria-hidden="true" className="text-muted transition-transform group-open:rotate-180 motion-reduce:transition-none">
                ▾
              </span>
            </summary>
            <div className="space-y-4 border-t border-border p-4">
              <Button
                variant="secondary"
                className="w-full"
                disabled={!live.lastAnnouncement}
                onClick={live.repeatAnnouncement}
                icon={<Megaphone size={18} aria-hidden="true" />}
              >
                {t("live.repeatAnnouncement")}
              </Button>
              <div className="divide-y divide-border">
                <ToggleRow
                  label={t("live.showPreview")}
                  hint={t("live.showPreviewHint")}
                  pressed={prefs.showPreview}
                  onChange={(v) => setPrefs({ showPreview: v })}
                  onText={t("common.on")}
                  offText={t("common.off")}
                />
                <ToggleRow
                  label={t("notice.toggle")}
                  hint={t("notice.toggleHint")}
                  pressed={prefs.proactive}
                  onChange={(v) => setPrefs({ proactive: v })}
                  onText={t("common.on")}
                  offText={t("common.off")}
                />
                {prefs.proactive && (
                  <div className="py-2">
                    <Button
                      variant="ghost"
                      aria-pressed={prefs.noticesMuted}
                      onClick={() => setPrefs({ noticesMuted: !prefs.noticesMuted })}
                      icon={prefs.noticesMuted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
                    >
                      {t("notice.mute")}
                    </Button>
                  </div>
                )}
              </div>
              <section aria-labelledby="stats-h">
                <h2 id="stats-h" className="text-base font-semibold text-text">
                  {t("live.stats")}
                </h2>
                <p className="mt-1 text-sm text-muted" data-testid="transport" data-transport={transport}>
                  {transport === "webrtc" ? t("live.transport.webrtc") : t("live.transport.fallback")}
                </p>
                {transport === "webrtc" && (
                  <>
                    <dl className="mt-2 divide-y divide-border" data-testid="rtc-stats">
                      <StatRow label={t("live.stats.fps")} value={m?.fps != null ? String(m.fps) : na} />
                      <StatRow label={t("live.stats.kbps")} value={m?.kbps != null ? `${m.kbps} kbit/s` : na} />
                      <StatRow label={t("live.stats.rtt")} value={m?.rttMs != null ? `${m.rttMs} ms` : na} />
                      <StatRow label={t("live.stats.resolution")} value={m?.width && m?.height ? `${m.width}×${m.height}` : na} />
                      <StatRow label={t("live.stats.sampled")} value={live.serverFramesSampled != null ? String(live.serverFramesSampled) : na} />
                    </dl>
                    <p className="mt-2 text-xs text-muted">{t("live.stats.note")}</p>
                  </>
                )}
              </section>
              <nav aria-label={t("live.links")} className="flex flex-wrap gap-x-4 gap-y-1">
                <Link to="/settings" className="inline-flex min-h-target items-center font-semibold text-text underline">
                  {t("nav.settings")}
                </Link>
                <Link to="/history" className="inline-flex min-h-target items-center font-semibold text-text underline">
                  {t("nav.history")}
                </Link>
                <Link to="/privacy" className="inline-flex min-h-target items-center font-semibold text-text underline">
                  {t("nav.privacy")}
                </Link>
              </nav>
            </div>
          </details>
        </div>
      </div>
      <ConfirmDialog
        open={confirmStop}
        title={t("live.stop")}
        confirmLabel={t("live.stop")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void doStop()}
        onCancel={() => setConfirmStop(false)}
        danger
        busy={stopping}
      >
        {t("live.stopConfirm")}
      </ConfirmDialog>
    </Screen>
  );
}
