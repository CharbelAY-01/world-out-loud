/**
 * Shared accessible primitives. App-specific components live in each app; keep this package small.
 * Styling uses Tailwind classes backed by the CSS-variable tokens (import "@wol/ui/src/tokens.css").
 */
import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "accent" | "secondary" | "ghost" | "danger";
type Size = "md" | "lg" | "xl";

const variants: Record<Variant, string> = {
  primary: "bg-primary text-on-primary hover:brightness-110 shadow-1",
  accent: "bg-accent text-on-accent hover:brightness-110 shadow-1",
  secondary: "bg-surface text-text border-2 border-border-strong hover:bg-surface-2",
  ghost: "bg-transparent text-text hover:bg-surface-2",
  danger: "bg-danger text-white hover:brightness-110 [:root[data-theme=dark]_&]:text-black [:root[data-theme=hc]_&]:text-black",
};
const sizes: Record<Size, string> = {
  md: "min-h-target px-4 text-base gap-2",
  lg: "min-h-[56px] px-5 text-lg gap-3",
  xl: "min-h-primary px-6 text-xl gap-3",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", loading, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      className={cx(
        "inline-flex items-center justify-center rounded-md font-semibold",
        "transition-[transform,filter,background-color,opacity] duration-fast active:scale-[0.98]",
        "disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100 select-none",
        variants[variant],
        sizes[size],
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner label="" /> : icon}
      {children}
    </button>
  );
});

export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx("rounded-lg bg-surface shadow-1", className)} {...rest} />;
}

export type Tone = "neutral" | "success" | "warning" | "danger" | "info" | "accent";
const tones: Record<Tone, string> = {
  neutral: "bg-surface-2 text-text border-transparent",
  success: "bg-success-bg text-success border-transparent",
  warning: "bg-warning-bg text-warning border-transparent",
  danger: "bg-danger-bg text-danger border-transparent",
  info: "bg-info-bg text-info border-transparent",
  accent: "bg-accent text-on-accent border-accent",
};

/** Status pill: never conveys meaning by colour alone - always includes a text label (and optional dot). */
export function Badge({ tone = "neutral", dot, pulse, children, className }: {
  tone?: Tone;
  dot?: boolean;
  pulse?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium", tones[tone], className)}>
      {dot && (
        <span
          aria-hidden="true"
          className="inline-block h-2 w-2 rounded-full bg-current"
          style={pulse ? { animation: "wol-pulse 1.6s cubic-bezier(0.22, 1, 0.36, 1) infinite" } : undefined}
        />
      )}
      {children}
    </span>
  );
}

export function Spinner({ label = "Loading", className }: { label?: string; className?: string }) {
  return (
    <span role={label ? "status" : undefined} className={cx("inline-flex items-center", className)}>
      <svg aria-hidden="true" className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {label && <span className="wol-sr-only">{label}</span>}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cx("rounded-md bg-surface-2", className)}
      style={{
        backgroundImage: "linear-gradient(90deg, transparent, rgb(255 255 255 / 0.25), transparent)",
        backgroundSize: "400px 100%",
        backgroundRepeat: "no-repeat",
        animation: "wol-shimmer 1.6s cubic-bezier(0.22, 1, 0.36, 1) infinite",
      }}
    />
  );
}

export function Alert({ tone = "info", title, children, action, className }: {
  tone?: Exclude<Tone, "neutral" | "accent">;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const role = tone === "danger" ? "alert" : "status";
  return (
    <div role={role} className={cx("rounded-md border p-4", tones[tone], className)}>
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-1 text-sm text-text">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function EmptyState({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-lg bg-bg px-8 py-12 text-center">
      {icon && <div aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-full bg-surface text-muted shadow-1">{icon}</div>}
      <p className="text-lg font-semibold">{title}</p>
      {children && <div className="max-w-prose text-sm text-muted">{children}</div>}
      {action}
    </div>
  );
}

export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="wol-sr-only">{children}</span>;
}

/**
 * Polite/assertive live region. Changing `message` announces it to screen readers.
 * Re-announces identical consecutive messages by toggling a zero-width suffix.
 */
export function LiveRegion({ message, assertive = false }: { message: string; assertive?: boolean }) {
  const [text, setText] = useState("");
  const flip = useRef(false);
  useEffect(() => {
    if (!message) return;
    flip.current = !flip.current;
    setText(message + (flip.current ? "​" : ""));
  }, [message]);
  return (
    <div className="wol-sr-only" aria-live={assertive ? "assertive" : "polite"} aria-atomic="true">
      {text}
    </div>
  );
}

/** Theme handling shared by both apps: "system" | "light" | "dark" | "hc". */
export type ThemePref = "system" | "light" | "dark" | "hc";
export function applyTheme(pref: ThemePref): void {
  const root = document.documentElement;
  if (pref === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", pref);
}

export function formatAgo(iso: string, lang: "en" | "fr" = "en", now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  if (s < 60) return rtf.format(-s, "second");
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86400), "day");
}

export function formatTime(iso: string, lang: "en" | "fr" = "en"): string {
  return new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(iso));
}
