import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeletionOut, FrameDetail } from "@wol/shared-types";
import { Alert, Badge, cx, Skeleton } from "@wol/ui";
import { Trash2 } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { flagLabel, fmtDateTime, fmtMs, fmtNum, fmtPct, humanize, localTimeZone, reasonLabel, shortId } from "../lib/format";
import { BBoxOverlay } from "./BBoxOverlay";
import { Btn, ConfirmDialog, ErrorState, KeyValues, Modal } from "./ui";

let opener: HTMLElement | null = null;

/** Open the frame detail drawer from anywhere (kept in the URL as ?frame=<id> so it is linkable and Back closes it). */
export function useOpenFrame() {
  const [params, setParams] = useSearchParams();
  return useCallback(
    (id: string) => {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const p = new URLSearchParams(params);
      p.set("frame", id);
      setParams(p);
    },
    [params, setParams],
  );
}

export function FrameDrawerHost() {
  const [params, setParams] = useSearchParams();
  const id = params.get("frame");
  const close = () => {
    const p = new URLSearchParams(params);
    p.delete("frame");
    setParams(p, { replace: true });
  };
  return (
    <Modal open={!!id} onOpenChange={(o) => !o && close()} side="right" returnFocusTo={() => opener} title={id ? `Frame ${shortId(id)}` : "Frame"} description="Stored frame, OCR text, detected objects and provenance">
      {id && <FrameDetailBody id={id} onDeleted={close} />}
    </Modal>
  );
}

type View = "original" | "enhanced" | "side";

