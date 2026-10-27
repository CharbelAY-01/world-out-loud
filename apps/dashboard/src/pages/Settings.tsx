import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeletionOut } from "@wol/shared-types";
import { Alert, Badge, cx, type ThemePref } from "@wol/ui";
import { ShieldCheck } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Btn, ConfirmDialog, ErrorState, Field, KeyValues, PageHeader, Panel, SkeletonRows } from "../components/ui";
import { api } from "../lib/api";
import { fmtDateTime, fmtDuration } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import { defaultMobileOrigin, setMobileOrigin, useMobileOrigin, useTheme, validateOrigin } from "../lib/prefs";

export const MAX_RETENTION_HOURS = 24 * 30;

/** Returns an error message, or null when valid (exported for tests). Mirrors the backend rule 0 < h <= 720. */
export function validateRetention(v: string): string | null {
  if (!v.trim()) return "Enter a number of hours.";
  const n = Number(v);
  if (!Number.isFinite(n)) return "Enter a number of hours.";
  if (n <= 0) return "Retention must be greater than 0 hours.";
  if (n > MAX_RETENTION_HOURS) return `Retention can be at most ${MAX_RETENTION_HOURS} hours (30 days).`;
  return null;
}

function RetentionPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["retention"], queryFn: () => api.retention() });
  const [hours, setHours] = useState("");
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purged, setPurged] = useState<DeletionOut | null>(null);
  const id = useId();
  useEffect(() => {
    if (q.data && !touched) setHours(String(q.data.retention_hours));
  }, [q.data, touched]);
  const save = useMutation({
    mutationFn: (h: number) => api.setRetention(h),
    onSuccess: (r) => {
      qc.setQueryData(["retention"], r);
      setTouched(false);
      setSaved(true);
    },
  });
  const purge = useMutation({
    mutationFn: () => api.purgeNow(),
    onSuccess: (r) => {
      setPurged(r);
      setPurgeOpen(false);
      void qc.invalidateQueries();
    },
  });
  const err = touched ? validateRetention(hours) : null;

  return (
    <Panel title="Data retention" description="Frames older than this are deleted automatically (files, database rows and vector index entries).">
      {q.isPending ? (
        <SkeletonRows rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-5">
          <p className="text-sm">
            Currently keeping frames for <strong className="tabular-nums">{q.data.retention_hours} hours</strong>. The purge sweep runs every {fmtDuration(q.data.sweep_interval_s)}.
          </p>
          <form
            noValidate
            className="flex flex-wrap items-start gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              setTouched(true);
              setSaved(false);
              const v = validateRetention(hours);
              if (!v) save.mutate(Number(hours));
            }}
          >
            <Field label="Retention (hours)" htmlFor={id} error={err} hint="Between 0.1 and 720 hours. Shorter is more private.">
              <input
                id={id}
                type="number"
                min={0.1}
                max={MAX_RETENTION_HOURS}
                step="any"
                inputMode="decimal"
                className="field w-40"
                value={hours}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${id}-error` : undefined}
                onChange={(e) => {
                  setHours(e.target.value);
                  setTouched(true);
                  setSaved(false);
                }}
              />
            </Field>
            <Btn type="submit" variant="primary" className="mt-5" loading={save.isPending}>
              Save retention
            </Btn>
          </form>
          <div aria-live="polite">
            {saved && <p className="text-sm font-medium text-success">Saved. New retention: {q.data.retention_hours} hours.</p>}
            {save.isError && <ErrorState error={save.error} title="Could not save retention" />}
          </div>
          <KeyValues
            items={[
              ["Oldest stored frame", fmtDateTime(q.data.oldest_frame_at)],
              ["Next expiry (estimate)", fmtDateTime(q.data.next_purge_estimate)],
            ]}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="text-sm text-muted">Delete everything older than the retention window right now.</p>
            <Btn variant="danger" onClick={() => setPurgeOpen(true)}>
              Purge expired now
            </Btn>
          </div>
          {purged && (
            <Alert tone="success" title="Purge complete">
              Deleted {purged.frames} frame(s), {purged.files} file(s), {purged.vectors} vector entr{purged.vectors === 1 ? "y" : "ies"}, {purged.queries} question(s) and {purged.sessions}{" "}
              empty session(s).
            </Alert>
          )}
          <ConfirmDialog open={purgeOpen} onOpenChange={setPurgeOpen} title="Purge expired data now?" confirmLabel="Purge now" onConfirm={() => purge.mutate()} busy={purge.isPending} error={purge.error}>
            <p>All frames last seen more than {q.data.retention_hours} hours ago will be permanently deleted, with their files and vectors.</p>
          </ConfirmDialog>
        </div>
      )}
    </Panel>
  );
}

function PrivacyPanel() {
  const q = useQuery({ queryKey: ["retention"], queryFn: () => api.retention() });
  return (
    <Panel title="Privacy" description="How this proof of concept treats people and media">
      <div className="space-y-4 text-sm">
        {q.data && (
          <div className="flex flex-wrap gap-2">
            <Badge tone={q.data.blur_faces_in_stored_frames ? "success" : "warning"}>
              Face blurring in stored frames: {q.data.blur_faces_in_stored_frames ? "on" : "off"}
            </Badge>
            <Badge>Original frames kept: {q.data.keep_original_frames ? "yes" : "no"}</Badge>
          </div>
        )}
        <ul className="space-y-2.5">
          {[
            "No face recognition, identification or biometrics. People are only reported as “a person seems visible”; face regions are detected solely to blur them.",
            "All processing runs locally on this server. No frames, audio or text are sent to third-party services.",
            "Only frames that are sharp, new or readable are stored, never the full video recording.",
            "Answers come only from stored evidence. The assistant never says a place or path is safe and admits when it is not sure.",
            "Test only with people who have given informed consent. Erase a session at any time from Devices & Sessions.",
          ].map((t) => (
            <li key={t} className="flex gap-2.5">
              <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-success" />
              <span>{t}</span>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

const THEMES: { v: ThemePref; label: string; hint: string }[] = [
  { v: "system", label: "System", hint: "Follow the operating system" },
  { v: "light", label: "Light", hint: "Navy on white" },
  { v: "dark", label: "Dark", hint: "For dim rooms" },
  { v: "hc", label: "High contrast", hint: "Black, white and yellow" },
];

function AppearancePanel() {
  const [theme, setTheme] = useTheme();
  return (
    <Panel title="Appearance">
      <fieldset>
        <legend className="mb-3 text-sm font-medium">Theme</legend>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {THEMES.map((t) => (
            <label
              key={t.v}
              className={cx(
                "flex cursor-pointer flex-col rounded-md border p-3 text-sm has-[:focus-visible]:shadow-focus",
                theme === t.v ? "border-primary bg-surface-2" : "border-border hover:border-border-strong",
              )}
            >
              <span className="flex items-center gap-2 font-medium">
                <input type="radio" name="theme" value={t.v} checked={theme === t.v} onChange={() => setTheme(t.v)} className="h-4 w-4 accent-[var(--wol-primary)]" />
                {t.label}
              </span>
              <span className="mt-1 pl-6 text-xs text-muted">{t.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </Panel>
  );
}

function MobileOriginPanel() {
  const current = useMobileOrigin();
  const [v, setV] = useState(current);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const id = useId();
  return (
    <Panel title="Mobile app address" description="Used for the pairing QR code. In development the mobile app usually runs on a different port, reached over LAN HTTPS.">
      <form
        noValidate
        className="flex flex-wrap items-start gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const m = validateOrigin(v);
          setErr(m);
          setSaved(false);
          if (!m) {
            setMobileOrigin(new URL(v.trim()).origin);
            setSaved(true);
          }
        }}
      >
        <Field label="Mobile app origin" htmlFor={id} error={err} hint={`QR codes link to <origin>/m/?pair=<code>. Default: ${defaultMobileOrigin()}`} className="min-w-[18rem] flex-1">
          <input
            id={id}
            className="field w-full font-mono"
            value={v}
            onChange={(e) => {
              setV(e.target.value);
              setSaved(false);
            }}
            placeholder="https://192.168.1.20:5173"
            aria-invalid={err ? true : undefined}
            aria-describedby={err ? `${id}-error` : undefined}
          />
        </Field>
        <Btn type="submit" variant="primary" className="mt-5">
          Save
        </Btn>
        <Btn
          className="mt-5"
          onClick={() => {
            setMobileOrigin(null);
            setV(defaultMobileOrigin());
            setErr(null);
            setSaved(true);
          }}
        >
          Reset
        </Btn>
      </form>
      <p className="mt-2 text-sm" aria-live="polite">
        {saved && <span className="font-medium text-success">Saved. Pairing QR codes now open {current}/m/</span>}
      </p>
    </Panel>
  );
}

export function SettingsPage() {
  useDocumentTitle("Settings & Privacy");
  return (
    <>
      <PageHeader title="Settings & privacy" description="Retention policy, privacy guarantees and dashboard preferences." />
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <RetentionPanel />
        <PrivacyPanel />
        <AppearancePanel />
        <MobileOriginPanel />
      </div>
    </>
  );
}
