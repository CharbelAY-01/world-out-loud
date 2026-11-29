import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionOut } from "@wol/shared-types";
import { Alert, Badge, EmptyState, LiveRegion, Skeleton } from "@wol/ui";
import { BellRing, Radio, TriangleAlert, VideoOff } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { FrameCard } from "../components/FrameCard";
import { useOpenFrame } from "../components/FrameDrawer";
import { HlsPlayer, type PlayerStats } from "../components/HlsPlayer";
import { CallPanel, CONN_UI, ConnBadge, RtcVideo } from "../components/WebRtcLive";
import { ErrorState, KeyValues, PageHeader, Panel, Stat } from "../components/ui";
import { api } from "../lib/api";
import { useEvents } from "../lib/events";
import { fmtDuration, fmtMs, fmtNum, fmtTime, humanize } from "../lib/format";
import { useDocumentTitle, useSessions } from "../lib/hooks";
import { useOperatorRtc, type StreamStatusRtc } from "../lib/useRtc";

const pipelineLabel = (k: string) => (k.endsWith("_ms") ? `${humanize(k.slice(0, -3))} (ms)` : k.endsWith("_s") ? `${humanize(k.slice(0, -2))} (s)` : humanize(k));
const sessionName = (s: SessionOut) => s.label || `Session ${s.id.slice(0, 6)} · ${fmtTime(s.started_at)}`;

function pickDefault(sessions: SessionOut[]): string | null {
  return (sessions.find((s) => s.status === "live") ?? sessions.find((s) => !s.is_demo) ?? sessions[0])?.id ?? null;
}

/** The session the Live page shows. A session picked earlier (or opened from the call banner) that is no longer
 *  live is replaced by the newer live session of the SAME phone: every "stop assistance" + reopen, or a restart,
 *  starts a new session, and the helper must keep seeing the phone (real-phone finding). */
export function resolveLiveSession(sessions: SessionOut[] | undefined, requested: string | null): string | null {
  if (!sessions) return requested;
  if (!requested) return pickDefault(sessions);
  const current = sessions.find((s) => s.id === requested);
  if (!current || current.status === "live" || !current.device_id) return requested;
  const newer = sessions
    .filter((s) => s.status === "live" && s.device_id === current.device_id && s.started_at > current.started_at)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  return newer?.id ?? requested;
}

function streamState(st: StreamStatusRtc | undefined): { label: string; tone: "success" | "warning" | "neutral" | "info"; pulse?: boolean } {
  if (!st) return { label: "Checking…", tone: "neutral" };
  if (st.live && st.playlist_ready) return { label: "Live", tone: "success", pulse: true };
  if (st.live) return { label: "Connected · preparing video", tone: "info", pulse: true };
  if (st.session_status === "interrupted") return { label: "Reconnecting · waiting for the phone", tone: "warning", pulse: true };
  if (st.session_status === "ended") return { label: "Session ended", tone: "neutral" };
  return { label: "Offline · not streaming", tone: "neutral" };
}

