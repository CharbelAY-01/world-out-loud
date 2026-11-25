/**
 * Dashboard-specific building blocks on top of @wol/ui primitives.
 * Desktop density: controls are 36-40px tall (above the WCAG 2.2 24px target minimum).
 */
import * as Dialog from "@radix-ui/react-dialog";
import { Alert, Badge, cx, Skeleton, type Tone } from "@wol/ui";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
import { forwardRef, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { errorMessage } from "../lib/api";

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "accent";
const btnVariants: Record<BtnVariant, string> = {
  primary: "bg-primary text-on-primary hover:brightness-110 border border-transparent shadow-1",
  accent: "bg-accent text-on-accent hover:brightness-110 border border-transparent shadow-1",
  secondary: "bg-surface text-text border border-border hover:bg-surface-2 shadow-1",
  ghost: "bg-transparent text-text border border-transparent hover:bg-surface-2",
  danger:
    "bg-danger text-white hover:brightness-110 border border-transparent [:root[data-theme=dark]_&]:text-black [:root[data-theme=hc]_&]:text-black",
};

export interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: BtnVariant;
  size?: "sm" | "md";
  icon?: ReactNode;
  loading?: boolean;
}

export const Btn = forwardRef<HTMLButtonElement, BtnProps>(function Btn(
  { variant = "secondary", size = "md", icon, loading, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex shrink-0 select-none items-center justify-center gap-2 rounded-full font-medium",
        "transition-[transform,filter,background-color,opacity] duration-fast active:scale-[0.98]",
        "disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100",
        size === "sm" ? "min-h-[32px] px-3 text-xs" : "min-h-[40px] px-4 text-sm",
        btnVariants[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
});

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-3xl font-bold [text-wrap:balance]">{title}</h1>
        {description && <p className="mt-2 max-w-[65ch] text-base text-muted [text-wrap:pretty]">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
  headingLevel = 2,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  headingLevel?: 2 | 3;
}) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className={cx("wol-rise rounded-lg bg-surface shadow-1", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3 px-6 pb-1 pt-5">
          <div className="min-w-0">
            {title && (
              <H id={id} className="text-lg font-semibold">
                {title}
              </H>
            )}
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cx("px-6 pb-6 pt-4", !(title || actions) && "pt-6", bodyClassName)}>{children}</div>
    </section>
  );
}

export function ErrorState({ error, onRetry, title = "Could not load this data" }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <Alert
      tone="danger"
      title={title}
      action={
        onRetry && (
          <Btn size="sm" icon={<RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />} onClick={onRetry}>
            Try again
          </Btn>
        )
      }
    >
      {errorMessage(error)}
    </Alert>
  );
}

export function SkeletonRows({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx("space-y-3", className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "warning" | "danger" }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className={cx("mt-1 text-2xl font-semibold tabular-nums tracking-tight", tone === "warning" && "text-warning", tone === "danger" && "text-danger")}>
        {value}
      </dd>
      {hint && <dd className="mt-0.5 text-xs text-muted">{hint}</dd>}
    </div>
  );
}

