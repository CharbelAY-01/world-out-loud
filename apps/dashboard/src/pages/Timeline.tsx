import { useInfiniteQuery } from "@tanstack/react-query";
import type { FrameOut } from "@wol/shared-types";
import { EmptyState, LiveRegion, Skeleton } from "@wol/ui";
import { Filter, Images, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { FrameCard } from "../components/FrameCard";
import { Btn, ErrorState, Field, PageHeader } from "../components/ui";
import { api } from "../lib/api";
import { useEvents } from "../lib/events";
import { fmtDay, isoToLocalInput, localInputToIso, localTimeZone } from "../lib/format";
import { useDocumentTitle, useSessions } from "../lib/hooks";

export interface TimelineFilters {
  session_id?: string;
  start?: string;
  end?: string;
  label?: string;
  text?: string;
  min_sharpness?: number;
}

const KEYS = ["session_id", "start", "end", "label", "text", "min_sharpness"] as const;

/** URL search params <-> API filter object (exported for tests). */
export function filtersFromParams(p: URLSearchParams): TimelineFilters {
  const f: TimelineFilters = {};
  for (const k of KEYS) {
    const v = p.get(k);
    if (!v) continue;
    if (k === "min_sharpness") {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) f.min_sharpness = n;
    } else f[k] = v;
  }
  return f;
}

const PAGE = 24;

