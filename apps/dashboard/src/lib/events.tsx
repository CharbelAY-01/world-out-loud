import { connectEvents, type LiveEvent } from "@wol/shared-types";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tokenStore } from "./api";

export type EventsState = "connecting" | "open" | "closed";
export type NoticeEvent = Extract<LiveEvent, { type: "proactive_notice" }>;
export type ActivityEvent = Exclude<LiveEvent, { type: "hello" } | { type: "pong" }>;
/** Human-call state per session (event `call_state`, published by the WebRTC room; not yet in shared-types). */
export interface CallEvent {
  type: "call_state";
  ts: string;
  session_id: string;
  state: "idle" | "ringing" | "active";
  initiator: "phone" | "operator" | null;
  duration_s: number | null;
  last_end_reason: string | null;
}
/** The phone user said "emergency" (event `emergency`, sent to admins by the WebRTC room; not yet in shared-types). */
export interface EmergencyEvent {
  type: "emergency";
  ts: string;
  session_id: string;
  location: { lat: number; lon: number; acc_m: number | null; heading: number | null; time: string } | null;
}
/** An obstacle warning sent to the phone (event `obstacle_cue`, admins only; not yet in shared-types). */
export interface ObstacleCueEvent {
  type: "obstacle_cue";
  ts: string;
  session_id: string;
  position?: string;
  level?: number;
  text?: string;
  source?: string;
  ttc_s?: number | null;
}
type StreamStatusEvent = Extract<LiveEvent, { type: "stream_status" }> & { transport?: string };

interface EventsValue {
  state: EventsState;
  /** Proactive notices received while this dashboard tab was open (newest first, capped). */
  notices: NoticeEvent[];
  /** Recent activity (newest first, capped) for live feeds. */
  activity: ActivityEvent[];
  /** Latest answer stage per session for questions in flight ("retrieving", "answering"...). */
  stages: Record<string, { queryId: string; stage: string; text?: string }>;
  /** Frames stored since the given timeline view was loaded (timeline shows a refresh prompt instead of jumping). */
  newFrames: number;
  resetNewFrames: () => void;
  /** Latest human-call state per session, received while this tab was open. */
  calls: Record<string, CallEvent>;
  /** Emergencies not yet acknowledged by this helper (newest first, one per session). */
  emergencies: EmergencyEvent[];
  /** "I have seen it": hides the emergency of that session until the user raises a new one. */
  dismissEmergency: (sessionId: string) => void;
  /** Obstacle warnings sent to phones while this tab was open (newest first, capped). */
  obstacleCues: ObstacleCueEvent[];
  /** Latest live transport per session from `stream_status` events ("webrtc" | "hls" ...), null when not live. */
  transports: Record<string, string | null>;
}

const Ctx = createContext<EventsValue | null>(null);
const MAX = 60;

/** Map an event to the query keys it makes stale. */
function keysFor(e: LiveEvent): QueryKey[] {
  switch (e.type) {
    case "frame_stored":
    case "frame_deleted":
      return [["frames", "latest"], ["sessions"], ["stream", e.session_id], ["diagnostics"], ["metrics"]];
    case "frame_rejected":
      return [["stream", e.session_id]];
    case "stream_status":
      return [["sessions"], ["devices"], ["stream", e.session_id], ["diagnostics"]];
    case "answer":
      return [["questions"], ["metrics"], ["sessions"]];
    case "session_updated":
      return [["sessions"]];
    case "call_state" as string:
      return [["stream", (e as { session_id: string }).session_id]];
    case "session_erased":
    case "retention_purge":
      return [["frames"], ["sessions"], ["questions"], ["metrics"], ["diagnostics"], ["retention"], ["search"]];
    default:
      return [];
  }
}

export function EventsProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [state, setState] = useState<EventsState>("connecting");
  const [notices, setNotices] = useState<NoticeEvent[]>([]);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [stages, setStages] = useState<EventsValue["stages"]>({});
  const [newFrames, setNewFrames] = useState(0);
  const [calls, setCalls] = useState<Record<string, CallEvent>>({});
  const [transports, setTransports] = useState<Record<string, string | null>>({});
  const [emergencies, setEmergencies] = useState<EmergencyEvent[]>([]);
  const [obstacleCues, setObstacleCues] = useState<ObstacleCueEvent[]>([]);
  const pending = useRef(new Map<string, QueryKey>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Coalesce invalidations: at most one refetch wave per second even when frames arrive quickly.
    const schedule = (keys: QueryKey[]) => {
      for (const k of keys) pending.current.set(JSON.stringify(k), k);
      if (flushTimer.current) return;
      flushTimer.current = setTimeout(() => {
        flushTimer.current = null;
        const ks = Array.from(pending.current.values());
        pending.current.clear();
        for (const k of ks) void qc.invalidateQueries({ queryKey: k });
      }, 1000);
    };

    const stop = connectEvents({
      getToken: () => tokenStore.get(),
      // "open" is only reported once the server accepted our token (hello), not on bare socket open.
      onState: (st) => st !== "open" && setState(st),
      onEvent: (e) => {
        if (e.type === "hello") {
          setState("open");
          return;
        }
        if (e.type === "pong") return;
        schedule(keysFor(e));
        if ((e.type as string) === "call_state") {
          const c = e as unknown as CallEvent;
          setCalls((m) => ({ ...m, [c.session_id]: c }));
        }
        if ((e.type as string) === "emergency") {
          const em = e as unknown as EmergencyEvent;
          setEmergencies((l) => [em, ...l.filter((x) => x.session_id !== em.session_id)]);
        }
        if ((e.type as string) === "obstacle_cue") {
          setObstacleCues((l) => [e as unknown as ObstacleCueEvent, ...l].slice(0, MAX));
        }
        if (e.type === "stream_status") {
          const ss = e as StreamStatusEvent;
          setTransports((m) => ({ ...m, [ss.session_id]: ss.live ? (ss.transport ?? "hls") : null }));
        }
        setActivity((a) => [e, ...a].slice(0, MAX));
        if (e.type === "frame_stored") setNewFrames((n) => n + 1);
        if (e.type === "proactive_notice") setNotices((n) => [e, ...n].slice(0, MAX));
        if (e.type === "question")
          setStages((s) => ({ ...s, [e.session_id]: { queryId: e.query_id, stage: "received", text: e.text } }));
        if (e.type === "answer_stage")
          setStages((s) => ({ ...s, [e.session_id]: { ...s[e.session_id], queryId: e.query_id, stage: e.stage } }));
        if (e.type === "answer")
          setStages((s) => {
            const n = { ...s };
            delete n[e.session_id];
            return n;
          });
      },
    });
    return () => {
      stop();
      if (flushTimer.current) clearTimeout(flushTimer.current);
    };
  }, [qc]);

  const value = useMemo<EventsValue>(
    () => ({
      state,
      notices,
      activity,
      stages,
      newFrames,
      resetNewFrames: () => setNewFrames(0),
      calls,
      emergencies,
      dismissEmergency: (sessionId: string) => setEmergencies((l) => l.filter((x) => x.session_id !== sessionId)),
      obstacleCues,
      transports,
    }),
    [state, notices, activity, stages, newFrames, calls, emergencies, obstacleCues, transports],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEvents(): EventsValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useEvents outside EventsProvider");
  return v;
}
