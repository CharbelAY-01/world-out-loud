import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fmtDateTime, fmtMs, fmtTime } from "../lib/format";

export interface Point {
  t: string;
  ms: number;
  /** Secondary encoding: hollow marker (e.g. abstained answer). Never conveyed by colour alone. */
  hollow?: boolean;
  note?: string;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

/**
 * Single-series time chart of real measurements: 2px line, 8px markers, recessive grid, hover tooltip,
 * plus a data table alternative (details/summary) so the numbers are never chart-only.
 */
export function LatencyChart({ points, label, hollowLabel, height = 220 }: { points: Point[]; label: string; hollowLabel?: string; height?: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  // Draw in CSS pixels (viewBox = rendered width) so text and marks keep their specified sizes at any width.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const pad = { l: 56, r: 16, t: 12, b: 28 };
  const tableId = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const data = useMemo(() => points.map((p) => ({ ...p, x: new Date(p.t).getTime() })).sort((a, b) => a.x - b.x), [points]);
  const xMin = data[0]?.x ?? 0;
  const xMax = data[data.length - 1]?.x ?? 1;
  const yMax = niceMax(Math.max(...data.map((d) => d.ms), 1) * 1.05);
  const sx = (x: number) => pad.l + (xMax === xMin ? (W - pad.l - pad.r) / 2 : ((x - xMin) / (xMax - xMin)) * (W - pad.l - pad.r));
  const sy = (y: number) => pad.t + (1 - y / yMax) * (H - pad.t - pad.b);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const path = data.map((d, i) => `${i ? "L" : "M"}${sx(d.x).toFixed(1)},${sy(d.ms).toFixed(1)}`).join("");
  const h = hover !== null ? data[hover] : undefined;

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg || !data.length) return;
    const r = svg.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    let bd = Infinity;
    data.forEach((d, i) => {
      const dd = Math.abs(sx(d.x) - x);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <figure>
      <div className="relative" ref={wrapRef}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" height={H} className="block" role="img" aria-label={`${label}: ${data.length} measurements. A data table follows.`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={W - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--wol-border)" strokeWidth={1} />
              <text x={pad.l - 8} y={sy(t) + 4} textAnchor="end" fontSize={11} fill="var(--wol-text-muted)">
                {t === 0 ? "0" : fmtMs(t)}
              </text>
            </g>
          ))}
          {data.length > 0 && (
            <>
              <text x={pad.l} y={H - 8} fontSize={11} fill="var(--wol-text-muted)">
                {fmtTime(data[0]!.t)}
              </text>
              <text x={W - pad.r} y={H - 8} fontSize={11} textAnchor="end" fill="var(--wol-text-muted)">
                {fmtTime(data[data.length - 1]!.t)}
              </text>
            </>
          )}
          {data.length > 1 && <path d={path} fill="none" stroke="var(--wol-primary)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" opacity={0.55} />}
          {h && <line x1={sx(h.x)} x2={sx(h.x)} y1={pad.t} y2={H - pad.b} stroke="var(--wol-border-strong)" strokeDasharray="3 3" />}
          {data.map((d, i) => (
            <circle
              key={i}
              cx={sx(d.x)}
              cy={sy(d.ms)}
              r={hover === i ? 5.5 : 4}
              fill={d.hollow ? "var(--wol-surface)" : "var(--wol-primary)"}
              stroke={d.hollow ? "var(--wol-primary)" : "var(--wol-surface)"}
              strokeWidth={2}
            />
          ))}
          <rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
        </svg>
        {h && (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-sm border border-border bg-surface px-2.5 py-1.5 text-xs shadow-2"
            style={{ left: `${(sx(h.x) / W) * 100}%`, top: 0 }}
            aria-hidden="true"
          >
            <p className="font-semibold tabular-nums">{fmtMs(h.ms)}</p>
            <p className="text-muted">{fmtTime(h.t)}</p>
            {h.note && <p className="text-muted">{h.note}</p>}
          </div>
        )}
      </div>
      {hollowLabel && (
        <figcaption className="mt-2 flex items-center gap-4 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden="true">
              <circle cx="5" cy="5" r="4" fill="var(--wol-primary)" />
            </svg>
            Answered
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" aria-hidden="true">
              <circle cx="5" cy="5" r="3.5" fill="var(--wol-surface)" stroke="var(--wol-primary)" strokeWidth="1.5" />
            </svg>
            {hollowLabel}
          </span>
        </figcaption>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs font-medium text-muted">Show data table ({data.length} rows)</summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <table className="table-base" id={tableId}>
            <caption className="wol-sr-only">{label}</caption>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Duration</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {[...data].reverse().map((d, i) => (
                <tr key={i}>
                  <td>{fmtDateTime(d.t)}</td>
                  <td className="tabular-nums">{fmtMs(d.ms)}</td>
                  <td className="text-muted">{d.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
