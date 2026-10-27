import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button, cx } from "@wol/ui";

/**
 * On/off toggle: the whole row is one real button with aria-pressed (no gesture-only switch).
 * Accessible name = the visible label; the hint is the description; the On/Off pill repeats the state visually.
 */
export function ToggleRow({
  label,
  hint,
  pressed,
  onChange,
  onText,
  offText,
  disabled,
}: {
  label: string;
  hint?: string;
  pressed: boolean;
  onChange: (v: boolean) => void;
  onText: string;
  offText: string;
  disabled?: boolean;
}) {
  const labelId = useId();
  const hintId = useId();
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-labelledby={labelId}
      aria-describedby={hint ? hintId : undefined}
      disabled={disabled}
      onClick={() => onChange(!pressed)}
      className="flex min-h-target w-full items-center justify-between gap-4 rounded-md py-3 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="min-w-0">
        <span id={labelId} className="block font-semibold text-text">
          {label}
        </span>
        {hint && (
          <span id={hintId} className="mt-0.5 block text-sm text-muted">
            {hint}
          </span>
        )}
      </span>
      <span
        aria-hidden="true"
        className={cx(
          "inline-flex min-h-[40px] min-w-[88px] shrink-0 items-center justify-center gap-2 rounded-full border-2 px-3 text-sm font-semibold transition-colors duration-fast",
          pressed ? "border-primary bg-primary text-on-primary" : "border-border-strong bg-surface text-text",
        )}
      >
        <span className={cx("inline-block h-2.5 w-2.5 rounded-full border-2 border-current", pressed && "bg-current")} />
        {pressed ? onText : offText}
      </span>
    </button>
  );
}

/** Radio group rendered as large segmented buttons. */
export function Segmented<T extends string | number>({
  legend,
  value,
  options,
  onChange,
  name,
}: {
  legend: string;
  value: T;
  options: { value: T; label: string; lang?: string }[];
  onChange: (v: T) => void;
  name: string;
}) {
  return (
    <fieldset className="py-2">
      <legend className="mb-2 font-semibold text-text">{legend}</legend>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${options.length > 3 ? 120 : 96}px, 1fr))` }}>
        {options.map((o) => {
          const checked = o.value === value;
          return (
            <label
              key={String(o.value)}
              lang={o.lang}
              className={cx(
                "relative flex min-h-target cursor-pointer items-center justify-center rounded-md border-2 px-3 text-center font-semibold transition-colors duration-fast",
                "has-[:focus-visible]:shadow-focus",
                checked ? "border-primary bg-primary text-on-primary" : "border-border-strong bg-surface text-text hover:bg-surface-2",
              )}
            >
              <input
                type="radio"
                className="wol-sr-only"
                name={name}
                checked={checked}
                onChange={() => onChange(o.value)}
              />
              {checked && (
                <svg aria-hidden="true" viewBox="0 0 16 16" className="mr-1.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M3 8.5l3.2 3L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
              {o.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Accessible modal confirmation: focus moves in, is trapped, Escape cancels, focus returns on close. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  danger,
  busy,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descId = useId();
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus(); // safest default for a destructive action
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Tab" && ref.current) {
        const f = ref.current.querySelectorAll<HTMLElement>("button:not([disabled])");
        if (!f.length) return;
        const first = f[0]!;
        const last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center">
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-md rounded-lg border border-border bg-surface p-5 shadow-2"
      >
        <h2 id={titleId} className="text-xl font-bold text-text">
          {title}
        </h2>
        <div id={descId} className="mt-2 text-base text-muted">
          {children}
        </div>
        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button ref={cancelRef} variant="secondary" size="lg" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? "danger" : "primary"} size="lg" onClick={onConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
