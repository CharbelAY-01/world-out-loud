import { connectEvents, type LiveEvent } from "@wol/shared-types";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tokenStore } from "./api";

export type EventsState = "connecting" | "open" | "closed";
export type NoticeEvent = Extract<LiveEvent, { type: "proactive_notice" }>;
export type ActivityEvent = Exclude<LiveEvent, { type: "hello" } | { type: "pong" }>;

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
    () => ({ state, notices, activity, stages, newFrames, resetNewFrames: () => setNewFrames(0) }),
    [state, notices, activity, stages, newFrames],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEvents(): EventsValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useEvents outside EventsProvider");
  return v;
}
