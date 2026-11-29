import * as Dialog from "@radix-ui/react-dialog";
import { Badge, LiveRegion } from "@wol/ui";
import {
  Activity,
  BarChart3,
  Cpu,
  Images,
  LayoutDashboard,
  LogOut,
  Menu,
  MessagesSquare,
  PhoneIncoming,
  Radio,
  Search,
  Settings,
  Siren,
  Smartphone,
  Stethoscope,
  WifiOff,
  X,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { api, errorMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useEvents } from "../lib/events";
import { installSoundUnlock, useRinger } from "../lib/ringer";
import { fmtTime } from "../lib/format";
import { useDevices, useHealth, useModels, useOnline, useSessions } from "../lib/hooks";
import { FrameDrawerHost } from "./FrameDrawer";
import { Btn } from "./ui";

export const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/live", label: "Live", icon: Radio },
  { to: "/timeline", label: "Timeline", icon: Images },
  { to: "/search", label: "Search", icon: Search },
  { to: "/qa", label: "Q&A", icon: MessagesSquare },
  { to: "/devices", label: "Devices & Sessions", icon: Smartphone },
  { to: "/analytics", label: "Analytics", icon: BarChart3 },
  { to: "/settings", label: "Settings & Privacy", icon: Settings },
  { to: "/diagnostics", label: "Diagnostics", icon: Stethoscope },
] as const;

