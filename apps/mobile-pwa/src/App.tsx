import { useState, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppProvider, useApp, type AppProviderProps } from "./state/AppContext";
import { LiveProvider } from "./state/LiveContext";
import { takePairCodeFromUrl } from "./state/storage";
import { AppShell } from "./components/Layout";
import { ConsentScreen, LanguageScreen, PairScreen } from "./screens/Onboarding";
import { PermissionsScreen } from "./screens/Permissions";
import { HomeScreen } from "./screens/Home";
import { LiveScreen } from "./screens/Live";
import { HistoryScreen } from "./screens/History";
import { SettingsScreen } from "./screens/Settings";
import { PrivacyScreen } from "./screens/Privacy";
import { EndedScreen } from "./screens/Ended";
import { SecureContextScreen, detectSecureState, type SecureState } from "./screens/SecureContext";

/** Onboarding gate: language -> consent -> pairing. Nothing (camera, mic, session) starts before consent. */
function Gate({ children, need }: { children: ReactNode; need: ("lang" | "consent" | "token")[] }) {
  const { prefs, consentAt, token } = useApp();
  const loc = useLocation();
  if (need.includes("lang") && !prefs.langChosen) return <Navigate to="/welcome" replace state={{ from: loc.pathname }} />;
  if (need.includes("consent") && !consentAt) return <Navigate to="/consent" replace />;
  if (need.includes("token") && !token) return <Navigate to="/pair" replace />;
  return <>{children}</>;
}

const FULL: ("lang" | "consent" | "token")[] = ["lang", "consent", "token"];

export function AppRoutes({ pendingPair, secure }: { pendingPair: string | null; secure?: SecureState }) {
  const { token } = useApp();
  // camera / microphone / WebRTC need a secure context: explain it instead of failing later
  const [secureState] = useState<SecureState>(() => secure ?? detectSecureState());
  if (secureState !== "ok") {
    return (
      <AppShell nav={false}>
        <SecureContextScreen state={secureState} />
      </AppShell>
    );
  }
  return (
    <Routes>
      <Route path="/welcome" element={<AppShell nav={false}><LanguageScreen /></AppShell>} />
      <Route path="/consent" element={<Gate need={["lang"]}><AppShell nav={false}><ConsentScreen /></AppShell></Gate>} />
      <Route
        path="/pair"
        element={
          <Gate need={["lang", "consent"]}>
            {token ? <Navigate to="/home" replace /> : <AppShell nav={false}><PairScreen pendingCode={pendingPair} /></AppShell>}
          </Gate>
        }
      />
      <Route path="/permissions" element={<Gate need={FULL}><AppShell nav={false}><PermissionsScreen /></AppShell></Gate>} />
      <Route path="/home" element={<Gate need={FULL}><AppShell><HomeScreen /></AppShell></Gate>} />
      <Route path="/live" element={<Gate need={FULL}><AppShell><LiveScreen /></AppShell></Gate>} />
      <Route path="/history" element={<Gate need={FULL}><AppShell><HistoryScreen /></AppShell></Gate>} />
      <Route path="/settings" element={<Gate need={FULL}><AppShell><SettingsScreen /></AppShell></Gate>} />
      <Route path="/privacy" element={<Gate need={FULL}><AppShell><PrivacyScreen /></AppShell></Gate>} />
      <Route path="/ended" element={<Gate need={FULL}><AppShell><EndedScreen /></AppShell></Gate>} />
      <Route path="*" element={<Navigate to="/home" replace />} />
    </Routes>
  );
}

export function Providers({ children, ...rest }: { children: ReactNode } & Omit<AppProviderProps, "children">) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5000 } } }));
  return (
    <QueryClientProvider client={qc}>
      <AppProvider {...rest}>
        <LiveProvider>{children}</LiveProvider>
      </AppProvider>
    </QueryClientProvider>
  );
}

export default function App() {
  const [pendingPair] = useState(() => takePairCodeFromUrl());
  return (
    <BrowserRouter basename="/m">
      <Providers>
        <AppRoutes pendingPair={pendingPair} />
      </Providers>
    </BrowserRouter>
  );
}