export function FrameDetailBody({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["frame", id], queryFn: () => api.frame(id) });
  const [view, setView] = useState<View>("original");
  const [showOcr, setShowOcr] = useState(true);
  const [showDet, setShowDet] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [report, setReport] = useState<DeletionOut | null>(null);
  const del = useMutation({
    mutationFn: () => api.deleteFrame(id),
    onSuccess: (r) => {
      setReport(r);
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: ["frames"] });
      void qc.invalidateQueries({ queryKey: ["search"] });
      void qc.invalidateQueries({ queryKey: ["sessions"] });
      qc.removeQueries({ queryKey: ["frame", id] });
    },
  });
  const ocrId = useId();
  const detId = useId();

  if (report)
    return (
      <div className="space-y-4">
        <Alert tone="success" title="Frame deleted">
          Removed {report.frames} frame record, {report.files} media file(s) and {report.vectors} vector index entr{report.vectors === 1 ? "y" : "ies"}. It can no longer be
          retrieved or used as answer evidence.
        </Alert>
        <Btn variant="primary" onClick={onDeleted}>
          Close
        </Btn>
      </div>
    );
  if (q.isPending)
    return (
      <div className="space-y-4" role="status" aria-label="Loading frame">
        <Skeleton className="aspect-video w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const f: FrameDetail = q.data;
  const hasEnh = !!f.enhanced_url;
  const effectiveView: View = hasEnh ? view : "original";

  const image = (variant: "original" | "enhanced") => (
    <figure className="min-w-0">
      <div className="relative overflow-hidden rounded-md border border-border bg-black">
        <img
          src={(variant === "enhanced" ? f.enhanced_url : f.image_url) ?? ""}
          alt={`${variant === "enhanced" ? "Enhanced" : "Original"} frame captured ${fmtDateTime(f.captured_at)}${f.text_content ? `, text: ${f.text_content}` : ""}`}
          className="block h-auto w-full"
        />
        <BBoxOverlay width={f.width} height={f.height} ocr={showOcr ? f.ocr_spans : []} detections={showDet ? f.detections : []} />
      </div>
      <figcaption className="mt-1.5 text-xs text-muted">
        {variant === "enhanced" ? `Enhanced copy (${f.enhancement_ops.map(humanize).join(", ")})` : "Original as captured"}
      </figcaption>
    </figure>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="info">{reasonLabel(f.selection_reason)}</Badge>
        <Badge>{humanize(f.source)}</Badge>
        {f.quality_flags.map((fl) => (
          <Badge key={fl} tone="warning">
            {flagLabel(fl)}
          </Badge>
        ))}
        {hasEnh && <Badge tone="accent">Enhanced</Badge>}
        {f.faces_blurred > 0 && <Badge>{f.faces_blurred} face region(s) blurred</Badge>}
        {f.analysis_status !== "done" && <Badge tone={f.analysis_status === "failed" ? "danger" : "warning"}>Analysis {f.analysis_status}</Badge>}
        <span className="ml-auto text-sm text-muted">
          <time dateTime={f.captured_at}>{fmtDateTime(f.captured_at)}</time> <span className="text-xs">({localTimeZone})</span>
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <fieldset className="flex items-center gap-1 rounded-sm border border-border bg-surface-2 p-0.5">
          <legend className="wol-sr-only">Image version</legend>
          {(
            [
              ["original", "Original"],
              ["enhanced", "Enhanced"],
              ["side", "Side by side"],
            ] as const
          ).map(([v, label]) => (
            <label
              key={v}
              className={cx(
                "cursor-pointer rounded-[6px] px-3 py-1.5 text-xs font-medium has-[:focus-visible]:shadow-focus",
                effectiveView === v ? "bg-surface text-text shadow-1" : "text-muted",
                !hasEnh && v !== "original" && "cursor-not-allowed opacity-50",
              )}
            >
              <input type="radio" name="frame-view" value={v} checked={effectiveView === v} disabled={!hasEnh && v !== "original"} onChange={() => setView(v)} className="wol-sr-only" />
              {label}
            </label>
          ))}
        </fieldset>
        {!hasEnh && <span className="text-xs text-muted">No enhancement was needed for this frame.</span>}
        <div className="flex items-center gap-4 text-sm">
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={showOcr} onChange={(e) => setShowOcr(e.target.checked)} className="h-4 w-4 accent-[var(--wol-primary)]" />
            OCR boxes <span className="text-xs text-muted">(dashed)</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={showDet} onChange={(e) => setShowDet(e.target.checked)} className="h-4 w-4 accent-[var(--wol-primary)]" />
            Object boxes <span className="text-xs text-muted">(solid)</span>
          </label>
        </div>
      </div>

      {effectiveView === "side" ? (
        <div className="grid gap-4 md:grid-cols-2">
          {image("original")}
          {image("enhanced")}
        </div>
      ) : (
        image(effectiveView)
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-labelledby={ocrId}>
          <h3 id={ocrId} className="text-sm font-semibold">
            Text read (OCR) <span className="font-normal text-muted">· {f.ocr_spans.length}</span>
          </h3>
          {f.ocr_spans.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No readable text was found in this frame.</p>
          ) : (
            <table className="table-base mt-2">
              <thead>
                <tr>
                  <th scope="col">Text as read</th>
                  <th scope="col">Confidence</th>
                  <th scope="col">Lang.</th>
                  <th scope="col">Image</th>
                </tr>
              </thead>
              <tbody>
                {f.ocr_spans.map((s, i) => (
                  <tr key={i}>
                    <td className="font-mono">{s.text}</td>
                    <td className="tabular-nums">{s.confidence === null ? <span className="text-muted">not reported</span> : fmtPct(s.confidence, 1)}</td>
                    <td>{s.language ?? <span className="text-muted">—</span>}</td>
                    <td>{humanize(s.image_variant)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section aria-labelledby={detId}>
          <h3 id={detId} className="text-sm font-semibold">
            Objects detected <span className="font-normal text-muted">· {f.detections.length}</span>
          </h3>
          {f.detections.length === 0 ? (
            <p className="mt-2 text-sm text-muted">No objects passed the detection threshold. Detectors can miss things.</p>
          ) : (
            <table className="table-base mt-2">
              <thead>
                <tr>
                  <th scope="col">Label</th>
                  <th scope="col">Score</th>
                  <th scope="col">Model</th>
                </tr>
              </thead>
              <tbody>
                {f.detections.map((d, i) => (
                  <tr key={i}>
                    <td className="font-medium">{d.label}</td>
                    <td className="tabular-nums">{fmtPct(d.score, 1)}</td>
                    <td className="max-w-[14rem] truncate text-xs text-muted" title={d.model}>
                      {d.model}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-xs text-muted">People are only ever labelled generically (“person”). No face recognition or identification is performed.</p>
        </section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-labelledby={`${detId}-q`}>
          <h3 id={`${detId}-q`} className="mb-2 text-sm font-semibold">
            Quality metrics
          </h3>
          <KeyValues
            items={[
              ["Sharpness (Laplacian var.)", fmtNum(f.sharpness)],
              ["Brightness (0–255)", fmtNum(f.brightness)],
              ["Contrast (std. dev.)", fmtNum(f.contrast)],
              ["Novelty", fmtNum(f.novelty, 2)],
              ["Text score", fmtNum(f.text_score, 2)],
              ["Resolution", `${f.width} × ${f.height}`],
              ["Analysis time", fmtMs(f.analysis_ms)],
              ["Last seen", fmtDateTime(f.last_seen_at)],
              ["Enhancement", f.enhancement_ops.length ? f.enhancement_ops.map(humanize).join(", ") : "None"],
            ]}
          />
        </section>
        <section aria-labelledby={`${detId}-p`}>
          <h3 id={`${detId}-p`} className="mb-2 text-sm font-semibold">
            Provenance
          </h3>
          <KeyValues
            items={[
              ["Frame ID", <span className="font-mono text-xs">{f.id}</span>],
              ["Session", <span className="font-mono text-xs">{f.session_id}</span>],
              ...Object.entries(f.provenance).map(([k, v]) => [humanize(k), <ProvValue v={v} />] as [string, JSX.Element]),
            ]}
          />
        </section>
      </div>

      <div className="flex items-center justify-between gap-4 border-t border-border pt-4">
        <p className="text-xs text-muted">Deleting removes the image files, database rows and vector index entries for this frame.</p>
        <Btn variant="danger" icon={<Trash2 aria-hidden="true" className="h-4 w-4" />} onClick={() => setConfirm(true)}>
          Delete frame
        </Btn>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this frame?"
        confirmLabel="Delete permanently"
        onConfirm={() => del.mutate()}
        busy={del.isPending}
        error={del.error}
      >
        <p>
          The frame captured at <strong>{fmtDateTime(f.captured_at)}</strong> and its OCR text, detections and embeddings will be permanently removed. Past answers that used it
          will lose this evidence link.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function ProvValue({ v }: { v: unknown }) {
  if (v === null || v === undefined) return <>—</>;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return <span className="break-all text-xs">{String(v)}</span>;
  if (Array.isArray(v))
    return (
      <ul className="space-y-0.5">
        {v.map((x, i) => (
          <li key={i} className="break-all text-xs">
            {typeof x === "object" ? JSON.stringify(x) : String(x)}
          </li>
        ))}
      </ul>
    );
  return (
    <ul className="space-y-0.5">
      {Object.entries(v as Record<string, unknown>).map(([k, x]) => (
        <li key={k} className="break-all text-xs">
          <span className="text-muted">{humanize(k)}:</span> {typeof x === "object" ? JSON.stringify(x) : String(x)}
        </li>
      ))}
    </ul>
  );
}