function Brand() {
  return (
    <div className="flex items-center gap-2.5 px-3">
      <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-text text-bg">
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 12h2M8 8v8M12 5v14M16 8v8M20 11v2" />
        </svg>
      </span>
      <span className="leading-tight">
        <span className="block text-sm font-semibold">World Out Loud</span>
        <span className="block text-xs text-muted">Operator dashboard</span>
      </span>
    </div>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <ul className="space-y-1">
      {NAV.map((n) => (
        <li key={n.to}>
          <NavLink to={n.to} end={"end" in n ? n.end : false} className="nav-link" onClick={onNavigate}>
            <n.icon aria-hidden="true" className="h-4 w-4 shrink-0" />
            {n.label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function RuntimeIndicator() {
  const { data, isError } = useModels();
  if (isError) return <Badge tone="danger">Runtime unknown</Badge>;
  if (!data) return <Badge>Runtime…</Badge>;
  const r = data.runtime;
  const gpu = r.gpu_available;
  const vlm = r.vlm_ready;
  const modeLabel = vlm ? "VLM + verifier" : r.answer_mode.startsWith("evidence") ? "Evidence-only answers" : "VLM not ready · evidence fallback";
  return (
    <span className="inline-flex items-center gap-2" title={`Compute device: ${r.device}. Answer mode: ${r.answer_mode}.`}>
      <Badge tone={gpu ? "success" : "neutral"}>
        <Cpu aria-hidden="true" className="h-3 w-3" />
        {gpu ? "GPU" : "CPU"}
      </Badge>
      <Badge tone={vlm ? "accent" : "info"}>{modeLabel}</Badge>
    </span>
  );
}

function ConnectionIndicator() {
  const { state } = useEvents();
  const map = {
    open: { tone: "success" as const, label: "Live updates on" },
    connecting: { tone: "warning" as const, label: "Connecting…" },
    closed: { tone: "warning" as const, label: "Live updates reconnecting" },
  };
  const m = map[state];
  return (
    <Badge tone={m.tone} dot pulse={state !== "open"}>
      <Activity aria-hidden="true" className="h-3 w-3" />
      {m.label}
    </Badge>
  );
}

export function ConnectivityBanner() {
  const online = useOnline();
  const health = useHealth();
  if (!online)
    return (
      <div role="alert" className="flex items-center gap-3 border-b border-warning bg-warning-bg px-6 py-2.5 text-sm text-text">
        <WifiOff aria-hidden="true" className="h-4 w-4 text-warning" />
        <span>
          <strong className="font-semibold">You are offline.</strong> Data shown may be out of date; the dashboard will refresh when the network returns.
        </span>
      </div>
    );
  if (health.isError)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 border-b border-danger bg-danger-bg px-6 py-2.5 text-sm text-text">
        <WifiOff aria-hidden="true" className="h-4 w-4 text-danger" />
        <span className="flex-1">
          <strong className="font-semibold">Backend unreachable.</strong> The World Out Loud server is not responding. Retrying every 10 seconds.
        </span>
        <Btn size="sm" onClick={() => void health.refetch()} loading={health.isFetching}>
          Retry now
        </Btn>
      </div>
    );
  return null;
}

/** App-wide notice when a phone user asks to speak to a helper and this tab is not showing that session's call panel. */
export function IncomingCallBanner() {
  const { calls } = useEvents();
  const loc = useLocation();
  const here = loc.pathname.startsWith("/live") ? new URLSearchParams(loc.search).get("session") : undefined;
  const anyRinging = Object.values(calls).some((c) => c.state === "ringing" && c.initiator === "phone");
  useEffect(installSoundUnlock, []);
  useRinger(anyRinging); // audible on every page, including the session's own live view
  const ringing = Object.values(calls).filter((c) => c.state === "ringing" && c.initiator === "phone" && c.session_id !== here);
  if (!ringing.length) return null;
  const c = ringing[0]!;
  return (
    <div role="alert" className="wol-fade flex flex-wrap items-center gap-3 border-b border-border bg-info-bg px-6 py-3 text-sm text-text md:px-10">
      <PhoneIncoming aria-hidden="true" className="h-4 w-4 motion-safe:animate-pulse" />
      <span className="flex-1">
        <strong className="font-semibold">A user asks to speak to you.</strong> Answer now, or open the live view to decide.
      </span>
      <Link
        to={`/live?session=${c.session_id}&answer=1`}
        className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent transition-transform duration-fast active:scale-[0.98]"
      >
        Answer
      </Link>
      <Link to={`/live?session=${c.session_id}`} className="font-semibold text-accent-text underline">
        Open call
      </Link>
    </div>
  );
}

/**
 * App-wide alarm when a phone user says "emergency": shown on every page (the helper may be anywhere in the
 * dashboard), rings until the helper presses "I have seen it", and links to that session's live view.
 */
export function EmergencyBanner() {
  const { emergencies, dismissEmergency } = useEvents();
  const sessions = useSessions();
  const devices = useDevices();
  const loc = useLocation();
  useEffect(installSoundUnlock, []);
  useRinger(emergencies.length > 0, "🚨 Emergency from the user");
  if (!emergencies.length) return null;
  const e = emergencies[0]!;
  const s = sessions.data?.find((x) => x.id === e.session_id);
  const device = s?.device_id ? devices.data?.find((d) => d.id === s.device_id)?.name : undefined;
  const who = device ?? s?.label ?? `session ${e.session_id.slice(0, 6)}`;
  const onLive = loc.pathname.startsWith("/live") && new URLSearchParams(loc.search).get("session") === e.session_id;
  return (
    <div
      role="alert"
      aria-label={`Emergency from ${who}`}
      className="wol-fade flex flex-wrap items-center gap-3 border-b-2 border-danger bg-danger-bg px-6 py-3 text-sm text-text md:px-10"
    >
      <Siren aria-hidden="true" className="h-4 w-4 text-danger motion-safe:animate-pulse" />
      <span className="flex-1">
        <strong className="font-semibold">Emergency: the user asked for help.</strong> From {who} at{" "}
        <time dateTime={e.ts}>{fmtTime(e.ts)}</time>.{" "}
        {e.location ? "Position shared in the live view." : "The phone could not share a position."}
        {emergencies.length > 1 && <span className="text-muted"> {emergencies.length - 1} more.</span>}
      </span>
      {!onLive && (
        <Link
          to={`/live?session=${e.session_id}`}
          className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent transition-transform duration-fast active:scale-[0.98]"
        >
          Open live view
        </Link>
      )}
      <Btn variant="ghost" size="sm" onClick={() => dismissEmergency(e.session_id)}>
        I have seen it
      </Btn>
    </div>
  );
}

/**
 * App-wide notice when a phone asks to be paired without typing: the phone says a 3-digit number out loud and
 * the helper approves (or denies) the phone showing the same number. Rings like an incoming call.
 */
export function PairRequestBanner() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["pairRequests"],
    queryFn: () => api.pairRequests(),
    refetchInterval: 3_000,
    retry: false,
  });
  const pending = data ?? [];
  useRinger(pending.length > 0, "📱 A phone wants to connect");
  const [result, setResult] = useState("");
  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean; number: string }) =>
      approve ? api.approvePairRequest(id) : api.denyPairRequest(id),
    onSuccess: (_, v) => {
      setResult(v.approve ? `Phone ${v.number} approved. It is connecting now.` : `Phone ${v.number} was not approved.`);
      void qc.invalidateQueries({ queryKey: ["pairRequests"] });
      void qc.invalidateQueries({ queryKey: ["devices"] });
    },
    onError: (e) => setResult(`Could not answer the request: ${errorMessage(e)}`),
  });
  // one live region that stays mounted, so the result is announced after the banner disappears
  const live = <LiveRegion message={result} />;
  if (!pending.length) return live;
  const r = pending[0]!;
  const spoken = r.number.split("").join(" ");
  return (
    <div
      role="alert"
      aria-label={`New phone wants to connect, number ${spoken}`}
      className="wol-fade flex flex-wrap items-center gap-3 border-b border-border bg-info-bg px-6 py-3 text-sm text-text md:px-10"
    >
      <Smartphone aria-hidden="true" className="h-4 w-4 motion-safe:animate-pulse" />
      <span className="flex-1">
        <strong className="font-semibold">New phone wants to connect</strong> — number{" "}
        <span className="font-mono text-base font-semibold tracking-[0.2em]">{r.number}</span>
        <span className="text-muted"> ({r.name}). Approve only if the phone says the same number.</span>
        {pending.length > 1 && <span className="text-muted"> {pending.length - 1} more waiting.</span>}
      </span>
      <Btn
        variant="primary"
        size="sm"
        loading={decide.isPending && decide.variables?.id === r.id && decide.variables.approve}
        onClick={() => decide.mutate({ id: r.id, approve: true, number: r.number })}
        aria-label={`Approve phone ${spoken}`}
      >
        Approve
      </Btn>
      <Btn
        variant="ghost"
        size="sm"
        onClick={() => decide.mutate({ id: r.id, approve: false, number: r.number })}
        aria-label={`Deny phone ${spoken}`}
      >
        Deny
      </Btn>
      {live}
    </div>
  );
}

