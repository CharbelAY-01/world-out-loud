import { useQuery } from "@tanstack/react-query";
import type { DeviceOut, SessionOut } from "@wol/shared-types";
import { Alert, Badge, EmptyState, Skeleton } from "@wol/ui";
import { ArrowRight, Images, MessagesSquare, Radio, Smartphone } from "lucide-react";
import { Link } from "react-router-dom";
import { FrameCard } from "../components/FrameCard";
import { RtcBadges } from "../components/RtcBadges";
import { useOpenFrame } from "../components/FrameDrawer";
import { ErrorState, ModeBadge, PageHeader, Panel, SessionStatusBadge, SkeletonRows, Stat } from "../components/ui";
import { api } from "../lib/api";
import { fmtAgo, fmtMs, fmtTime } from "../lib/format";
import { useDevices, useDocumentTitle, useHealth, useModels, useNow, useSessions } from "../lib/hooks";

export interface Diag {
  version?: string;
  event_subscribers?: number;
  jobs_last_hour?: { kind: string; status: string; count: number }[];
  live_streams?: Record<string, Record<string, unknown>>;
  counts?: Record<string, number>;
  analysis?: { stage: string; queue_depth: number; queue_capacity: number };
  ffmpeg?: string | null;
  recent_errors?: { kind: string; status: string; error: string | null; at: string }[];
  vector_consistency?: { index: string; db: number; vectors?: number; faiss?: number; consistent: boolean }[];
  disk_free_gb?: number;
  uptime_s?: number;
}

export function useDiagnostics() {
  return useQuery({ queryKey: ["diagnostics"], queryFn: async () => (await api.diagnostics()) as Diag, refetchInterval: 15_000 });
}

function sessionName(s: SessionOut) {
  return s.label || `Session ${s.id.slice(0, 6)}`;
}

function DeviceCard({ d, session, now }: { d: DeviceOut; session?: SessionOut; now: number }) {
  return (
    <li className="rounded-md border border-border p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-muted">
            <Smartphone className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{d.name}</p>
            <p className="text-xs text-muted">Last seen {fmtAgo(d.last_seen_at, now)}</p>
          </div>
        </div>
        {d.live_session_id ? (
          <Badge tone="success" dot pulse>
            Streaming
          </Badge>
        ) : (
          <Badge dot>Idle</Badge>
        )}
      </div>
      {session && (
        <Link to={`/live?session=${session.id}`} className="mt-3 flex items-center justify-between rounded-sm bg-surface-2 px-3 py-2 text-sm hover:underline">
          <span className="truncate">
            {sessionName(session)} · {session.frame_count} frames
          </span>
          <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
        </Link>
      )}
    </li>
  );
}

