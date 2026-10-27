import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { Mic, Send, Square, Video, VideoOff, Volume2, VolumeX, X, Megaphone } from "lucide-react";
import { ApiError } from "@wol/shared-types";
import { Alert, Badge, Button, LiveRegion, Spinner, cx, type Tone } from "@wol/ui";
import { Screen } from "../components/Screen";
import { AnswerCard } from "../components/AnswerCard";
import { ConfirmDialog, ToggleRow } from "../components/controls";
import { useApp } from "../state/AppContext";
import { useLive } from "../state/LiveContext";
import { useAsk } from "../lib/useAsk";
import { BUSY_PHASES } from "../lib/askMachine";
import type { StreamState } from "../lib/streamer";
import type { MsgKey } from "../i18n/strings";

const stateTone: Record<StreamState, Tone> = {
  idle: "neutral",
  starting: "info",
  connecting: "info",
  live: "success",
  reconnecting: "warning",
  stopped: "neutral",
  error: "danger",
};

function CameraPreview({ media, state }: { media: MediaStream | null; state: StreamState }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { t } = useApp();
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== media) v.srcObject = media;
    if (media) void v.play().catch(() => undefined);
  }, [media]);
  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-[#0a1422]">
      <video
        ref={ref}
        muted
        playsInline
        autoPlay
        aria-label={t("live.preview")}
        className={cx("block aspect-video max-h-[34vh] w-full object-cover landscape:max-h-[56vh]", !media && "invisible")}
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

export function LiveScreen() {
  const { t, api, sessionId, setSessionId, prefs, setPrefs, speech } = useApp();
  const live = useLive();
  const { stats, media, lastNotice } = live;
  const nav = useNavigate();
  const loc = useLocation();
  const ask = useAsk(sessionId);
  const { state: askState } = ask;
  const [text, setText] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopErr, setStopErr] = useState<string | null>(null);
  const autostarted = useRef(false);

  // the user pressed "Start session" on Home: start the camera once (never automatically on reload)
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
  const streamAnnouncement =
    sstate === "live" ? t("live.announce.live") : sstate === "reconnecting" ? t("live.announce.reconnecting") : sstate === "error" ? t("live.announce.error") : "";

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
  // when the answer cannot be spoken, the live region reads it instead
  const answerAnnouncement = askState.answer && phase === "done" && ask.speechSupport !== "ok" ? askState.answer.text : "";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask.submitText(text, "text");
    setText("");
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

  const sessionGone = stats?.error === "session-ended" || stats?.error === "session-missing";

  return (
    <Screen title={t("live.title")} wide>
      <LiveRegion message={streamAnnouncement} assertive={sstate === "error"} />
      <LiveRegion message={phase === "idle" ? "" : phaseText} assertive={phase === "error"} />
      <LiveRegion message={answerAnnouncement} />
      <div className="grid grid-cols-1 gap-4 landscape:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* ---------------------------------------------------------------- stream column (sticky beside the answer in landscape) */}
        <div className="space-y-3 self-start landscape:sticky landscape:top-16 short:top-12">
          <div className="flex flex-wrap items-center gap-2" aria-label={t("home.status")} role="group">
            <Badge tone={stateTone[sstate]} dot pulse={sstate === "live"} className="text-sm">
              <span data-testid="stream-state" data-state={sstate}>
                {t(`live.state.${sstate}` as MsgKey)}
              </span>
            </Badge>
            {stats?.nextRetryMs != null && sstate === "reconnecting" && (
              <span className="text-sm text-muted">{t("live.retryIn", { s: Math.ceil(stats.nextRetryMs / 1000) })}</span>
            )}
            <span className="text-sm font-semibold text-text" data-testid="frames-kept">
              {t("live.framesKept", { n: kept })}
            </span>
            {skipped > 0 && <span className="text-sm text-muted">· {t("live.framesSkipped", { n: skipped })}</span>}
            {stats?.wakeLock && <span className="text-sm text-muted">· {t("live.wakeLock")}</span>}
          </div>
          <CameraPreview media={media} state={sstate} />
          {sstate === "error" && stats?.error && (
            <Alert
              tone="danger"
              title={t(`live.err.${stats.error}` as MsgKey)}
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
                ) : stats.error === "auth" ? null : (
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => void live.start(sessionId)}>{t("common.retry")}</Button>
                    {(stats.error === "denied" || stats.error === "insecure") && (
                      <Link to="/permissions" className="inline-flex min-h-target items-center rounded-md px-4 font-semibold text-text underline">
                        {t("live.fixPermissions")}
                      </Link>
                    )}
                  </div>
                )
              }
            />
          )}
          <div className="flex flex-wrap gap-2">
            {!running && !sessionGone && (
              <Button size="lg" variant="primary" className="flex-1" onClick={() => void live.start(sessionId)} icon={<Video size={22} aria-hidden="true" />}>
                {sstate === "idle" ? t("live.startCamera") : t("live.resumeCamera")}
              </Button>
            )}
            {sstate === "reconnecting" && (
              <Button size="lg" variant="secondary" className="flex-1" onClick={live.retryNow}>
                {t("common.retry")}
              </Button>
            )}
          </div>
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

        {/* ---------------------------------------------------------------- ask column */}
        <div className="space-y-4">
          <div>
            <Button
              size="xl"
              variant={listening ? "danger" : "accent"}
              className={cx("min-h-[96px] w-full rounded-lg text-2xl shadow-2", listening && "ring-4 ring-danger/40")}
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

          <form onSubmit={submit} className="rounded-lg border border-border bg-surface p-4">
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

          <div className="rounded-lg border border-border bg-surface px-4 py-1">
            <ToggleRow
              label={t("notice.toggle")}
              hint={t("notice.toggleHint")}
              pressed={prefs.proactive}
              onChange={(v) => setPrefs({ proactive: v })}
              onText={t("common.on")}
              offText={t("common.off")}
            />
            {prefs.proactive && (
              <div className="border-t border-border py-2">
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

          <Button size="lg" variant="danger" className="w-full" onClick={() => setConfirmStop(true)} icon={<Square size={20} aria-hidden="true" />}>
            {t("live.stop")}
          </Button>
          {stopErr && <Alert tone="warning" title={stopErr} />}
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
