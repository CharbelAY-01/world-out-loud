import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, EyeOff, MicOff, Trash2, Unlink } from "lucide-react";
import { ApiError, type DeletionOut, type SessionOut } from "@wol/shared-types";
import { Alert, Badge, Button, Card, Skeleton, formatTime, type Tone } from "@wol/ui";
import { Screen, Section } from "../components/Screen";
import { ConfirmDialog } from "../components/controls";
import { useApp } from "../state/AppContext";
import { useLive } from "../state/LiveContext";
import type { MsgKey } from "../i18n/strings";

const statusTone: Record<string, Tone> = { live: "success", interrupted: "warning", created: "info", ended: "neutral" };

/** Shared "Erase my session" flow (confirmation + deletion counts). Used here and on the Session-ended screen. */
export function useErase() {
  const { api, sessionId, setSessionId, t } = useApp();
  const live = useLive();
  const qc = useQueryClient();
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    try {
      if (target === sessionId) live.stop();
      const r: DeletionOut = await api.eraseSession(target);
      if (target === sessionId) setSessionId(null);
      setResult({ ok: true, text: t("privacy.erased", { frames: r.frames, vectors: r.vectors, files: r.files, queries: r.queries }) });
      void qc.invalidateQueries({ queryKey: ["my-sessions"] });
      void qc.invalidateQueries({ queryKey: ["history"] });
    } catch (e) {
      setResult({ ok: false, text: t("privacy.eraseFailed", { detail: e instanceof ApiError ? e.detail : String(e) }) });
    } finally {
      setBusy(false);
      setTarget(null);
    }
  };
  const dialog = (
    <ConfirmDialog
      open={target !== null}
      title={t("privacy.eraseConfirmTitle")}
      confirmLabel={t("privacy.eraseYes")}
      cancelLabel={t("common.cancel")}
      onConfirm={() => void confirm()}
      onCancel={() => setTarget(null)}
      danger
      busy={busy}
    >
      {t("privacy.eraseConfirm")}
    </ConfirmDialog>
  );
  const resultAlert = result && (
    <Alert tone={result.ok ? "success" : "danger"} title={result.text} className="mb-4" />
  );
  return { ask: setTarget, dialog, resultAlert, result };
}

function SessionRow({ s, onErase }: { s: SessionOut; onErase: () => void }) {
  const { t, prefs, sessionId } = useApp();
  const when = new Intl.DateTimeFormat(prefs.lang === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "short" }).format(new Date(s.started_at));
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="font-semibold text-text">
          {when}, {formatTime(s.started_at, prefs.lang)}
          {s.id === sessionId && <span className="ml-2 text-sm font-normal text-muted">({t("home.lastSession")})</span>}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-muted">
          <Badge tone={statusTone[s.status] ?? "neutral"}>{t(`session.status.${s.status}` as MsgKey)}</Badge>
          <span>{t("session.frames", { n: s.frame_count })}</span>·<span>{t("session.questions", { n: s.question_count })}</span>
        </p>
      </div>
      <Button variant="danger" onClick={onErase} icon={<Trash2 size={18} aria-hidden="true" />} aria-label={`${t("privacy.eraseThis")}: ${when} ${formatTime(s.started_at, prefs.lang)}`}>
        {t("privacy.eraseThis")}
      </Button>
    </li>
  );
}

export function PrivacyScreen() {
  const { t, api, prefs, consentAt, setAuth, sessionId } = useApp();
  const live = useLive();
  const nav = useNavigate();
  const erase = useErase();
  const [unpairOpen, setUnpairOpen] = useState(false);
  const retention = useQuery({ queryKey: ["retention"], queryFn: api.retention, retry: 1 });
  const sessions = useQuery({ queryKey: ["my-sessions"], queryFn: () => api.sessions(50) });
  const mine = sessions.data ?? [];
  const current = mine.find((s) => s.id === sessionId) ?? mine[0];

  return (
    <Screen title={t("privacy.title")}>
      {erase.resultAlert}
      <Card className="divide-y divide-border">
        <p className="flex items-start gap-3 p-4 text-base text-text">
          <Clock size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-accent-text" />
          {retention.data ? t("privacy.retention", { h: retention.data.retention_hours }) : retention.isError ? t("privacy.retentionUnknown") : t("common.loading")}
        </p>
        <p className="flex items-start gap-3 p-4 text-base text-text">
          <EyeOff size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-accent-text" />
          {t("privacy.noFaces")}
        </p>
        <p className="flex items-start gap-3 p-4 text-base text-text">
          <MicOff size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-accent-text" />
          {t("privacy.noAudio")}
        </p>
      </Card>

      <Button
        size="xl"
        variant="danger"
        className="mt-6 w-full"
        disabled={!current}
        onClick={() => current && erase.ask(current.id)}
        icon={<Trash2 size={24} aria-hidden="true" />}
      >
        {t("privacy.erase")}
      </Button>

      <Section title={t("privacy.sessions")} className="mt-8">
        <Card className="px-4">
          {sessions.isLoading && <Skeleton className="my-4 h-14" />}
          {sessions.isError && <Alert tone="danger" title={t("history.error")} className="my-4" />}
          {sessions.data && !mine.length && <p className="py-4 text-muted">{t("privacy.noSessions")}</p>}
          {mine.length > 0 && (
            <ul className="divide-y divide-border">
              {mine.map((s) => (
                <SessionRow key={s.id} s={s} onErase={() => erase.ask(s.id)} />
              ))}
            </ul>
          )}
        </Card>
      </Section>

      <Section title={t("consent.title")} className="mt-8">
        <Card className="space-y-3 p-4">
          {consentAt && (
            <p className="text-sm text-muted">
              {t("privacy.consent", { date: new Intl.DateTimeFormat(prefs.lang === "fr" ? "fr-FR" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(consentAt)) })}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => nav("/consent")}>
              {t("privacy.reviewTerms")}
            </Button>
            <Button variant="secondary" onClick={() => setUnpairOpen(true)} icon={<Unlink size={18} aria-hidden="true" />}>
              {t("privacy.unpair")}
            </Button>
          </div>
        </Card>
      </Section>
      {erase.dialog}
      <ConfirmDialog
        open={unpairOpen}
        title={t("privacy.unpairConfirmTitle")}
        confirmLabel={t("privacy.unpairYes")}
        cancelLabel={t("common.cancel")}
        onConfirm={async () => {
          live.stop();
          // revoke the token on the server too; unpair locally even if the server is unreachable
          await api.unpairSelf().catch(() => undefined);
          setAuth(null, null);
          setUnpairOpen(false);
          nav("/pair");
        }}
        onCancel={() => setUnpairOpen(false)}
        danger
      >
        {t("privacy.unpairConfirm")}
      </ConfirmDialog>
    </Screen>
  );
}
