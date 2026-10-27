import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, setUnauthorizedHandler, tokenStore } from "./api";

interface AuthState {
  token: string | null;
  /** Set when the server rejected our token (expired / revoked) so the login page can explain why. */
  expired: boolean;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [token, setToken] = useState<string | null>(() => tokenStore.get());
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (!tokenStore.get()) return; // failed login attempt, not an expiry
      tokenStore.clear();
      qc.clear();
      setToken(null);
      setExpired(true);
    });
    return () => setUnauthorizedHandler(null);
  }, [qc]);

  const login = useCallback(async (password: string) => {
    const res = await api.login(password);
    if (res.role !== "admin") throw new Error("This account is not a dashboard administrator.");
    tokenStore.set(res.token);
    setExpired(false);
    setToken(res.token);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* token may already be invalid; clear locally anyway */
    }
    tokenStore.clear();
    qc.clear();
    setToken(null);
  }, [qc]);

  const value = useMemo(() => ({ token, expired, login, logout }), [token, expired, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
