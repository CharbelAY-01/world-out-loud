import type { DetectionOut, OcrSpan } from "@wol/shared-types";

/**
 * SVG overlay drawn in image pixel space (viewBox = frame size) so boxes stay aligned at any display size.
 * OCR boxes are dashed amber, detections solid blue/navy: line style + text label means colour is never the only cue.
 * The overlay is decorative for assistive tech; the same data is listed in the tables beside the image.
 */
export function BBoxOverlay({ width, height, ocr, detections }: { width: number; height: number; ocr: OcrSpan[]; detections: DetectionOut[] }) {
  const w = width || 1;
  const h = height || 1;
  const fs = Math.max(12, Math.round(w / 55));
  const sw = Math.max(2, w / 400);
  const box = (b: number[]) => {
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = b;
    return { x: x0 * w, y: y0 * h, width: Math.max(1, (x1 - x0) * w), height: Math.max(1, (y1 - y0) * h) };
  };
  const tag = (x: number, y: number, text: string, fill: string, ink: string, key: string) => {
    const tw = text.length * fs * 0.54 + fs * 0.8;
    const ty = y - fs * 1.4 < 0 ? y : y - fs * 1.4;
    return (
      <g key={key}>
        <rect x={x} y={ty} width={tw} height={fs * 1.4} rx={fs * 0.25} fill={fill} />
        <text x={x + fs * 0.4} y={ty + fs * 1.05} fontSize={fs} fontFamily="system-ui, sans-serif" fontWeight={600} fill={ink}>
          {text}
        </text>
      </g>
    );
  };
  return (
    <svg data-testid="bbox-overlay" aria-hidden="true" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
      {detections.map((d, i) => {
        const r = box(d.bbox);
        return (
          <g key={`d${i}`} data-kind="detection">
            <rect {...r} fill="none" stroke="#5b9cf5" strokeWidth={sw} />
            {tag(r.x, r.y, `${d.label} ${Math.round(d.score * 100)}%`, "#5b9cf5", "#06162e", `dt${i}`)}
          </g>
        );
      })}
      {ocr.map((s, i) => {
        const r = box(s.bbox);
        return (
          <g key={`o${i}`} data-kind="ocr">
            <rect {...r} fill="rgb(242 179 61 / 0.12)" stroke="#f2b33d" strokeWidth={sw} strokeDasharray={`${sw * 3} ${sw * 2}`} />
            {tag(r.x, r.y + r.height + fs * 1.45, s.text, "#f2b33d", "#0e1a2b", `ot${i}`)}
          </g>
        );
      })}
    </svg>
  );
}