export function Shell() {
  const { logout } = useAuth();
  const loc = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [announce, setAnnounce] = useState("");
  const prevPath = useRef(loc.pathname);
  const { state } = useEvents();
  const prevState = useRef(state);

  // Move focus to the main region on route change so keyboard and screen-reader users land on the new page.
  useEffect(() => {
    if (prevPath.current === loc.pathname) return; // initial load (and StrictMode re-run): leave focus alone
    prevPath.current = loc.pathname;
    const page = NAV.find((n) => (n.to === "/" ? loc.pathname === "/" : loc.pathname.startsWith(n.to)));
    mainRef.current?.focus({ preventScroll: false });
    if (page) setAnnounce(`${page.label} page`);
  }, [loc.pathname]);

  useEffect(() => {
    if (prevState.current !== state) {
      if (state === "open" && prevState.current !== "connecting") setAnnounce("Live updates reconnected");
      if (state === "closed") setAnnounce("Live updates disconnected, reconnecting");
      prevState.current = state;
    }
  }, [state]);

  return (
    <div className="min-h-screen bg-bg">
      <a href="#main" className="wol-skip-link">
        Skip to main content
      </a>
      <LiveRegion message={announce} />
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-border bg-bg lg:flex">
        <div className="pb-6 pt-5">
          <Brand />
        </div>
        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3">
          <NavList />
        </nav>
        <div className="p-4 text-xs text-muted">
          <p>Assistive proof of concept. Not a mobility aid; never a safety guarantee.</p>
        </div>
      </aside>

      <div className="lg:pl-60">
        <header className="sticky top-0 z-20 flex min-h-[56px] items-center gap-3 border-b border-border bg-header px-4 backdrop-blur-xl backdrop-saturate-150 md:px-8">
          <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
            <Dialog.Trigger asChild>
              <Btn variant="ghost" className="lg:hidden" aria-label="Open navigation menu" icon={<Menu aria-hidden="true" className="h-5 w-5" />} />
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="wol-fade fixed inset-0 z-40 bg-black/40 lg:hidden" />
              <Dialog.Content className="wol-drawer fixed inset-y-0 left-0 z-50 flex w-72 flex-col bg-surface py-5 shadow-2 focus:outline-none lg:hidden">
                <div className="flex items-center justify-between pr-3">
                  <Brand />
                  <Dialog.Close asChild>
                    <Btn variant="ghost" size="sm" aria-label="Close navigation menu" icon={<X aria-hidden="true" className="h-4 w-4" />} />
                  </Dialog.Close>
                </div>
                <Dialog.Title className="wol-sr-only">Navigation</Dialog.Title>
                <Dialog.Description className="wol-sr-only">Dashboard sections</Dialog.Description>
                <nav aria-label="Main" className="mt-4 px-3">
                  <NavList onNavigate={() => setMenuOpen(false)} />
                </nav>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
          <span className="hidden text-sm font-semibold sm:inline lg:hidden">World Out Loud</span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <span className="hidden sm:inline-flex">
              <RuntimeIndicator />
            </span>
            <ConnectionIndicator />
            <Btn variant="ghost" size="sm" onClick={() => void logout()} icon={<LogOut aria-hidden="true" className="h-4 w-4" />}>
              Sign out
            </Btn>
          </div>
        </header>
        <ConnectivityBanner />
        <EmergencyBanner />
        <PairRequestBanner />
        <IncomingCallBanner />
        <main id="main" ref={mainRef} tabIndex={-1} className="mx-auto max-w-[1360px] px-4 py-8 focus:outline-none focus-visible:shadow-none md:px-10 md:py-10">
          {/* keyed by route: each page enters with the one product motion (fade + rise; none with reduced motion) */}
          <div key={loc.pathname} className="wol-page">
            <Outlet />
          </div>
        </main>
      </div>
      <FrameDrawerHost />
    </div>
  );
}
