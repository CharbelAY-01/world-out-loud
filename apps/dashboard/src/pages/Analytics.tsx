import { useQuery } from "@tanstack/react-query";
import { EmptyState } from "@wol/ui";
import { BarChart3 } from "lucide-react";
import { LatencyChart } from "../components/Chart";
import { ErrorState, PageHeader, Panel, SkeletonRows, Stat } from "../components/ui";
import { api } from "../lib/api";
import { fmtMs, fmtPct, humanize, reasonLabel } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";

export function AnalyticsPage() {
  useDocumentTitle("Analytics");
  const q = useQuery({ queryKey: ["metrics"], queryFn: () => api.metrics(), refetchInterval: 30_000 });

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Measured on this server from the most recent stored frames and answers. Nothing here is estimated or simulated; with no data, charts stay empty."
      />
      {q.isPending ? (
        <SkeletonRows rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        (() => {
          const m = q.data;
          const s = m.summary;
          const fb = m.feedback;
          const up = fb["1"] ?? 0;
          const down = fb["-1"] ?? 0;
          const neutral = fb["0"] ?? 0;
          const noData = m.frame_analysis_ms.length === 0 && m.answer_latency_ms.length === 0;
          if (noData)
            return (
              <EmptyState title="No measurements yet" icon={<BarChart3 className="h-6 w-6" />}>
                Charts appear once frames have been analysed or questions answered. This page never shows placeholder numbers.
              </EmptyState>
            );
          return (
            <div className="space-y-6">
              <section aria-label="Summary" className="rounded-lg border border-border bg-surface px-6 py-5 shadow-1">
                <dl className="grid grid-cols-2 gap-6 md:grid-cols-3 xl:grid-cols-6">
                  <Stat label="Frame analysis p50" value={fmtMs(s.frame_analysis_p50)} hint={`n = ${s.frames_n ?? 0}`} />
                  <Stat label="Frame analysis p95" value={fmtMs(s.frame_analysis_p95)} />
                  <Stat label="Answer latency p50" value={fmtMs(s.answer_p50)} hint={`n = ${s.answers_n ?? 0}`} />
                  <Stat label="Answer latency p95" value={fmtMs(s.answer_p95)} />
                  <Stat label="Abstention rate" value={fmtPct(s.abstention_rate)} hint="incl. policy refusals" />
                  <Stat label="Feedback" value={up + down + neutral ? `${up} up · ${down} down` : "—"} hint={up + down + neutral ? `${neutral} neutral` : "no ratings yet"} />
                </dl>
                <p className="mt-4 text-xs text-muted">
                  Percentiles over the last {s.frames_n ?? 0} analysed frames and {s.answers_n ?? 0} answers. Small samples: treat as indicative only.
                </p>
              </section>

              <Panel title="Frame analysis time" description="Per stored frame: enhancement + OCR + detection + embeddings, CPU wall-clock">
                {m.frame_analysis_ms.length === 0 ? (
                  <p className="text-sm text-muted">No frames analysed yet.</p>
                ) : (
                  <LatencyChart label="Frame analysis time" points={m.frame_analysis_ms.map((p) => ({ t: p.t, ms: p.ms, note: reasonLabel(p.reason) }))} />
                )}
              </Panel>

              <Panel title="Answer latency" description="Question received → answer ready (retrieval + answer composition). Excludes speech recognition and speech playback on the phone.">
                {m.answer_latency_ms.length === 0 ? (
                  <p className="text-sm text-muted">No questions answered yet.</p>
                ) : (
                  <LatencyChart
                    label="Answer latency"
                    hollowLabel="Abstained or refused"
                    points={m.answer_latency_ms.map((p) => ({ t: p.t, ms: p.ms, hollow: p.abstained, note: `${humanize(p.mode)}${p.abstained ? ", abstained" : ""}` }))}
                  />
                )}
              </Panel>
            </div>
          );
        })()
      )}
    </>
  );
}
