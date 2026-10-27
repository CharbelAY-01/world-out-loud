import { useQuery } from "@tanstack/react-query";
import type { Language, SearchHit } from "@wol/shared-types";
import { Badge, EmptyState } from "@wol/ui";
import { Search as SearchIcon } from "lucide-react";
import { useId, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useOpenFrame } from "../components/FrameDrawer";
import { Btn, ErrorState, Field, PageHeader, ScoreBar, SkeletonRows, Thumb } from "../components/ui";
import { api } from "../lib/api";
import { fmtDateTime, fmtDuration, fmtMs, humanize, reasonLabel, uniqueLabels } from "../lib/format";
import { useDocumentTitle, useSessions } from "../lib/hooks";

/** Human names for the hybrid retrieval signals returned in `breakdown`. Unknown keys fall back to a humanised name. */
export const SIGNAL_LABELS: Record<string, string> = {
  text: "Text match",
  lexical: "Keyword (OCR)",
  sem_text: "Meaning (text)",
  sem_image: "Meaning (image)",
  image: "Visual similarity",
  object: "Object label",
  objects: "Object label",
  recency: "Recency",
  quality: "Image quality",
  time: "Time window",
};
export const signalLabel = (k: string) => SIGNAL_LABELS[k] ?? humanize(k);

export function HitCard({ hit, rank }: { hit: SearchHit; rank: number }) {
  const open = useOpenFrame();
  const f = hit.frame;
  const entries = Object.entries(hit.breakdown).sort((a, b) => b[1] - a[1]);
  const labels = f.label_list?.length ? f.label_list : uniqueLabels(f.labels);
  return (
    <li className="grid gap-4 rounded-lg border border-border bg-surface p-4 shadow-1 md:grid-cols-[240px_minmax(0,1fr)_minmax(0,300px)]">
      <button type="button" onClick={() => open(f.id)} className="block overflow-hidden rounded-md" aria-label={`Open frame ranked ${rank}, captured ${fmtDateTime(f.captured_at)}`}>
        <Thumb src={f.image_url} alt="" className="aspect-video w-full" />
      </button>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-muted">#{rank}</span>
          <span className="text-lg font-semibold tabular-nums">{hit.score.toFixed(3)}</span>
          <span className="text-xs text-muted">fused score</span>
        </div>
        <p className="mt-1 text-sm text-muted">
          <time dateTime={f.captured_at}>{fmtDateTime(f.captured_at)}</time> · seen {fmtDuration(hit.age_s)} ago · {reasonLabel(f.selection_reason)}
        </p>
        <p className="mt-3 font-mono text-sm">{f.text_content ? `“${f.text_content}”` : <span className="text-muted">No text read</span>}</p>
        {labels.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {labels.map((l) => (
              <span key={l} className="chip">
                {l}
              </span>
            ))}
          </div>
        )}
        <Btn size="sm" className="mt-3" onClick={() => open(f.id)}>
          Inspect frame
        </Btn>
      </div>
      <div>
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Why this frame</p>
        {entries.length === 0 ? (
          <p className="text-sm text-muted">No score breakdown provided.</p>
        ) : (
          <div className="space-y-1.5" role="list" aria-label="Score breakdown by signal">
            {entries.map(([k, v]) => (
              <div role="listitem" key={k}>
                <ScoreBar label={signalLabel(k)} value={v} />
              </div>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

export function SearchPage() {
  useDocumentTitle("Search");
  const [params, setParams] = useSearchParams();
  const sessions = useSessions();
  const submitted = { q: params.get("q") ?? "", lang: (params.get("lang") as Language) || "en", session: params.get("session") ?? "" };
  const [draft, setDraft] = useState(submitted);
  const ids = { q: useId(), lang: useId(), s: useId() };

  const q = useQuery({
    queryKey: ["search", submitted],
    queryFn: () => api.search({ query: submitted.q, language: submitted.lang, session_id: submitted.session || null, limit: 12 }),
    enabled: submitted.q.trim().length > 0,
    staleTime: 0,
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.q.trim()) return;
    const p = new URLSearchParams();
    p.set("q", draft.q.trim());
    p.set("lang", draft.lang);
    if (draft.session) p.set("session", draft.session);
    setParams(p);
  };

  return (
    <>
      <PageHeader title="Search memory" description="Hybrid search over remembered frames: OCR keywords, object labels, multilingual text and image meaning, time and quality, fused into one score." />
      <form role="search" onSubmit={submit} className="mb-6 rounded-lg border border-border bg-surface p-4 shadow-1">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_140px_220px_auto] md:items-end">
          <Field label="What are you looking for?" htmlFor={ids.q}>
            <input
              id={ids.q}
              type="search"
              className="field w-full"
              placeholder="e.g. exit sign, the door I passed, panneau sortie"
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              maxLength={300}
            />
          </Field>
          <Field label="Query language" htmlFor={ids.lang}>
            <select id={ids.lang} className="field w-full" value={draft.lang} onChange={(e) => setDraft({ ...draft, lang: e.target.value as Language })}>
              <option value="en">English</option>
              <option value="fr">Français</option>
            </select>
          </Field>
          <Field label="Session" htmlFor={ids.s}>
            <select id={ids.s} className="field w-full" value={draft.session} onChange={(e) => setDraft({ ...draft, session: e.target.value })}>
              <option value="">All sessions</option>
              {sessions.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label || `Session ${s.id.slice(0, 6)}`}
                </option>
              ))}
            </select>
          </Field>
          <Btn type="submit" variant="primary" disabled={!draft.q.trim()} icon={<SearchIcon aria-hidden="true" className="h-4 w-4" />}>
            Search
          </Btn>
        </div>
      </form>

      {!submitted.q ? (
        <EmptyState title="Search what the camera has seen" icon={<SearchIcon className="h-6 w-6" />}>
          Try “exit”, “door”, “toilettes” or a question like “the sign I passed a minute ago”. Only frames still within the retention window are searched.
        </EmptyState>
      ) : q.isPending ? (
        <SkeletonRows rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <section aria-label="Search results">
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
            <span className="font-medium">
              {q.data.hits.length} result{q.data.hits.length === 1 ? "" : "s"}
            </span>
            <span className="text-muted">· understood as</span>
            <Badge>{humanize(q.data.intent)}</Badge>
            <Badge>{humanize(q.data.temporal)}</Badge>
            {q.data.objects.map((o) => (
              <Badge key={o} tone="info">
                object: {o}
              </Badge>
            ))}
            {q.data.keywords.map((k) => (
              <Badge key={k} tone="info">
                keyword: {k}
              </Badge>
            ))}
            <span className="ml-auto text-xs text-muted">{Object.entries(q.data.timings).map(([k, v]) => `${humanize(k.replace(/_ms$/, ""))} ${fmtMs(v)}`).join(" · ")}</span>
          </div>
          {q.data.hits.length === 0 ? (
            <EmptyState title="No matching frames" icon={<SearchIcon className="h-6 w-6" />}>
              Nothing in memory scored above the relevance floor. The system will not guess.
            </EmptyState>
          ) : (
            <ol className="space-y-3">
              {q.data.hits.map((h, i) => (
                <HitCard key={h.frame.id} hit={h} rank={i + 1} />
              ))}
            </ol>
          )}
        </section>
      )}
    </>
  );
}
