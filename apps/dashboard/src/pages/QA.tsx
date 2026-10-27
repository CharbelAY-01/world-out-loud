import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AnswerOut, Language } from "@wol/shared-types";
import { Alert, Badge, EmptyState } from "@wol/ui";
import { Keyboard, MessagesSquare, Mic, Send, ThumbsDown, ThumbsUp } from "lucide-react";
import { useId, useState } from "react";
import { useOpenFrame } from "../components/FrameDrawer";
import { Btn, ErrorState, Field, ModeBadge, PageHeader, Panel, SkeletonRows, Thumb } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { useEvents } from "../lib/events";
import { fmtDateTime, fmtMs, fmtPct, fmtTime, humanize } from "../lib/format";
import { useDocumentTitle, useSessions } from "../lib/hooks";

const REASON_TEXT: Record<string, string> = {
  no_evidence: "No stored frame supported an answer",
  weak_evidence: "Evidence was too weak",
  stale_evidence: "The only evidence was old",
  blurry: "The evidence frame was blurry",
  dark: "The evidence frame was dark",
  identity_request: "Asked to identify a person (never done)",
  safety_judgement: "Asked for a safety judgement (never given)",
  emotion: "Asked to infer emotion (never done)",
};
export function reasonText(r: string): string {
  if (REASON_TEXT[r]) return REASON_TEXT[r];
  const [k, v] = r.split(":");
  if (v && k) return `${humanize(k)}: ${humanize(v)}`;
  return humanize(r);
}

