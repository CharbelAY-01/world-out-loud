import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { PhoneLocation } from "../lib/rtc";

/** Free OpenStreetMap tiles (usage policy: attribution, light interactive use; no bulk download). */
const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const TRAIL_MAX = 200;
const INK = "#12325c";
const AMBER = "#f2b33d";

/** Metres -> degrees of latitude / longitude at this latitude (good enough for a 30 m heading arrow). */
function offset(lat: number, lon: number, metres: number, bearingDeg: number): [number, number] {
  const b = (bearingDeg * Math.PI) / 180;
  const dLat = (metres * Math.cos(b)) / 111_320;
  const dLon = (metres * Math.sin(b)) / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lat + dLat, lon + dLon];
}

/**
 * Live map of the phone's shared position: dot, accuracy circle, facing direction and the recent trail.
 * Follows the person until the helper pans the map; "Re-centre" resumes following.
 */
export function PhoneMap({ loc }: { loc: PhoneLocation }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef<{ dot: L.CircleMarker; acc: L.Circle; facing: L.Polyline; trail: L.Polyline } | null>(
    null,
  );
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  followRef.current = follow;
  const auto = useRef(false); // true while the map moves itself, so only the helper's own pans stop following

  /** Move the map without it counting as the helper panning. */
  const moveTo = (fn: (m: L.Map) => void) => {
    const m = map.current;
    if (!m) return;
    auto.current = true;
    try {
      fn(m);
    } finally {
      auto.current = false;
    }
  };

  // create the map once
  useEffect(() => {
    if (!box.current || map.current) return;
    const m = L.map(box.current, { zoomControl: true, attributionControl: true }).setView(
      [loc.lat, loc.lon],
      17,
    );
    L.tileLayer(TILES, {
      maxZoom: 19,
      attribution: ATTRIBUTION,
      // The dashboard sends no Referer (Referrer-Policy: no-referrer), but OSM's tile policy requires one
      // from web apps and answers "Access blocked" without it. Tiles alone send the origin only
      // (https://host:port/), never the page path or session id.
      referrerPolicy: "strict-origin",
    }).addTo(m);
    const acc = L.circle([loc.lat, loc.lon], {
      radius: loc.acc_m ?? 0,
      color: AMBER,
      weight: 2,
      fillColor: AMBER,
      fillOpacity: 0.15,
    }).addTo(m);
    const trail = L.polyline([], { color: INK, weight: 3, opacity: 0.55, dashArray: "4 6" }).addTo(m);
    const facing = L.polyline([], { color: INK, weight: 4 }).addTo(m);
    const dot = L.circleMarker([loc.lat, loc.lon], {
      radius: 9,
      color: "#ffffff",
      weight: 3,
      fillColor: INK,
      fillOpacity: 1,
    })
      .bindTooltip("Phone user")
      .addTo(m);
    layers.current = { dot, acc, facing, trail };
    // mouse drag, touch, arrow keys or zoom-to-point by the helper: stop following
    m.on("movestart", () => {
      if (!auto.current) setFollow(false);
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
      layers.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once; updates below
  }, []);

  // move with every new fix
  useEffect(() => {
    const m = map.current;
    const l = layers.current;
    if (!m || !l) return;
    const here: [number, number] = [loc.lat, loc.lon];
    l.dot.setLatLng(here);
    l.acc.setLatLng(here).setRadius(loc.acc_m ?? 0);
    l.facing.setLatLngs(loc.heading === null ? [] : [here, offset(loc.lat, loc.lon, 30, loc.heading)]);
    const pts = l.trail.getLatLngs() as L.LatLng[];
    const last = pts[pts.length - 1];
    if (!last || last.lat !== loc.lat || last.lng !== loc.lon) {
      l.trail.setLatLngs([...pts, L.latLng(here)].slice(-TRAIL_MAX));
    }
    if (followRef.current) moveTo((mm) => mm.panTo(here, { animate: true }));
  }, [loc.lat, loc.lon, loc.acc_m, loc.heading]);

  const recentre = () => {
    setFollow(true);
    moveTo((m) => m.setView([loc.lat, loc.lon], Math.max(m.getZoom(), 16)));
  };

  return (
    <div className="space-y-2">
      <div
        ref={box}
        className="h-72 w-full overflow-hidden rounded-lg border"
        role="region"
        aria-label="Map of the phone user's shared position"
        data-testid="phone-map"
      />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>
          <span
            aria-hidden="true"
            className="mr-1 inline-block h-3 w-3 rounded-full border-2 border-white bg-[#12325c] align-middle"
          />
          position · line = facing · dashed = recent path · amber circle = accuracy
        </span>
        {!follow && (
          <button
            type="button"
            className="min-h-11 rounded-lg border px-3 font-medium text-text"
            onClick={recentre}
          >
            Re-centre on the user
          </button>
        )}
      </div>
    </div>
  );
}