export function TimelinePage() {
  useDocumentTitle("Timeline");
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const sessions = useSessions();
  const { newFrames, resetNewFrames } = useEvents();
  const ids = { s: useId(), from: useId(), to: useId(), label: useId(), text: useId(), sharp: useId() };

  const [draft, setDraft] = useState(() => ({
    session_id: filters.session_id ?? "",
    start: isoToLocalInput(filters.start),
    end: isoToLocalInput(filters.end),
    label: filters.label ?? "",
    text: filters.text ?? "",
    min_sharpness: filters.min_sharpness?.toString() ?? "",
  }));
  const [formError, setFormError] = useState<string | null>(null);

  const q = useInfiniteQuery({
    queryKey: ["frames", "timeline", filters],
    queryFn: ({ pageParam }) => api.frames({ ...filters, cursor: pageParam, limit: PAGE }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
  useEffect(() => resetNewFrames(), [filters, resetNewFrames]);

  const apply = (e: React.FormEvent) => {
    e.preventDefault();
    const start = localInputToIso(draft.start);
    const end = localInputToIso(draft.end);
    if (start && end && start > end) {
      setFormError("The start time must be before the end time.");
      return;
    }
    const sharp = draft.min_sharpness.trim();
    if (sharp && (!Number.isFinite(Number(sharp)) || Number(sharp) < 0)) {
      setFormError("Minimum sharpness must be a positive number.");
      return;
    }
    setFormError(null);
    const p = new URLSearchParams();
    if (draft.session_id) p.set("session_id", draft.session_id);
    if (start) p.set("start", start);
    if (end) p.set("end", end);
    if (draft.label.trim()) p.set("label", draft.label.trim());
    if (draft.text.trim()) p.set("text", draft.text.trim());
    if (sharp) p.set("min_sharpness", sharp);
    setParams(p);
  };
  const clear = () => {
    setDraft({ session_id: "", start: "", end: "", label: "", text: "", min_sharpness: "" });
    setFormError(null);
    setParams(new URLSearchParams());
  };

  const items: FrameOut[] = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const total = q.data?.pages[0]?.total ?? null;
  const groups = useMemo(() => {
    const g: { day: string; items: FrameOut[] }[] = [];
    for (const f of items) {
      const day = fmtDay(f.captured_at);
      const last = g[g.length - 1];
      if (last && last.day === day) last.items.push(f);
      else g.push({ day, items: [f] });
    }
    return g;
  }, [items]);
  const active = Object.keys(filters).length > 0;

  return (
    <>
      <PageHeader title="Timeline" description={`Every frame the system chose to remember, newest first. Times in ${localTimeZone}.`} />
      <form onSubmit={apply} aria-label="Timeline filters" className="mb-6 rounded-lg border border-border bg-surface p-4 shadow-1" noValidate>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-[1.3fr_1fr_1fr_1fr_1fr_0.8fr]">
          <Field label="Session" htmlFor={ids.s}>
            <select id={ids.s} className="field w-full" value={draft.session_id} onChange={(e) => setDraft({ ...draft, session_id: e.target.value })}>
              <option value="">All sessions</option>
              {sessions.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label || `Session ${s.id.slice(0, 6)}`}
                </option>
              ))}
            </select>
          </Field>
          <Field label="From" htmlFor={ids.from}>
            <input id={ids.from} type="datetime-local" className="field w-full" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
          </Field>
          <Field label="To" htmlFor={ids.to}>
            <input id={ids.to} type="datetime-local" className="field w-full" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
          </Field>
          <Field label="Object label" htmlFor={ids.label}>
            <input id={ids.label} className="field w-full" placeholder="e.g. door" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
          </Field>
          <Field label="Text read (OCR)" htmlFor={ids.text}>
            <input id={ids.text} className="field w-full" placeholder="e.g. exit" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          </Field>
          <Field label="Min. sharpness" htmlFor={ids.sharp}>
            <input
              id={ids.sharp}
              type="number"
              min={0}
              step={10}
              inputMode="decimal"
              className="field w-full"
              placeholder="e.g. 60"
              value={draft.min_sharpness}
              onChange={(e) => setDraft({ ...draft, min_sharpness: e.target.value })}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Btn type="submit" variant="primary" icon={<Filter aria-hidden="true" className="h-4 w-4" />}>
            Apply filters
          </Btn>
          {active && (
            <Btn onClick={clear} icon={<X aria-hidden="true" className="h-4 w-4" />}>
              Clear
            </Btn>
          )}
          {formError && (
            <p role="alert" className="text-sm font-medium text-danger">
              {formError}
            </p>
          )}
          <p className="ml-auto text-sm text-muted" aria-live="polite">
            {q.isSuccess && total !== null ? `${total} frame${total === 1 ? "" : "s"}${active ? " match" : " stored"}` : ""}
          </p>
        </div>
      </form>

      {newFrames > 0 && q.isSuccess && (
        <div className="mb-4 flex items-center justify-between rounded-md border border-info bg-info-bg px-4 py-2.5 text-sm">
          <span>
            {newFrames} new frame{newFrames === 1 ? "" : "s"} stored since this list loaded.
          </span>
          <Btn
            size="sm"
            icon={<RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />}
            onClick={() => {
              resetNewFrames();
              void q.refetch();
            }}
          >
            Show new frames
          </Btn>
        </div>
      )}
      <LiveRegion message={newFrames > 0 ? `${newFrames} new frames available` : ""} />

      {q.isPending ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4" role="status" aria-label="Loading frames">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="aspect-[4/3] w-full" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={active ? "No frames match these filters" : "The timeline is empty"}
          icon={<Images className="h-6 w-6" />}
          action={active ? <Btn onClick={clear}>Clear filters</Btn> : undefined}
        >
          {active
            ? "Try a broader time range or a different word. OCR text and object labels must match what the models actually read or detected."
            : "Frames are stored when a live stream shows something sharp, new or readable. Old frames are removed by the retention policy."}
        </EmptyState>
      ) : (
        <div className="space-y-8">
          {groups.map((g) => (
            <section key={g.day} aria-label={g.day}>
              <h2 className="sticky top-[56px] z-10 -mx-1 mb-3 bg-bg/95 px-1 py-1.5 text-sm font-semibold text-muted backdrop-blur">{g.day}</h2>
              <ul className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
                {g.items.map((f) => (
                  <li key={f.id}>
                    <FrameCard frame={f} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <div className="flex justify-center">
            {q.hasNextPage ? (
              <Btn onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
                Load older frames
              </Btn>
            ) : (
              <p className="text-sm text-muted">End of timeline · {items.length} shown</p>
            )}
          </div>
        </div>
      )}
    </>
  );
}
