import { ApiError, createApiClient } from "@wol/shared-types";
import { QueryClient } from "@tanstack/react-query";

const TOKEN_KEY = "wol.dashboard.token";

/** Admin bearer token lives in sessionStorage only (cleared when the tab closes). */
export const tokenStore = {
  get(): string | null {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(t: string) {
    try {
      sessionStorage.setItem(TOKEN_KEY, t);
    } catch {
      /* storage unavailable: token stays in memory for this page only */
      memoryToken = t;
    }
  },
  clear() {
    memoryToken = null;
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
  },
};
let memoryToken: string | null = null;

type Handler = () => void;
let unauthorizedHandler: Handler | null = null;
export function setUnauthorizedHandler(fn: Handler | null) {
  unauthorizedHandler = fn;
}

/** Current admin bearer token (sessionStorage, or the in-memory fallback). */
export const currentToken = (): string | null => tokenStore.get() ?? memoryToken;

export const api = createApiClient({
  getToken: currentToken,
  onUnauthorized: () => unauthorizedHandler?.(),
  timeoutMs: 20000,
});

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        refetchOnWindowFocus: false,
        retry: (count, err) => {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
          return count < 2;
        },
      },
      mutations: { retry: false },
    },
  });
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return `The server could not be reached (${err.detail}).`;
    return `${err.detail} (HTTP ${err.status})`;
  }
  if (err instanceof Error) return err.message;
  return "Unknown error";
}

export { ApiError };
