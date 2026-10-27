import Hls from "hls.js";
import { useEffect, useRef, useState } from "react";

export interface PlayerStats {
  state: "idle" | "loading" | "playing" | "stalled" | "error";
  /** Date.now() - hls.playingDate (EXT-X-PROGRAM-DATE-TIME of the frame on screen). Null when unavailable. */
  measuredDelayMs: number | null;
  /** hls.js latency estimate relative to the live edge, seconds. */
  liveEdgeLatencyS: number | null;
  currentTime: number;
  error: string | null;
  engine: "hls.js" | "native" | "none";
}

/**
 * Live HLS player. `src` must stay stable for a stream epoch (the URL carries a signed token; reloading on each
 * status poll would restart playback). On fatal network errors the parent is asked for a fresh URL via onFatal.
 */
export function HlsPlayer({ src, label, onStats, onFatal }: { src: string; label: string; onStats?: (s: PlayerStats) => void; onFatal?: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [engine, setEngine] = useState<PlayerStats["engine"]>("none");
  const statsCb = useRef(onStats);
  statsCb.current = onStats;
  const fatalCb = useRef(onFatal);
  fatalCb.current = onFatal;
  const errRef = useRef<string | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    errRef.current = null;
    let hls: Hls | null = null;
    if (Hls.isSupported()) {
      hls = new Hls({
        lowLatencyMode: true,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 6,
        maxLiveSyncPlaybackRate: 1.25,
        backBufferLength: 10,
        manifestLoadingMaxRetry: 6,
        levelLoadingMaxRetry: 6,
        fragLoadingMaxRetry: 6,
      });
      hlsRef.current = hls;
      setEngine("hls.js");
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR || data.details === Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR) {
          // Not recoverable by retrying: e.g. Chromium builds without H.264. Say so instead of looping.
          errRef.current = "This browser cannot decode the stream's H.264 video. Use Chrome, Edge or Safari";
          return;
        }
        errRef.current = `${data.type}: ${data.details}`;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls?.recoverMediaError();
        else fatalCb.current?.();
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void video.play().catch(() => undefined);
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      setEngine("native");
      video.src = src;
      void video.play().catch(() => undefined);
    } else {
      errRef.current = "This browser cannot play HLS video.";
    }
    return () => {
      hls?.destroy();
      hlsRef.current = null;
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);

  useEffect(() => {
    let lastT = -1;
    let stalledTicks = 0;
    const t = setInterval(() => {
      const v = videoRef.current;
      if (!v) return;
      const hls = hlsRef.current;
      const pd = hls?.playingDate ?? (v as HTMLVideoElement & { getStartDate?: () => Date }).getStartDate?.();
      let measured: number | null = null;
      if (hls?.playingDate) measured = Date.now() - hls.playingDate.getTime();
      else if (pd && !Number.isNaN(pd.getTime()) && engine === "native") measured = Date.now() - (pd.getTime() + v.currentTime * 1000);
      const advancing = v.currentTime > lastT + 0.05;
      stalledTicks = advancing ? 0 : stalledTicks + 1;
      lastT = v.currentTime;
      const state: PlayerStats["state"] = errRef.current
        ? "error"
        : v.currentTime === 0 && v.readyState < 2
          ? "loading"
          : stalledTicks >= 3
            ? "stalled"
            : "playing";
      statsCb.current?.({
        state,
        measuredDelayMs: measured !== null && measured > -5000 && measured < 600000 ? Math.round(measured) : null,
        liveEdgeLatencyS: hls && Number.isFinite(hls.latency) ? hls.latency : null,
        currentTime: v.currentTime,
        error: errRef.current,
        engine,
      });
    }, 1000);
    return () => clearInterval(t);
  }, [engine]);

  return (
    <video
      ref={videoRef}
      data-testid="live-video"
      aria-label={label}
      muted
      playsInline
      autoPlay
      controls
      className="aspect-video w-full rounded-md bg-black"
    />
  );
}