export function KeyValues({ items, className }: { items: [ReactNode, ReactNode][]; className?: string }) {
  return (
    <dl className={cx("grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm", className)}>
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words font-medium tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SessionStatusBadge({ status, live }: { status: string; live?: boolean }) {
  if (live || status === "live")
    return (
      <Badge tone="success" dot pulse>
        Live
      </Badge>
    );
  const map: Record<string, [Tone, string]> = {
    created: ["info", "Waiting for stream"],
    interrupted: ["warning", "Interrupted"],
    ended: ["neutral", "Ended"],
  };
  const [tone, label] = map[status] ?? ["neutral", status];
  return (
    <Badge tone={tone} dot>
      {label}
    </Badge>
  );
}

export function ModeBadge({ mode }: { mode: string }) {
  const map: Record<string, [Tone, string]> = {
    evidence: ["info", "Evidence-only"],
    vlm: ["accent", "VLM"],
    refusal: ["warning", "Policy refusal"],
  };
  const [tone, label] = map[mode] ?? ["neutral", mode];
  return <Badge tone={tone}>{label}</Badge>;
}

/** Thumbnail with an honest fallback when the image is gone (deleted / expired token). */
export function Thumb({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return (
      <div className={cx("flex items-center justify-center bg-surface-2 text-xs text-muted", className)} role="img" aria-label={`${alt} (image unavailable)`}>
        No image
      </div>
    );
  return <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} className={cx("bg-surface-2 object-cover", className)} />;
}

/** Accessible modal dialog (focus trap, Escape, labelled) built on Radix. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  side = "center",
  wide,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  side?: "center" | "right";
  wide?: boolean;
  /** Element to focus when the dialog closes (for dialogs opened without a Radix Trigger). */
  returnFocusTo?: () => HTMLElement | null;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          onCloseAutoFocus={(e) => {
            const el = returnFocusTo?.();
            if (el && el.isConnected) {
              e.preventDefault();
              el.focus();
            }
          }}
          className={cx(
            "fixed z-50 flex flex-col border border-border bg-surface shadow-2 focus:outline-none",
            side === "right"
              ? "inset-y-0 right-0 w-full max-w-[min(100vw,960px)] md:rounded-l-lg"
              : cx("left-1/2 top-1/2 max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg", wide ? "max-w-2xl" : "max-w-md"),
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-0.5 text-sm text-muted">{description}</Dialog.Description>
              ) : (
                <Dialog.Description className="wol-sr-only">Dialog</Dialog.Description>
              )}
            </div>
            <Dialog.Close asChild>
              <Btn variant="ghost" size="sm" aria-label="Close dialog" icon={<X aria-hidden="true" className="h-4 w-4" />} />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Destructive confirmation. With `confirmWord`, the user must type it exactly before the action enables. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  confirmWord,
  onConfirm,
  busy,
  error,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  confirmWord?: string;
  onConfirm: () => void;
  busy?: boolean;
  error?: unknown;
}) {
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const ok = !confirmWord || typed.trim() === confirmWord;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped("");
        onOpenChange(o);
      }}
      title={title}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onConfirm();
        }}
        className="space-y-4"
      >
        <div className="flex gap-3 text-sm">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
          <div className="space-y-2">{children}</div>
        </div>
        {confirmWord && (
          <div>
            <label htmlFor={inputId} className="block text-sm font-medium">
              Type <span className="font-mono font-semibold">{confirmWord}</span> to confirm
            </label>
            <input
              id={inputId}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="field mt-1.5 w-full font-mono"
            />
          </div>
        )}
        {error ? <ErrorState error={error} title="The action failed" /> : null}
        <div className="flex justify-end gap-2 pt-1">
          <Dialog.Close asChild>
            <Btn>Cancel</Btn>
          </Dialog.Close>
          <Btn type="submit" variant="danger" disabled={!ok} loading={busy}>
            {confirmLabel}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function Field({ label, htmlFor, hint, error, children, className }: { label: string; htmlFor: string; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="block text-xs font-medium text-muted">
        {label}
      </label>
      <div className="mt-1">{children}</div>
      {hint && !error && <p className="mt-1 text-xs text-muted">{hint}</p>}
      {error && (
        <p className="mt-1 text-xs font-medium text-danger" id={`${htmlFor}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

/** Horizontal bar for a 0..1 score (with numeric label, never bar alone). */
export function ScoreBar({ label, value, max = 1 }: { label: string; value: number; max?: number }) {
  const pct = Math.max(0, Math.min(1, value / max)) * 100;
  return (
    <div className="grid grid-cols-[7.5rem_1fr_3rem] items-center gap-3 text-xs">
      <span className="truncate text-muted">{label}</span>
      <span className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        <span className="block h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </span>
      <span className="text-right font-medium tabular-nums">{value.toFixed(2)}</span>
    </div>
  );
}

/** Horizontally scrollable table wrapper: keyboard-focusable and labelled so it can be scrolled without a mouse. */
export function ScrollX({ label, children }: { label: string; children: ReactNode }) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={label}>
      {children}
    </div>
  );
}