export function AnswerItem({ a }: { a: AnswerOut }) {
  const qc = useQueryClient();
  const open = useOpenFrame();
  const [rating, setRating] = useState<number | null>(a.feedback);
  const fb = useMutation({
    mutationFn: (r: -1 | 1) => api.feedback(a.id, r),
    onSuccess: (_d, r) => {
      setRating(r);
      void qc.invalidateQueries({ queryKey: ["metrics"] });
    },
  });
  const transcriptDiffers = a.transcript_original && a.transcript_original.trim() !== a.question.trim();
  const timingEntries = Object.entries(a.timings).filter(([k]) => k !== "total_ms");
  return (
    <li className="rounded-lg border border-border bg-surface shadow-1">
      <article aria-label={`Question at ${fmtTime(a.created_at)}`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3 text-xs text-muted">
          {a.input_mode === "voice" ? <Mic aria-hidden="true" className="h-3.5 w-3.5" /> : <Keyboard aria-hidden="true" className="h-3.5 w-3.5" />}
          <span>{a.input_mode === "voice" ? "Spoken" : "Typed"}</span>
          <span>·</span>
          <time dateTime={a.created_at}>{fmtDateTime(a.created_at)}</time>
          <span>·</span>
          <span>{a.language.toUpperCase()}</span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <ModeBadge mode={a.mode} />
            {a.abstained && <Badge tone="warning">Abstained · “not sure”</Badge>}
            <Badge>{humanize(a.intent)}</Badge>
          </span>
        </div>
        <div className="grid gap-5 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">Question</p>
              <p className="mt-0.5 font-medium">“{a.question}”</p>
              {transcriptDiffers && <p className="mt-1 text-xs text-muted">Original transcript (before correction): “{a.transcript_original}”</p>}
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">Answer</p>
              <p className="mt-0.5 text-[15px] leading-relaxed">{a.text}</p>
              {a.spoken_text && a.spoken_text !== a.text && <p className="mt-1 text-xs text-muted">Spoken version: “{a.spoken_text}”</p>}
            </div>
            {a.reasons.length > 0 && (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-muted">Reasons</p>
                <ul className="mt-1 flex flex-wrap gap-1.5">
                  {a.reasons.map((r) => (
                    <li key={r} className="chip">
                      {reasonText(r)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted">
              Model <span className="font-mono">{a.model}</span> · confidence {fmtPct(a.confidence)} · total {fmtMs(a.timings.total_ms)}
              {timingEntries.length > 0 && <> ({timingEntries.map(([k, v]) => `${humanize(k.replace(/_ms$/, ""))} ${fmtMs(v)}`).join(", ")})</>}
            </p>
          </div>
          <div className="space-y-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Evidence {a.evidence.length > 0 && `· ${a.evidence.length}`}</p>
            {a.evidence.length === 0 ? (
              <p className="text-sm text-muted">{a.mode === "refusal" ? "Answered by policy; no frame used." : "No frames were used."}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-2">
                {a.evidence.map((e) => (
                  <li key={`${e.rank}-${e.frame_id}`}>
                    {e.frame_id ? (
                      <button
                        type="button"
                        onClick={() => open(e.frame_id!)}
                        className="block w-full overflow-hidden rounded-md border border-border text-left hover:border-border-strong"
                        aria-label={`Evidence ${e.rank + 1}: frame from ${fmtTime(e.frame_time)}${e.used_text ? `, text “${e.used_text}”` : ""}. Open frame`}
                      >
                        <Thumb src={e.image_url} alt="" className="aspect-video w-full" />
                        <span className="block px-2 py-1 text-[11px] text-muted">
                          {fmtTime(e.frame_time)} · {e.score.toFixed(2)}
                        </span>
                      </button>
                    ) : (
                      <span className="block rounded-md border border-dashed border-border p-2 text-xs text-muted">Frame deleted</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2 border-t border-border pt-3">
              <span className="text-xs text-muted">Was this right?</span>
              <Btn
                size="sm"
                variant={rating === 1 ? "primary" : "secondary"}
                aria-pressed={rating === 1}
                aria-label="Mark answer as correct"
                onClick={() => fb.mutate(1)}
                disabled={fb.isPending}
                icon={<ThumbsUp aria-hidden="true" className="h-3.5 w-3.5" />}
              />
              <Btn
                size="sm"
                variant={rating === -1 ? "primary" : "secondary"}
                aria-pressed={rating === -1}
                aria-label="Mark answer as wrong"
                onClick={() => fb.mutate(-1)}
                disabled={fb.isPending}
                icon={<ThumbsDown aria-hidden="true" className="h-3.5 w-3.5" />}
              />
              {fb.isError && <span className="text-xs text-danger">{errorMessage(fb.error)}</span>}
            </div>
          </div>
        </div>
      </article>
    </li>
  );
}

function TestQuestion() {
  const sessions = useSessions();
  const qc = useQueryClient();
  const { stages } = useEvents();
  const ids = { s: useId(), l: useId(), t: useId() };
  const [sid, setSid] = useState("");
  const [lang, setLang] = useState<Language>("en");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const ask = useMutation({
    mutationFn: () => api.ask({ session_id: sid, text: text.trim(), language: lang, input_mode: "text" }),
    onSuccess: () => {
      setText("");
      void qc.invalidateQueries({ queryKey: ["questions"] });
    },
  });
  const effectiveSid = sid || sessions.data?.[0]?.id || "";
  const stage = effectiveSid ? stages[effectiveSid] : undefined;
  return (
    <Panel title="Ask a test question" description="Typed questions go through the same retrieval and grounded-answer pipeline as spoken ones.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!effectiveSid) return setErr("Choose a session.");
          if (!text.trim()) return setErr("Type a question.");
          setErr(null);
          if (!sid) setSid(effectiveSid);
          ask.mutate();
        }}
        className="space-y-3"
        noValidate
      >
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_140px] xl:grid-cols-1">
          <Field label="Session" htmlFor={ids.s}>
            <select id={ids.s} className="field w-full" value={effectiveSid} onChange={(e) => setSid(e.target.value)} disabled={!sessions.data?.length}>
              {!sessions.data?.length && <option value="">No sessions</option>}
              {sessions.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label || `Session ${s.id.slice(0, 6)}`} ({s.status})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Language" htmlFor={ids.l}>
            <select id={ids.l} className="field w-full" value={lang} onChange={(e) => setLang(e.target.value as Language)}>
              <option value="en">English</option>
              <option value="fr">Français</option>
            </select>
          </Field>
        </div>
        <Field label="Question" htmlFor={ids.t} error={err}>
          <div className="flex gap-2">
            <input
              id={ids.t}
              className="field min-w-0 flex-1"
              placeholder="e.g. What did the sign say?"
              value={text}
              maxLength={500}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={err ? true : undefined}
              aria-describedby={err ? `${ids.t}-error` : undefined}
            />
            <Btn type="submit" variant="primary" loading={ask.isPending} icon={<Send aria-hidden="true" className="h-4 w-4" />}>
              Ask
            </Btn>
          </div>
        </Field>
        <div aria-live="polite">
          {ask.isPending && <p className="text-sm text-muted">{stage ? `Working: ${humanize(stage.stage)}…` : "Sending question…"}</p>}
          {ask.isError && <ErrorState error={ask.error} title="The question could not be answered" />}
          {ask.isSuccess && (
            <Alert tone={ask.data.abstained ? "warning" : "success"} title={ask.data.abstained ? "Answered with uncertainty" : "Answer"}>
              {ask.data.text}
            </Alert>
          )}
        </div>
      </form>
    </Panel>
  );
}

export function QAPage() {
  useDocumentTitle("Q&A");
  const sessions = useSessions();
  const [filter, setFilter] = useState("");
  const fid = useId();
  const q = useQuery({ queryKey: ["questions", "history", filter], queryFn: () => api.history(filter || undefined, 100) });
  const abstained = q.data?.filter((a) => a.abstained).length ?? 0;
  return (
    <>
      <PageHeader title="Questions & answers" description="Every question asked, the answer given, which frames it relied on and how long it took." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-label="History" className="order-2 min-w-0 xl:order-1">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <label htmlFor={fid} className="text-sm text-muted">
                Session
              </label>
              <select id={fid} className="field" value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">All sessions</option>
                {sessions.data?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label || `Session ${s.id.slice(0, 6)}`}
                  </option>
                ))}
              </select>
            </div>
            {q.data && (
              <p className="text-sm text-muted">
                {q.data.length} answer{q.data.length === 1 ? "" : "s"} · {abstained} abstained or refused
              </p>
            )}
          </div>
          {q.isPending ? (
            <SkeletonRows rows={4} />
          ) : q.isError ? (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          ) : q.data.length === 0 ? (
            <EmptyState title="No questions yet" icon={<MessagesSquare className="h-6 w-6" />}>
              Questions asked from the phone (or typed here) will be listed with their evidence.
            </EmptyState>
          ) : (
            <ol className="space-y-4">
              {q.data.map((a) => (
                <AnswerItem key={a.id} a={a} />
              ))}
            </ol>
          )}
        </section>
        <div className="order-1 xl:order-2">
          <div className="xl:sticky xl:top-[80px]">
            <TestQuestion />
          </div>
        </div>
      </div>
    </>
  );
}
