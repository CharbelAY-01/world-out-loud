import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api";

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** Unauthenticated /health probe every 10 s; drives the "backend unreachable" banner. */
export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: () => api.health(),
    refetchInterval: 10_000,
    retry: false,
    staleTime: 5_000,
  });
}

export function useModels() {
  return useQuery({ queryKey: ["models"], queryFn: () => api.models(), staleTime: 30_000, refetchInterval: 30_000 });
}

export function useSessions() {
  return useQuery({ queryKey: ["sessions"], queryFn: () => api.sessions(100), refetchInterval: 15_000 });
}

export function useDevices() {
  return useQuery({ queryKey: ["devices"], queryFn: () => api.devices(), refetchInterval: 15_000 });
}

/** Re-render periodically so relative times ("2 min ago") stay current. */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · World Out Loud`;
  }, [title]);
}
