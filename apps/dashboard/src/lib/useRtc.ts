import type { StreamStatus } from "@wol/shared-types";
import { wsUrl } from "@wol/shared-types";
import { useEffect, useState, useSyncExternalStore } from "react";
import { currentToken } from "./api";
import { OperatorRtc, type CallSnapshot, type PhonePresence, type RtcSnapshot } from "./rtc";

/** Fields the backend adds to GET /sessions/{id}/stream for WebRTC (not yet in @wol/shared-types). */
export interface RtcStreamInfo {
  transport?: "webrtc" | "hls-fallback";
  rtc?: {
    transport?: string;
    phone: PhonePresence | null;
    operators: number;
    call: CallSnapshot | null;
    video_frames_in?: number;
    frames_sampled?: number;
    startup_s?: number | null;
    viewer_video?: { forwarded: number; placeholder: number; dropped: number }[];
  };
}
export type StreamStatusRtc = StreamStatus & RtcStreamInfo;

const noopSubscribe = () => () => undefined;
const nullSnapshot = () => null;

/** Test seam: replace how OperatorRtc instances are built (unit tests inject mocked deps). */
export const rtcFactory = {
  create: (sessionId: string) =>
    new OperatorRtc({ sessionId, url: wsUrl("/api/v1/rtc/signal"), getToken: currentToken }),
};

/**
 * One operator WebRTC connection for `sessionId` while `enabled`. Everything (peer connection, signaling,
 * microphone) is released when the session changes, `enabled` turns false or the component unmounts.
 */
export function useOperatorRtc(
  sessionId: string | null,
  enabled: boolean,
): { client: OperatorRtc | null; snap: RtcSnapshot | null } {
  const [client, setClient] = useState<OperatorRtc | null>(null);
  useEffect(() => {
    if (!sessionId || !enabled) {
      setClient(null);
      return;
    }
    const c = rtcFactory.create(sessionId);
    setClient(c);
    c.start();
    return () => c.stop();
  }, [sessionId, enabled]);
  const snap = useSyncExternalStore(client?.subscribe ?? noopSubscribe, client?.getSnapshot ?? nullSnapshot);
  return { client, snap };
}
