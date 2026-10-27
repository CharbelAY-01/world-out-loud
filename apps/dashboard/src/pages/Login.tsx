import { Alert } from "@wol/ui";
import { Lock } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { ApiError, errorMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useDocumentTitle } from "../lib/hooks";
import { ConnectivityBanner } from "../components/Shell";
import { Btn } from "../components/ui";

export function LoginPage() {
  useDocumentTitle("Sign in");
  const { token, expired, login } = useAuth();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  if (token) return <Navigate to="/" replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Enter the administrator password.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(password);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setError("Incorrect password.");
      else if (err instanceof ApiError && err.status === 429) setError("Too many attempts. Wait a minute and try again.");
      else setError(errorMessage(err));
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <ConnectivityBanner />
      <main id="main" className="flex flex-1 items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex flex-col items-center text-center">
            <span aria-hidden="true" className="mb-4 flex h-11 w-11 items-center justify-center rounded-md bg-primary text-on-primary">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 12h2M8 8v8M12 5v14M16 8v8M20 11v2" />
              </svg>
            </span>
            <h1 className="text-2xl font-semibold tracking-tight">World Out Loud</h1>
            <p className="mt-1 text-sm text-muted">Operator dashboard · sign in to continue</p>
          </div>
          <div className="rounded-lg border border-border bg-surface p-6 shadow-1">
            {expired && (
              <Alert tone="warning" title="Your session ended" className="mb-4">
                Your sign-in expired or was revoked. Please sign in again.
              </Alert>
            )}
            <form onSubmit={submit} noValidate className="space-y-4">
              <div>
                <label htmlFor={id} className="block text-sm font-medium">
                  Administrator password
                </label>
                <input
                  ref={inputRef}
                  id={id}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${id}-err` : undefined}
                  className="field mt-1.5 w-full"
                />
                {error && (
                  <p id={`${id}-err`} role="alert" className="mt-1.5 text-sm font-medium text-danger">
                    {error}
                  </p>
                )}
              </div>
              <Btn type="submit" variant="primary" className="w-full" loading={busy} icon={<Lock aria-hidden="true" className="h-4 w-4" />}>
                Sign in
              </Btn>
            </form>
          </div>
          <p className="mt-6 text-center text-xs text-muted">
            Local proof of concept. Media and metadata stay on this server. Set the password with <code className="font-mono">WOL_ADMIN_PASSWORD</code>.
          </p>
        </div>
      </main>
    </div>
  );
}
