import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "@wol/ui";
import { useApp } from "../state/AppContext";

/**
 * One h1 per screen. On navigation focus moves to the heading so screen readers announce the new screen,
 * and the document title is updated.
 */
export function Screen({ title, children, className, intro, wide }: { title: string; children: ReactNode; className?: string; intro?: ReactNode; wide?: boolean }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  const { t } = useApp();
  useEffect(() => {
    document.title = `${title} · ${t("app.name")}`;
  }, [title, t]);
  useEffect(() => {
    // move focus to the new screen's heading, but never steal it from a field the user is already typing in
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
    h1.current?.focus({ preventScroll: false });
  }, []);
  return (
    <div className={cx("mx-auto w-full px-4 pb-6 pt-4 sm:px-6", wide ? "max-w-5xl" : "max-w-xl", className)}>
      <h1 ref={h1} tabIndex={-1} className="text-2xl font-bold tracking-tight text-text outline-none focus-visible:shadow-focus">
        {title}
      </h1>
      {intro && <div className="mt-2 text-base text-muted">{intro}</div>}
      <div className="mt-5">{children}</div>
    </div>
  );
}

export function Section({ title, children, className, id }: { title: string; children: ReactNode; className?: string; id?: string }) {
  const hid = id ?? `sec-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <section aria-labelledby={hid} className={cx("mt-6 first:mt-0", className)}>
      <h2 id={hid} className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted">
        {title}
      </h2>
      {children}
    </section>
  );
}