export function OverviewPage() {
  useDocumentTitle("Overview");
  const now = useNow();
  const sessions = useSessions();
  const devices = useDevices();
  const diag = useDiagnostics();
  const health = useHealth();
  const models = useModels();
  const frames = useQuery({ queryKey: ["frames", "latest"], queryFn: () => api.frames({ limit: 8 }) });
  const answers = useQuery({ queryKey: ["questions", "latest"], queryFn: () => api.history(undefined, 5) });
  const openFrame = useOpenFrame();

  const live = (sessions.data ?? []).filter((s) => s.status === "live");
  const activeDevices = (devices.data ?? []).filter((d) => !d.revoked);
  const byId = new Map((sessions.data ?? []).map((s) => [s.id, s]));

  const alerts: { tone: "warning" | "danger"; title: string; body: string; to: string }[] = [];
  if (diag.data) {
    if (!diag.data.ffmpeg) alerts.push({ tone: "danger", title: "ffmpeg not found", body: "Live streaming (HLS) cannot work until ffmpeg is installed.", to: "/diagnostics" });
    for (const v of diag.data.vector_consistency ?? [])
      if (!v.consistent) alerts.push({ tone: "warning", title: `Embedding space ${v.index} has invalid vectors`, body: `${v.db} embedding rows, ${v.vectors ?? v.faiss} with the declared dimension. Re-embed the frames.`, to: "/diagnostics" });
    const errs = diag.data.recent_errors ?? [];
    if (errs.length) alerts.push({ tone: "warning", title: `${errs.length} recent processing error(s)`, body: errs[0]?.error ?? errs[0]?.kind ?? "", to: "/diagnostics" });
    const a = diag.data.analysis;
    if (a && a.queue_capacity && a.queue_depth >= a.queue_capacity * 0.8)
      alerts.push({ tone: "warning", title: "Analysis queue nearly full", body: `${a.queue_depth} of ${a.queue_capacity} slots used; new frames may be dropped.`, to: "/live" });
  }
  for (const m of models.data?.models ?? []) if (m.status === "failed") alerts.push({ tone: "danger", title: `Model “${m.name}” failed to load`, body: m.error ?? "", to: "/diagnostics" });

  const c = diag.data?.counts;
  return (
    <>
      <PageHeader title="Overview" description="What the system is doing right now, and what it has remembered recently." />

      <section aria-label="Key figures" className="mb-6 rounded-lg border border-border bg-surface px-6 py-5 shadow-1">
        {diag.isPending ? (
          <Skeleton className="h-14 w-full" />
        ) : diag.isError ? (
          <ErrorState error={diag.error} onRetry={() => void diag.refetch()} />
        ) : (
          <dl className="grid grid-cols-2 gap-6 md:grid-cols-5">
            <Stat label="Live sessions" value={live.length} hint={live.length ? "streaming now" : "no phone streaming"} />
            <Stat label="Paired devices" value={activeDevices.length} />
            <Stat label="Frames stored" value={c?.frames ?? "—"} hint="selected, not every frame" />
            <Stat label="Answers given" value={c?.answers ?? "—"} />
            <Stat
              label="Server"
              value={health.isError ? "Down" : health.data ? "Healthy" : "…"}
              tone={health.isError ? "danger" : undefined}
              hint={diag.data?.analysis ? `analysis: ${diag.data.analysis.stage}, queue ${diag.data.analysis.queue_depth}` : undefined}
            />
          </dl>
        )}
      </section>

      {alerts.length > 0 && (
        <section aria-label="Alerts" className="mb-6 space-y-2">
          {alerts.slice(0, 4).map((a, i) => (
            <Alert key={i} tone={a.tone} title={a.title} action={<Link className="text-sm font-semibold underline" to={a.to}>Investigate</Link>}>
              {a.body}
            </Alert>
          ))}
        </section>
      )}

      <div className="grid items-start gap-6 xl:grid-cols-3">
        <Panel
          className="xl:col-span-2"
          title="Live sessions"
          description="Sessions with a phone currently streaming, their live transport and any voice call"
          actions={
            <Link to="/live" className="text-sm font-medium text-accent-text hover:underline">
              Open live view
            </Link>
          }
        >
          {sessions.isPending ? (
            <SkeletonRows rows={2} />
          ) : sessions.isError ? (
            <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
          ) : live.length === 0 ? (
            <EmptyState title="No live stream" icon={<Radio className="h-6 w-6" />}>
              Start a session in the mobile app to stream camera video here. Recent sessions stay searchable in the timeline until retention removes them.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-border">
              {live.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{sessionName(s)}</p>
                    <p className="text-xs text-muted">
                      Started {fmtTime(s.started_at)} · {s.language.toUpperCase()} · {s.frame_count} frames · {s.question_count} questions
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SessionStatusBadge status={s.status} />
                    <RtcBadges session={s} />
                    <Link to={`/live?session=${s.id}`} className="text-sm font-semibold text-accent-text hover:underline">
                      Watch
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Devices" description="Paired phones">
          {devices.isPending ? (
            <SkeletonRows rows={2} />
          ) : devices.isError ? (
            <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />
          ) : activeDevices.length === 0 ? (
            <EmptyState title="No paired devices" icon={<Smartphone className="h-6 w-6" />} action={<Link to="/devices" className="text-sm font-semibold text-accent-text hover:underline">Pair a phone</Link>}>
              Create a pairing code and scan it with the phone.
            </EmptyState>
          ) : (
            <ul className="space-y-3">
              {activeDevices.slice(0, 4).map((d) => (
                <DeviceCard key={d.id} d={d} session={d.live_session_id ? byId.get(d.live_session_id) : undefined} now={now} />
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          className="xl:col-span-2"
          title="Latest remembered frames"
          actions={
            <Link to="/timeline" className="text-sm font-medium text-accent-text hover:underline">
              Timeline
            </Link>
          }
        >
          {frames.isPending ? (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="aspect-video w-full" />
              ))}
            </div>
          ) : frames.isError ? (
            <ErrorState error={frames.error} onRetry={() => void frames.refetch()} />
          ) : frames.data.items.length === 0 ? (
            <EmptyState title="Nothing remembered yet" icon={<Images className="h-6 w-6" />}>
              Frames appear here once a stream is running and a frame is sharp, new or contains text.
            </EmptyState>
          ) : (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {frames.data.items.map((f) => (
                <li key={f.id}>
                  <FrameCard frame={f} compact />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Latest answers"
          actions={
            <Link to="/qa" className="text-sm font-medium text-accent-text hover:underline">
              All Q&A
            </Link>
          }
        >
          {answers.isPending ? (
            <SkeletonRows rows={3} />
          ) : answers.isError ? (
            <ErrorState error={answers.error} onRetry={() => void answers.refetch()} />
          ) : answers.data.length === 0 ? (
            <EmptyState title="No questions yet" icon={<MessagesSquare className="h-6 w-6" />} />
          ) : (
            <ul className="divide-y divide-border">
              {answers.data.map((a) => (
                <li key={a.id} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-sm font-medium">“{a.question}”</p>
                  <p className="mt-1 line-clamp-2 text-sm text-muted">{a.text}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                    <ModeBadge mode={a.mode} />
                    {a.abstained && <Badge tone="warning">Abstained</Badge>}
                    <span>{fmtMs(a.timings.total_ms)}</span>
                    <span>· {fmtAgo(a.created_at, now)}</span>
                    {a.evidence[0]?.frame_id && (
                      <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openFrame(a.evidence[0]!.frame_id!)}>
                        Evidence frame
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
