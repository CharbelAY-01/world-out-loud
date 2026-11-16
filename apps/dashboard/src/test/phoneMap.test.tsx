import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// jsdom has no SVGSVGElement.createSVGRect, which Leaflet checks (at import) to decide it can draw SVG.
vi.hoisted(() => {
  const proto = window.SVGSVGElement.prototype as unknown as { createSVGRect?: () => object };
  proto.createSVGRect ??= () => ({ x: 0, y: 0, width: 0, height: 0 });
});
import { PhoneMap } from "../components/PhoneMap";
import { GoogleMapEmbed, metresBetween } from "../components/GoogleMapEmbed";
import { LocationCard } from "../components/WebRtcLive";
import type { PhoneLocation } from "../lib/rtc";

const at = (lat: number, lon: number, heading: number | null = 90): PhoneLocation => ({
  lat,
  lon,
  acc_m: 12,
  heading,
  time: new Date().toISOString(),
});

describe("PhoneMap", () => {
  it("draws the shared position on an OpenStreetMap map and keeps following it", () => {
    const { rerender, container } = render(<PhoneMap loc={at(33.8617, 35.5228)} />);
    const region = screen.getByRole("region", { name: /map of the phone user's shared position/i });
    expect(region.classList.contains("leaflet-container")).toBe(true);
    expect(container.querySelector(".leaflet-control-attribution")?.textContent).toMatch(/OpenStreetMap/);
    // dot, accuracy circle, facing line (trail starts with one point) are drawn as vector paths
    expect(container.querySelectorAll("path.leaflet-interactive").length).toBeGreaterThanOrEqual(3);
    rerender(<PhoneMap loc={at(33.8619, 35.523, null)} />);
    expect(screen.queryByRole("button", { name: /re-centre/i })).toBeNull();
  });

  it("stops following when the helper pans (arrow keys), and offers to re-centre", () => {
    // (no position update first: Leaflet ignores arrow keys while its own pan animation runs)
    const { container } = render(<PhoneMap loc={at(33.8617, 35.5228)} />);
    expect(screen.queryByRole("button", { name: /re-centre/i })).toBeNull();
    const box = container.querySelector(".leaflet-container") as HTMLElement;
    fireEvent.focus(box);
    fireEvent.keyDown(document, { key: "ArrowRight", keyCode: 39 }); // Leaflet listens on document once focused
    fireEvent.click(screen.getByRole("button", { name: /re-centre on the user/i }));
    expect(screen.queryByRole("button", { name: /re-centre/i })).toBeNull();
  });

  it("location card links the same position to Google Maps (keyless Maps URL) and OpenStreetMap", () => {
    render(<LocationCard loc={at(33.86171, 35.52281)} />);
    expect(screen.getByRole("link", { name: "Open in Google Maps" }).getAttribute("href")).toBe(
      "https://www.google.com/maps/search/?api=1&query=33.86171,35.52281",
    );
    expect(screen.getByRole("link", { name: "Open in OpenStreetMap" }).getAttribute("href")).toContain("mlat=33.86171");
  });

  it("Google Maps is the default view (keyless embed); the helper can switch to satellite or OpenStreetMap", () => {
    try {
      localStorage.removeItem("wol.mapView");
    } catch {
      /* ignore */
    }
    render(<LocationCard loc={at(33.86171, 35.52281)} />);
    const frame = screen.getByTitle(/google maps: the phone user's shared position/i);
    expect(frame.getAttribute("src")).toBe("https://maps.google.com/maps?q=33.86171,35.52281&z=18&t=m&output=embed");
    expect(screen.getByRole("button", { name: "Google Maps" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Google satellite" }));
    expect(screen.getByTitle(/google maps/i).getAttribute("src")).toContain("&t=k&");
    fireEvent.click(screen.getByRole("button", { name: /openstreetmap \(path & direction\)/i }));
    expect(screen.queryByTitle(/google maps/i)).toBeNull();
    expect(screen.getByTestId("phone-map")).toBeTruthy();
  });

  it("the Google map moves on real movement only (no reload for GPS jitter)", () => {
    expect(Math.round(metresBetween({ lat: 33.8617, lon: 35.5228 }, { lat: 33.8618, lon: 35.5228 }))).toBe(11);
    const { rerender } = render(<GoogleMapEmbed loc={at(33.8617, 35.5228)} type="road" />);
    const src = () => screen.getByTestId("google-map").getAttribute("src");
    rerender(<GoogleMapEmbed loc={at(33.86172, 35.52281)} type="road" />); // ~2 m
    expect(src()).toContain("q=33.8617,35.5228&");
    rerender(<GoogleMapEmbed loc={at(33.8619, 35.5228)} type="road" />); // ~22 m
    expect(src()).toContain("q=33.8619,35.5228&");
  });
});

