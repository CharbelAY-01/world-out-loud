import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { EmptyState, Spinner } from "@wol/ui";
import { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Link, MemoryRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Shell } from "./components/Shell";
import { AuthProvider, useAuth } from "./lib/auth";
import { EventsProvider } from "./lib/events";
import { AnalyticsPage } from "./pages/Analytics";
import { DevicesPage } from "./pages/Devices";
import { DiagnosticsPage } from "./pages/Diagnostics";
import { LoginPage } from "./pages/Login";
import { OverviewPage } from "./pages/Overview";
import { QAPage } from "./pages/QA";
import { SearchPage } from "./pages/Search";
import { SettingsPage } from "./pages/Settings";
import { TimelinePage } from "./pages/Timeline";

// hls.js is only needed on the Live page: load it on demand to keep the initial bundle small.
const LivePage = lazy(() => import("./pages/Live").then((m) => ({ default: m.LivePage })));

function RequireAuth() {
  const { token } = useAuth();
  const loc = useLocation();
  if (!token) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return (
    <EventsProvider>
      <Shell />
    </EventsProvider>
  );
}

function NotFound() {
  return (
    <EmptyState title="Page not found" action={<Link to="/" className="font-semibold text-accent-text underline">Go to the overview</Link>}>
      This dashboard page does not exist.
    </EmptyState>
  );
}

/** React Router renders the index route as "/dashboard" (no slash); keep the canonical "/dashboard/" so reloads hit the SPA. */
function TrailingSlash() {
  const loc = useLocation();
  useEffect(() => {
    if (window.location.pathname === "/dashboard") window.history.replaceState(window.history.state, "", `/dashboard/${window.location.search}${window.location.hash}`);
  }, [loc]);
  return null;
}

export function AppRoutes() {
  return (
    <>
    <TrailingSlash />
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route index element={<OverviewPage />} />
        <Route path="live" element={<Suspense fallback={<Spinner label="Loading live view" />}><LivePage /></Suspense>} />
        <Route path="timeline" element={<TimelinePage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="qa" element={<QAPage />} />
        <Route path="devices" element={<DevicesPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="diagnostics" element={<DiagnosticsPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
    </>
  );
}

const FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };

/** `initialPath` switches to an in-memory router (tests). */
export function App({ queryClient, initialPath }: { queryClient: QueryClient; initialPath?: string }) {
  const inner = (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
  return (
    <QueryClientProvider client={queryClient}>
      {initialPath ? <MemoryRouter initialEntries={[initialPath]} future={FUTURE}>{inner}</MemoryRouter> : <BrowserRouter basename="/dashboard" future={FUTURE}>{inner}</BrowserRouter>}
    </QueryClientProvider>
  );
}
