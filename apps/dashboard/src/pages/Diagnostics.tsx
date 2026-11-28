import { Badge, type Tone } from "@wol/ui";
import { RefreshCw } from "lucide-react";
import { ScrollX, Btn, ErrorState, KeyValues, PageHeader, Panel, SkeletonRows, Stat } from "../components/ui";
import { fmtDateTime, fmtDuration, fmtMs, fmtNum, humanize } from "../lib/format";
import { useDocumentTitle, useModels } from "../lib/hooks";
import { useDiagnostics } from "./Overview";

const statusTone: Record<string, Tone> = { ready: "success", loading: "info", not_loaded: "neutral", disabled: "neutral", failed: "danger" };
const roleLabel: Record<string, string> = {
  ocr: "OCR",
  detector: "Object detection",
  text_embedding: "Text embedding",
  image_embedding: "Image embedding",
  asr: "Speech recognition (ASR)",
  vlm: "Vision-language model",
};
const statusLabel: Record<string, string> = { ready: "Ready", loading: "Loading", not_loaded: "Loads on first use", disabled: "Disabled", failed: "Failed" };

export function DiagnosticsPage() {
  useDocumentTitle("Diagnostics");
  const d = useDiagnostics();
  const m = useModels();
  return (
    <>
      <PageHeader
        title="Diagnostics"
        description="Models, vector indices, processing jobs and server resources."
        actions={
          <Btn
            onClick={() => {
              void d.refetch();
              void m.refetch();
            }}
            loading={d.isFetching || m.isFetching}
            icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
          >
            Refresh
          </Btn>
        }
      />
      <div className="space-y-6">
        <Panel title="Models" description="Open-weight models running locally. Average times are this server's real measurements.">
          {m.isPending ? (
            <SkeletonRows rows={4} />
          ) : m.isError ? (
            <ErrorState error={m.error} onRetry={() => void m.refetch()} />
          ) : (
            <>
              <div className="mb-4 flex flex-wrap gap-2">
                <Badge tone={m.data.runtime.gpu_available ? "success" : "neutral"}>Compute: {m.data.runtime.device.toUpperCase()}</Badge>
                <Badge tone="info">Answers: {m.data.runtime.answer_mode}</Badge>
                <Badge tone={m.data.runtime.vlm_ready ? "success" : "neutral"}>VLM {m.data.runtime.vlm_ready ? "ready" : "not ready"}</Badge>
              </div>
              <ScrollX label="Models table">
                <table className="table-base min-w-[760px]">
                  <thead>
                    <tr>
                      <th scope="col">Role</th>
                      <th scope="col">Model</th>
                      <th scope="col">License</th>
                      <th scope="col">Status</th>
                      <th scope="col">Device</th>
                      <th scope="col" className="text-right">
                        Load
                      </th>
                      <th scope="col" className="text-right">
                        Calls
                      </th>
                      <th scope="col" className="text-right">
                        Avg.
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.data.models.map((x) => (
                      <tr key={x.name}>
                        <td className="font-medium">{roleLabel[x.name] ?? humanize(x.name)}</td>
                        <td className="max-w-[20rem] break-words font-mono text-xs">{x.model_id}</td>
                        <td className="text-xs text-muted">{x.license}</td>
                        <td>
                          <Badge tone={statusTone[x.status] ?? "neutral"}>{statusLabel[x.status] ?? x.status}</Badge>
                          {x.error && <p className="mt-1 max-w-[18rem] break-words text-xs text-danger">{x.error}</p>}
                        </td>
                        <td className="uppercase">{x.device}</td>
                        <td className="text-right tabular-nums">{x.load_seconds != null ? `${fmtNum(x.load_seconds)} s` : "—"}</td>
                        <td className="text-right tabular-nums">{x.calls}</td>
                        <td className="text-right tabular-nums">{fmtMs(x.avg_ms)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollX>
            </>
          )}
        </Panel>

        {d.isPending ? (
          <SkeletonRows rows={4} />
        ) : d.isError ? (
          <ErrorState error={d.error} onRetry={() => void d.refetch()} />
        ) : (
          (() => {
            const x = d.data;
            const counts = x.counts ?? {};
            const vc = x.vector_consistency ?? [];
            const jobs = x.jobs_last_hour ?? [];
            const errors = x.recent_errors ?? [];
            const live = x.live_streams ?? {};
            return (
              <>
                <div className="grid gap-6 xl:grid-cols-2">
                  <Panel title="Vector store (pgvector)" description="Embeddings per space in PostgreSQL; every vector must have its space's declared dimension.">
                    {vc.length === 0 ? (
                      <p className="text-sm text-muted">No embeddings stored yet.</p>
                    ) : (
                      <table className="table-base">
                        <thead>
                          <tr>
                            <th scope="col">Space</th>
                            <th scope="col" className="text-right">
                              DB rows
                            </th>
                            <th scope="col" className="text-right">
                              Valid vectors
                            </th>
                            <th scope="col">State</th>
                          </tr>
                        </thead>
                        <tbody>
                          {vc.map((v) => (
                            <tr key={v.index}>
                              <td className="break-all font-mono text-xs">{v.index}</td>
                              <td className="text-right tabular-nums">{v.db}</td>
                              <td className="text-right tabular-nums">{v.vectors ?? v.faiss}</td>
                              <td>{v.consistent ? <Badge tone="success">Consistent</Badge> : <Badge tone="danger">Mismatch · check</Badge>}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {vc.some((v) => !v.consistent) && (
                      <p className="mt-3 text-sm text-muted">
                        Rebuild with <code className="font-mono">backend\.venv\Scripts\python scripts\rebuild_vector_index.py</code>.
                      </p>
                    )}
                  </Panel>
                  <Panel title="Server">
                    <KeyValues
                      items={[
                        ["Version", x.version ?? "—"],
                        ["Uptime", fmtDuration(x.uptime_s)],
                        ["ffmpeg", x.ffmpeg ? <span className="break-all font-mono text-xs">{x.ffmpeg}</span> : <Badge tone="danger">Not found · streaming unavailable</Badge>],
                        ["Free disk", x.disk_free_gb != null ? `${x.disk_free_gb} GB` : "—"],
                        ["Event subscribers", String(x.event_subscribers ?? "—")],
                        ["Analysis stage", humanize(x.analysis?.stage ?? "—")],
                        ["Analysis queue", x.analysis ? `${x.analysis.queue_depth} / ${x.analysis.queue_capacity}` : "—"],
                        ["Live streams", String(Object.keys(live).length)],
                      ]}
                    />
                  </Panel>
                </div>
                <Panel title="Stored records">
                  <dl className="grid grid-cols-2 gap-6 md:grid-cols-4 xl:grid-cols-8">
                    {Object.entries(counts).map(([k, v]) => (
                      <Stat key={k} label={humanize(k)} value={v} />
                    ))}
                  </dl>
                </Panel>
                <div className="grid gap-6 xl:grid-cols-2">
                  <Panel title="Processing jobs (last hour)">
                    {jobs.length === 0 ? (
                      <p className="text-sm text-muted">No jobs in the last hour.</p>
                    ) : (
                      <table className="table-base">
                        <thead>
                          <tr>
                            <th scope="col">Kind</th>
                            <th scope="col">Status</th>
                            <th scope="col" className="text-right">
                              Count
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {jobs.map((j, i) => (
                            <tr key={i}>
                              <td>{humanize(j.kind)}</td>
                              <td>
                                <Badge tone={j.status === "ok" ? "success" : "warning"}>{j.status}</Badge>
                              </td>
                              <td className="text-right tabular-nums">{j.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </Panel>
                  <Panel title="Recent errors">
                    {errors.length === 0 ? (
                      <p className="text-sm text-muted">No recent processing errors.</p>
                    ) : (
                      <ul className="divide-y divide-border">
                        {errors.map((e, i) => (
                          <li key={i} className="py-2.5 text-sm first:pt-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium">
                                {humanize(e.kind)} · {e.status}
                              </span>
                              <time className="text-xs text-muted" dateTime={e.at}>
                                {fmtDateTime(e.at)}
                              </time>
                            </div>
                            {e.error && <p className="mt-1 break-words font-mono text-xs text-muted">{e.error}</p>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </Panel>
                </div>
              </>
            );
          })()
        )}
      </div>
    </>
  );
}
