import { useEffect, useRef, useState } from "react";
import type { PhoneLocation } from "../lib/rtc";

export type GoogleMapType = "road" | "satellite";

/** Metres between two fixes (equirectangular; fine for the few-metre threshold below). */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180;
  const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k);
  const y = (b.lat - a.lat) * k;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/**
 * Google's keyless map embed (no API key, no billing account). The pin is Google's own marker at the
 * shared position; each new position reloads the frame, so it moves only after [moveM] metres or [everyS] s.
 * The helper's browser sends the coordinates to Google to draw it.
 */
export function googleEmbedUrl(lat: number, lon: number, type: GoogleMapType, zoom = 18): string {
  return `https://maps.google.com/maps?q=${lat},${lon}&z=${zoom}&t=${type === "satellite" ? "k" : "m"}&output=embed`;
}

export function GoogleMapEmbed({
  loc,
  type,
  moveM = 8,
  everyS = 20,
}: {
  loc: PhoneLocation;
  type: GoogleMapType;
  moveM?: number;
  everyS?: number;
}) {
  const [shown, setShown] = useState({ lat: loc.lat, lon: loc.lon });
  const shownAt = useRef(Date.now());

  useEffect(() => {
    const moved = metresBetween(shown, { lat: loc.lat, lon: loc.lon }) >= moveM;
    const stale = Date.now() - shownAt.current >= everyS * 1000;
    if ((moved || stale) && (loc.lat !== shown.lat || loc.lon !== shown.lon)) {
      setShown({ lat: loc.lat, lon: loc.lon });
      shownAt.current = Date.now();
    }
  }, [loc.lat, loc.lon, shown, moveM, everyS]);

  return (
    <iframe
      title="Google Maps: the phone user's shared position"
      src={googleEmbedUrl(shown.lat, shown.lon, type)}
      className="h-72 w-full rounded-lg border"
      loading="lazy"
      referrerPolicy="strict-origin"
      data-testid="google-map"
    />
  );
}
