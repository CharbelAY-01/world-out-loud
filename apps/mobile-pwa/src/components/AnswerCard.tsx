import { useState } from "react";
import { HelpCircle, Pause, Play, RotateCcw, Square, ThumbsDown, ThumbsUp, CircleCheck, Ban } from "lucide-react";
import type { AnswerOut } from "@wol/shared-types";
import { Badge, Button, cx, formatAgo } from "@wol/ui";
import { useApp } from "../state/AppContext";
import type { MsgKey } from "../i18n/strings";

/** Pick a harmless rescan tip from the server's abstention reasons (never technical detail). */
export function tipFor(a: Pick<AnswerOut, "abstained" | "mode" | "reasons">): MsgKey | null {
  if (!a.abstained || a.mode === "refusal") return null;
  const r = a.reasons.join(" ");
  if (/no_ocr_text|low_ocr_confidence/.test(r)) return "answer.tip.closer";
  if (/dark/.test(r)) return "answer.tip.light";
  if (/no_current_view|stale_view|nothing_detected|object_not_detected|no_frames_in_window|empty_memory/.test(r)) return "answer.tip.rescan";
  return "answer.tip.general";
}

export type AnswerKind = "grounded" | "uncertain" | "refusal";
export function kindOf(a: Pick<AnswerOut, "abstained" | "mode">): AnswerKind {
  if (a.mode === "refusal") return "refusal";
  return a.abstained ? "uncertain" : "grounded";
}

export function AnswerCard({
  answer,
  speaking,
  speechNote,
  onReplay,
  onStop,
  compact,
}: {
  answer: AnswerOut;
  speaking: boolean;
  /** shown when the answer cannot be spoken on this device */
  speechNote?: string | null;
  onReplay?: () => void;
  onStop?: () => void;
  compact?: boolean;
}) {
  const { t, api, prefs, speech } = useApp();
  const [paused, setPaused] = useState(false);
  const [rated, setRated] = useState<number | null>(answer.feedback);
  const kind = kindOf(answer);
  const tip = tipFor(answer);
  const rate = async (r: 1 | -1) => {
    setRated(r);
    try {
      await api.feedback(answer.id, r);
    } catch {
      setRated(null);
    }
  };
  const badge =
    kind === "grounded" ? (
      <Badge tone="success">
        <CircleCheck size={14} aria-hidden="true" /> {t("answer.grounded")}
      </Badge>
    ) : kind === "uncertain" ? (
      <Badge tone="warning">
        <HelpCircle size={14} aria-hidden="true" /> {t("answer.uncertain")}
      </Badge>
    ) : (
      <Badge tone="neutral">
        <Ban size={14} aria-hidden="true" /> {t("answer.refusal")}
      </Badge>
    );
  return (
    <article
      aria-labelledby={`ans-${answer.id}`}
      lang={answer.language}
      className={cx(
        "rounded-lg border bg-surface shadow-1",
        kind === "uncertain" ? "border-l-[6px] border-warning" : kind === "refusal" ? "border-l-[6px] border-border-strong" : "border-l-[6px] border-success",
        compact ? "p-4" : "p-5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`ans-${answer.id}`} className="text-sm font-semibold uppercase tracking-wider text-muted">
          {t("answer.title")}
        </h2>
        {badge}
      </div>
      <p className="mt-1 text-sm text-muted">
        <span className="font-semibold">{t("ask.youAsked")}:</span> “{answer.question}” · <time dateTime={answer.created_at}>{formatAgo(answer.created_at, prefs.lang)}</time>
      </p>
      <p className={cx("mt-3 font-semibold leading-snug text-text", compact ? "text-lg" : "text-2xl")}>{answer.text}</p>
      {tip && (
        <p className="mt-3 rounded-md bg-warning-bg p-3 text-base text-text">
          <span className="font-semibold">{t("answer.suggestion")}: </span>
          {t(tip)}
        </p>
      )}
      {speechNote && <p className="mt-3 text-sm text-muted">{speechNote}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        {onReplay && (
          <Button variant="secondary" onClick={onReplay} icon={<RotateCcw size={18} aria-hidden="true" />}>
            {t("answer.replay")}
          </Button>
        )}
        {speaking && speech.available && (
          <>
            <Button
              variant="secondary"
              aria-pressed={paused}
              onClick={() => {
                if (paused) speech.resume();
                else speech.pause();
                setPaused(!paused);
              }}
              icon={paused ? <Play size={18} aria-hidden="true" /> : <Pause size={18} aria-hidden="true" />}
            >
              {paused ? t("answer.resume") : t("answer.pause")}
            </Button>
            {onStop && (
              <Button
                variant="secondary"
                onClick={() => {
                  setPaused(false);
                  onStop();
                }}
                icon={<Square size={18} aria-hidden="true" />}
              >
                {t("answer.stop")}
              </Button>
            )}
          </>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <Button variant="ghost" aria-pressed={rated === 1} onClick={() => rate(1)} icon={<ThumbsUp size={18} aria-hidden="true" />} className={cx(rated === 1 && "bg-success-bg text-success")}>
          {t("answer.helpful")}
        </Button>
        <Button variant="ghost" aria-pressed={rated === -1} onClick={() => rate(-1)} icon={<ThumbsDown size={18} aria-hidden="true" />} className={cx(rated === -1 && "bg-danger-bg text-danger")}>
          {t("answer.notHelpful")}
        </Button>
        {rated !== null && (
          <span role="status" className="text-sm text-muted">
            {t("answer.thanks")}
          </span>
        )}
      </div>
    </article>
  );
}