export function LivePage() {
  useDocumentTitle("Live");
  const sessions = useSessions();
  const [params, setParams] = useSearchParams();
  const selectId = useId();
  const qc = useQueryClient();
  const requested = params.get("session");
  const sid = resolveLiveSession(sessions.data, requested);
  const session = sessions.data?.find((s) => s.id === sid);
  const { notices, stages, activity, obstacleCues } = useEvents();
  useEffect(() => {
    // keep the address bar and the session picker on the session actually shown
    if (requested && sid && sid !== requested) {
      const p = new URLSearchParams(params);
      p.set("session", sid);
      setParams(p, { replace: true });
    }
  }, [requested, sid, params, setParams]);

  const status = useQuery({
    queryKey: ["stream", sid],
    queryFn: async () => (await api.streamStatus(sid!)) as StreamStatusRtc,
    enabled: !!sid,
    refetchInterval: 2000,
  });
  const recent = useQuery({
    queryKey: ["frames", "live", sid],
    queryFn: () => api.frames({ session_id: sid!, limit: 12 }),
    enabled: !!sid,
    refetchInterval: 5000,
  });

  // Keep the playlist URL stable per epoch; only replace it when the epoch changes or the player asks for a fresh token.
  const [src, setSrc] = useState<{ key: string; url: string } | null>(null);
  const st = status.data;
  const epochKey = st?.live && st.playlist_ready && st.playlist_url ? `${sid}:${st.epoch}` : null;
  useEffect(() => {
    if (!epochKey) {
      setSrc(null);
      return;
    }
    setSrc((cur) => (cur?.key === epochKey ? cur : { key: epochKey, url: st!.playlist_url! }));
  }, [epochKey, st]);
  const refreshToken = async () => {
    const fresh = await qc.fetchQuery({ queryKey: ["stream", sid], queryFn: () => api.streamStatus(sid!), staleTime: 0 });
    if (fresh.live && fresh.playlist_url) setSrc({ key: `${sid}:${fresh.epoch}`, url: `${fresh.playlist_url}&r=${Date.now()}` });
  };

  // WebRTC is the live transport; HLS is used only when the server reports this session as "hls-fallback".
  const rtcEnabled = !!session && !session.is_demo && session.status !== "ended" && !!st && st.transport !== "hls-fallback";
  const { client, snap } = useOperatorRtc(sid, rtcEnabled);
  const rtcMode = rtcEnabled && !!client && !!snap;

  const [player, setPlayer] = useState<PlayerStats | null>(null);
  const hlsState = streamState(st);
  const state = rtcMode ? { label: CONN_UI[snap.conn].label } : hlsState;
  const [announce, setAnnounce] = useState("");
  const prevLabel = useRef(state.label);
  useEffect(() => {
    if (prevLabel.current !== state.label) {
      prevLabel.current = state.label;
      setAnnounce(`Stream status: ${state.label}`);
    }
  }, [state.label]);

  const sessionNotices = useMemo(() => notices.filter((n) => n.session_id === sid), [notices, sid]);
  const latestNotice = sessionNotices[0];
  const sessionCues = useMemo(() => obstacleCues.filter((c) => c.session_id === sid).slice(0, 5), [obstacleCues, sid]);
  useEffect(() => {
    if (latestNotice) setAnnounce(`Proactive notice: ${latestNotice.text}`);
  }, [latestNotice]);
  const rejectedLog = useMemo(() => activity.filter((a) => a.type === "frame_rejected" && a.session_id === sid).length, [activity, sid]);
  const stage = sid ? stages[sid] : undefined;
  const openFrame = useOpenFrame();

  const rejected = st?.analysis.rejected ?? {};
  const rejectedTotal = Object.values(rejected).reduce((a, b) => a + b, 0);

  return (
    <>
      <PageHeader
        title="Live"
        description="The phone camera as received by this server over WebRTC (HLS only as a fallback), a voice call with the user, and what the analysis pipeline is doing."
        actions={
          <div className="flex items-center gap-2">
            <label htmlFor={selectId} className="text-sm text-muted">
              Session
            </label>
            <select
              id={selectId}
              className="field min-w-[16rem]"
              value={sid ?? ""}
              onChange={(e) => {
                const p = new URLSearchParams(params);
                p.set("session", e.target.value);
                setParams(p);
                setPlayer(null);
              }}
              disabled={!sessions.data?.length}
            >
              {!sessions.data?.length && <option value="">No sessions</option>}
              {sessions.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.status === "live" ? "● " : ""}
                  {sessionName(s)}
                  {s.is_demo ? " (demo)" : ""}
                </option>
              ))}
            </select>
          </div>
        }
      />
      <LiveRegion message={announce} />

      {sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : sessions.isPending ? (
        <Skeleton className="aspect-video w-full max-w-4xl" />
      ) : !sid ? (
        <EmptyState title="No sessions yet" icon={<Radio className="h-6 w-6" />}>
          Pair a phone under Devices & Sessions and start a session in the mobile app. The live video will appear here.
        </EmptyState>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] xl:grid-rows-[auto_1fr]">
          {/* Order on narrow screens: video, call + processing, recent frames. On xl: two columns. */}
          <div className="min-w-0 xl:col-start-1 xl:row-start-1">
            <Panel
              title={session ? sessionName(session) : "Stream"}
              description={session ? `${session.language.toUpperCase()} · proactive notices ${session.proactive_enabled ? "on" : "off"}${session.is_demo ? " · demo session (seeded, never live)" : ""}` : undefined}
              actions={
                rtcMode ? (
                  <ConnBadge conn={snap.conn} />
                ) : (
                  <Badge tone={hlsState.tone} dot pulse={hlsState.pulse}>
                    {hlsState.label}
                  </Badge>
                )
              }
              bodyClassName={rtcMode ? "p-4" : "p-0"}
            >
              {rtcMode ? (
                <RtcVideo client={client} snap={snap} status={st} label={`Live camera video from ${session ? sessionName(session) : "the phone"}`} />
              ) : (
                <>
                {src ? (
                  <div className="p-4">
                    <HlsPlayer key={src.key} src={src.url} label={`Live camera stream from ${session ? sessionName(session) : "the phone"}`} onStats={setPlayer} onFatal={() => void refreshToken()} />
                  </div>
                ) : (
                  <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 bg-surface-2 p-6 text-center">
                    <VideoOff aria-hidden="true" className="h-8 w-8 text-muted" />
                    <p className="font-medium">{st?.live ? "Waiting for the first video segment…" : "No live video for this session"}</p>
                    <p className="max-w-md text-sm text-muted">
                      {st?.live
                        ? "The phone is connected; the server is packaging the first HLS segment (usually a few seconds)."
                        : st?.session_status === "ended"
                          ? "This session has ended. Its remembered frames remain available in the timeline until they expire."
                          : "Start streaming from the mobile app. This page updates automatically."}
                    </p>
                  </div>
                )}
                <dl className="grid grid-cols-2 gap-5 border-t border-border px-5 py-4 md:grid-cols-4">
                  <Stat
                    label="Player delay (measured)"
                    value={player?.measuredDelayMs != null ? fmtMs(player.measuredDelayMs) : "—"}
                    hint={player?.measuredDelayMs != null ? "now − timestamp of frame on screen" : src ? "waiting for segment timestamps" : "not playing"}
                  />
                  <Stat label="Ingest lag (server-reported)" value={st?.ingest_lag_ms != null ? fmtMs(st.ingest_lag_ms) : "—"} hint="phone capture → server, clock-corrected" />
                  <Stat label="Connected for" value={st?.connected_for_s != null ? fmtDuration(st.connected_for_s) : "—"} hint={st?.heartbeat_age_s != null ? `heartbeat ${fmtNum(st.heartbeat_age_s)} s ago` : undefined} />
                  <Stat
                    label="Player"
                    value={player ? humanize(player.state) : "—"}
                    tone={player?.state === "error" ? "danger" : player?.state === "stalled" ? "warning" : undefined}
                    hint={player ? `${player.engine}${player.liveEdgeLatencyS != null ? ` · ${fmtNum(player.liveEdgeLatencyS)} s behind live edge` : ""}` : undefined}
                  />
                </dl>
                {player?.error && (
                  <div className="px-5 pb-4">
                    <Alert tone="warning" title="Playback problem">
                      {player.error}.{player.error.startsWith("This browser") ? "" : " Requesting a fresh stream link automatically."}
                    </Alert>
                  </div>
                )}
                </>
              )}
            </Panel>
          </div>

          <div className="space-y-6 xl:col-start-2 xl:row-start-1 xl:row-span-2">
            {rtcMode && (
              <Panel
                title="Voice call with the user"
                description="Two-way human audio over WebRTC, relayed only while a call is accepted"
              >
                <CallPanel client={client} snap={snap} />
              </Panel>
            )}
            <Panel title="Processing" description="Frame analysis pipeline (shared by all sessions)">
              {status.isError ? (
                <ErrorState error={status.error} onRetry={() => void status.refetch()} />
              ) : !st ? (
                <Skeleton className="h-40 w-full" />
              ) : (
                <div className="space-y-5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted">Current stage</span>
                    <Badge tone={st.analysis_stage === "idle" ? "neutral" : "info"} dot pulse={st.analysis_stage !== "idle"}>
                      {humanize(st.analysis_stage || "idle")}
                    </Badge>
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted">Analysis queue</span>
                      <span className="font-medium tabular-nums">{st.analysis_queue} waiting</span>
                    </div>
                  </div>
                  {stage && (
                    <Alert tone="info" title={`Answering: ${humanize(stage.stage)}`}>
                      {stage.text ? `“${stage.text}”` : "A question is being processed."}
                    </Alert>
                  )}
                  <dl className="grid grid-cols-3 gap-4 border-t border-border pt-4">
                    <Stat label="Kept" value={st.analysis.kept} />
                    <Stat label="Refreshed" value={st.analysis.refreshed} hint="same view seen again" />
                    <Stat label="Rejected" value={rejectedTotal} />
                    <Stat label="Sampled" value={st.analysis.sampled} />
                    <Stat label="Dropped" value={st.analysis.dropped} tone={st.analysis.dropped ? "warning" : undefined} hint="queue full" />
                    <Stat label="Failed" value={st.analysis.failed} tone={st.analysis.failed ? "danger" : undefined} />
                  </dl>
                  {rejectedTotal > 0 && (
                    <div>
                      <p className="mb-2 text-sm font-semibold text-text">Rejection reasons</p>
                      <ul className="flex flex-wrap gap-1.5">
                        {Object.entries(rejected).map(([k, v]) => (
                          <li key={k} className="chip">
                            {humanize(k)} · {v}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <KeyValues
                    className="border-t border-border pt-4"
                    items={[
                      ["Avg. analysis", fmtMs(st.analysis.avg_analysis_ms)],
                      ["Last analysis", fmtMs(st.analysis.last_analysis_ms)],
                      ["Stream format", st.mime ?? "—"],
                      ["Reconnects", st.reconnects ?? 0],
                      ...Object.entries(st.pipeline ?? {}).map(([k, v]) => [pipelineLabel(k), typeof v === "number" && !Number.isInteger(v) ? fmtNum(v, 2) : (v ?? "—")] as [string, string | number]),
                    ]}
                  />
                  {rejectedLog > 0 && <p className="text-xs text-muted">{rejectedLog} rejection event(s) received while this page was open.</p>}
                  {(st.ffmpeg_errors?.length ?? 0) > 0 && (
                    <Alert tone="warning" title="Decoder messages">
                      <ul className="space-y-1 font-mono text-xs">
                        {st.ffmpeg_errors!.map((e, i) => (
                          <li key={i} className="break-all">
                            {e}
                          </li>
                        ))}
                      </ul>
                    </Alert>
                  )}
                </div>
              )}
            </Panel>

            <Panel title="Proactive notices" description="Opt-in spoken observations sent to the phone. Received while this page is open.">
              {sessionNotices.length === 0 ? (
                <EmptyState title="No notices" icon={<BellRing className="h-5 w-5" />}>
                  {session?.proactive_enabled ? "Notices appear when a door-like object or new readable text is observed." : "Proactive notices are off for this session (opt-in on the phone)."}
                </EmptyState>
              ) : (
                <ol className="space-y-3">
                  {sessionNotices.map((n, i) => (
                    <li key={`${n.frame_id}-${i}`} className="rounded-md border border-border p-3">
                      <div className="flex items-center justify-between gap-2 text-xs text-muted">
                        <span>
                          {humanize(n.kind)} · {n.language.toUpperCase()}
                        </span>
                        <time dateTime={n.ts}>{fmtTime(n.ts)}</time>
                      </div>
                      <p className="mt-1 text-sm">{n.text}</p>
                      <div className="mt-2 flex items-center justify-between text-xs">
                        <span className="text-muted">confidence {fmtNum(n.confidence, 2)}</span>
                        <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => openFrame(n.frame_id)}>
                          View frame
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>

            <Panel title="Obstacle warnings" description="Last warnings sent to the phone (opt-in on the phone). Received while this page is open.">
              {sessionCues.length === 0 ? (
                <EmptyState title="No obstacle warnings" icon={<TriangleAlert className="h-5 w-5" />}>
                  Warnings appear here when the phone user has them on and something seems close.
                </EmptyState>
              ) : (
                <ol className="space-y-2" aria-label="Recent obstacle warnings">
                  {sessionCues.map((c, i) => (
                    <li key={`${c.ts}-${i}`} className="rounded-md border border-border p-3">
                      <div className="flex items-center justify-between gap-2 text-xs text-muted">
                        <span>{c.level === 2 ? "Stop" : "Careful"}{c.position ? ` · ${humanize(c.position)}` : ""}</span>
                        <time dateTime={c.ts}>{fmtTime(c.ts)}</time>
                      </div>
                      <p className="mt-1 text-sm">{c.text ?? `Something may be close ${c.position ?? "ahead"}.`}</p>
                    </li>
                  ))}
                </ol>
              )}
            </Panel>
          </div>
          <div className="min-w-0 self-start xl:col-start-1 xl:row-start-2">
            <Panel title="Recently remembered" description="Frames this session kept after selection (sharp, new or with text)">
              {recent.isPending ? (
                <Skeleton className="h-28 w-full" />
              ) : recent.isError ? (
                <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />
              ) : recent.data.items.length === 0 ? (
                <p className="text-sm text-muted">No frames kept for this session yet.</p>
              ) : (
                <ul className="flex snap-x gap-3 overflow-x-auto pb-2" aria-label="Recent frames, newest first">
                  {recent.data.items.map((f) => (
                    <li key={f.id} className="w-44 shrink-0 snap-start">
                      <FrameCard frame={f} compact />
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
