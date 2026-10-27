import type { FrameOut } from "@wol/shared-types";
import { cx } from "@wol/ui";
import { flagLabel, fmtTime, reasonLabel, uniqueLabels } from "../lib/format";
import { useOpenFrame } from "./FrameDrawer";
import { Thumb } from "./ui";

/** Timeline card. The whole card is one button that opens the detail drawer. */
export function FrameCard({ frame, compact }: { frame: FrameOut; compact?: boolean }) {
  const open = useOpenFrame();
  const labels = frame.label_list?.length ? frame.label_list : uniqueLabels(frame.labels);
  const enhanced = frame.enhancement_ops.length > 0 || !!frame.enhanced_url;
  const text = frame.text_content.trim();
  return (
    <button
      type="button"
      onClick={() => open(frame.id)}
      className="group flex w-full flex-col overflow-hidden rounded-md border border-border bg-surface text-left shadow-1 transition-[border-color] duration-fast hover:border-border-strong"
      aria-label={`Frame at ${fmtTime(frame.captured_at)}, ${reasonLabel(frame.selection_reason)}${text ? `, text “${text}”` : ""}${labels.length ? `, objects: ${labels.join(", ")}` : ""}. Open details`}
    >
      <div className="relative">
        <Thumb src={frame.image_url} alt="" className="aspect-video w-full" />
        <div className="absolute left-2 top-2 flex gap-1">
          {frame.quality_flags.map((f) => (
            <span key={f} className="rounded-[6px] bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-white">
              {flagLabel(f)}
            </span>
          ))}
          {enhanced && <span className="rounded-[6px] bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-on-accent">Enhanced</span>}
        </div>
      </div>
      <div className={cx("flex flex-1 flex-col gap-1.5", compact ? "p-2.5" : "p-3")}>
        <div className="flex items-center justify-between gap-2 text-xs">
          <time dateTime={frame.captured_at} className="whitespace-nowrap font-semibold tabular-nums text-text">
            {fmtTime(frame.captured_at)}
          </time>
          <span className="truncate text-muted">{reasonLabel(frame.selection_reason)}</span>
        </div>
        {!compact && (
          <>
            <p className={cx("line-clamp-2 min-h-[1.25rem] font-mono text-xs", text ? "text-text" : "text-muted")}>{text ? `“${text}”` : "No text read"}</p>
            {labels.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {labels.slice(0, 4).map((l) => (
                  <span key={l} className="chip">
                    {l}
                  </span>
                ))}
                {labels.length > 4 && <span className="chip">+{labels.length - 4}</span>}
              </div>
            )}
          </>
        )}
      </div>
    </button>
  );
}
