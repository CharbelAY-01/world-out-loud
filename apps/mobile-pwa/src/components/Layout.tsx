import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { History, House, Radio, Settings, ShieldCheck, WifiOff, ServerOff } from "lucide-react";
import { Button, cx } from "@wol/ui";
import { useApp } from "../state/AppContext";
import { useLive } from "../state/LiveContext";
import { CallBar } from "./CallUi";

export function Brand() {
  const { t } = useApp();
  return (
    <span className="inline-flex items-center gap-2 font-semibold text-text">
      {/* fixed brand colours (not theme tokens) so the mark stays recognisable in every theme */}
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6 rounded-[7px] ring-1 ring-border">
        <rect width="24" height="24" rx="7" fill="#12325c" />
        <circle cx="12" cy="13" r="3.2" fill="#f2b33d" />
        <path d="M5.5 13a6.5 6.5 0 0 1 13 0" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      <span>{t("app.name")}</span>
    </span>
  );
}

/** Offline / server-unreachable banner with retry. role=alert so it is announced when it appears. */
export function NetworkBanner() {
  const { online, server, recheckServer, t } = useApp();
  if (online && server !== "down") return null;
  const offline = !online;
  return (
    <div role="alert" className="border-b-2 border-danger bg-danger-bg px-4 py-3">
      <div className="mx-auto flex max-w-xl items-start gap-3">
        <span aria-hidden="true" className="mt-0.5 text-danger">
          {offline ? <WifiOff size={22} /> : <ServerOff size={22} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-danger">{offline ? t("net.offline") : t("net.serverDown")}</p>
          <p className="text-sm text-text">{offline ? t("net.offlineBody") : t("net.serverDownBody")}</p>
        </div>
        <Button variant="secondary" onClick={recheckServer} className="shrink-0">
          {t("common.retry")}
        </Button>
      </div>
    </div>
  );
}

function NavItem({ to, icon, label, badge }: { to: string; icon: ReactNode; label: string; badge?: boolean }) {
  return (
    <li className="flex-1">
      <NavLink
        to={to}
        className={({ isActive }) =>
          cx(
            "relative flex min-h-[60px] flex-col items-center justify-center gap-0.5 rounded-md px-1 text-xs font-semibold transition-colors duration-fast short:min-h-target short:flex-row short:gap-2 short:text-sm",
            isActive ? "text-text" : "text-muted hover:text-text",
          )
        }
      >
        {({ isActive }) => (
          <>
            <span
              aria-hidden="true"
              className={cx("flex h-8 w-14 items-center justify-center rounded-full short:w-11", isActive && "bg-accent text-on-accent")}
            >
              {icon}
            </span>
            <span>{label}</span>
            {badge && (
              <span aria-hidden="true" className="absolute right-[calc(50%-24px)] top-2 h-2.5 w-2.5 rounded-full border-2 border-surface bg-danger" />
            )}
          </>
        )}
      </NavLink>
    </li>
  );
}

export function AppShell({ children, nav = true }: { children: ReactNode; nav?: boolean }) {
  const { t, sessionId } = useApp();
  const { stats } = useLive();
  const live = stats?.state === "live" || stats?.state === "reconnecting" || stats?.state === "connecting";
  const wide = useLocation().pathname === "/live"; // header aligns with the screen's content width
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <a href="#main" className="wol-skip-link">
        {t("common.skipToContent")}
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
        <div className={cx("mx-auto flex h-14 items-center justify-between px-4 sm:px-6 short:h-11", wide ? "max-w-5xl" : "max-w-xl")}>
          <Brand />
          {live && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-danger bg-danger-bg px-2.5 py-0.5 text-xs font-semibold text-danger">
              <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-current" style={{ animation: "wol-pulse 1.6s ease-in-out infinite" }} />
              {t("live.state.live")}
            </span>
          )}
        </div>
        <CallBar />
      </header>
      <NetworkBanner />
      <main id="main" tabIndex={-1} className={cx("flex-1 outline-none", nav && "pb-24 short:pb-16")}>
        {children}
      </main>
      {nav && (
        <nav aria-label={t("nav.label")} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)]">
          <ul className="mx-auto flex max-w-xl px-2">
            <NavItem to={sessionId ? "/live" : "/home"} icon={sessionId ? <Radio size={20} /> : <House size={20} />} label={sessionId ? t("nav.live") : t("nav.home")} badge={live} />
            <NavItem to="/history" icon={<History size={20} />} label={t("nav.history")} />
            <NavItem to="/settings" icon={<Settings size={20} />} label={t("nav.settings")} />
            <NavItem to="/privacy" icon={<ShieldCheck size={20} />} label={t("nav.privacy")} />
          </ul>
        </nav>
      )}
    </div>
  );
}
