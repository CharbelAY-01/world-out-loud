import { useQuery } from "@tanstack/react-query";
import type { SessionOut } from "@wol/shared-types";
import { Badge } from "@wol/ui";
import { Phone, PhoneIncoming, Radio } from "lucide-react";
import { api } from "../lib/api";
import { useEvents } from "../lib/events";
import type { StreamStatusRtc } from "../lib/useRtc";

/** Live transport (WebRTC / HLS fallback) and human-call badges for a session, from the server's stream status. */
export function useSessionRtc(s: SessionOut) {
  const { calls } = useEvents();
  const q = useQuery({
    queryKey: ["stream", s.id],
    queryFn: async () => (await api.streamStatus(s.id)) as StreamStatusRtc,
    enabled: s.status === "live" || s.status === "interrupted",
    refetchInterval: 5000,
  });
  const ev = calls[s.id];
  const call =
    ev && (!q.dataUpdatedAt || Date.parse(ev.ts) > q.dataUpdatedAt) ? ev : (q.data?.rtc?.call ?? null);
  return { transport: q.data?.live ? q.data.transport : undefined, call };
}

export function RtcBadges({ session }: { session: SessionOut }) {
  const { transport, call } = useSessionRtc(session);
  return (
    <>
      {transport === "webrtc" && (
        <Badge tone="success">
          <Radio aria-hidden="true" className="h-3 w-3" />
          WebRTC
        </Badge>
      )}
      {transport === "hls-fallback" && <Badge tone="warning">HLS fallback</Badge>}
      {call?.state === "active" && (
        <Badge tone="accent" dot pulse>
          <Phone aria-hidden="true" className="h-3 w-3" />
          Call active
        </Badge>
      )}
      {call?.state === "ringing" && (
        <Badge tone="warning" dot pulse>
          <PhoneIncoming aria-hidden="true" className="h-3 w-3" />
          {call.initiator === "phone" ? "User asks to speak" : "Ringing"}
        </Badge>
      )}
    </>
  );
}
