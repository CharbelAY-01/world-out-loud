import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { DeletionOut, DeviceOut, Language, PairingCodeOut, SessionOut } from "@wol/shared-types";
import { Alert, Badge, EmptyState } from "@wol/ui";
import { KeyRound, Pencil, Smartphone, Square, Trash2 } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useId, useState } from "react";
import { Link } from "react-router-dom";
import { RtcBadges } from "../components/RtcBadges";
import { ScrollX, Btn, ConfirmDialog, ErrorState, Field, Modal, PageHeader, Panel, SessionStatusBadge, SkeletonRows } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { fmtAgo, fmtDateTime } from "../lib/format";
import { useDevices, useDocumentTitle, useNow, useSessions } from "../lib/hooks";
import { useMobileOrigin } from "../lib/prefs";

function Pairing() {
  const origin = useMobileOrigin();
  const now = useNow(1000);
  const [code, setCode] = useState<PairingCodeOut | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const create = useMutation({ mutationFn: () => api.createPairingCode(), onSuccess: setCode });
  const link = code ? `${origin}/m/?pair=${code.code}` : "";
  useEffect(() => {
    if (!link) return setQr(null);
    let alive = true;
    QRCode.toDataURL(link, { margin: 1, width: 360, errorCorrectionLevel: "M", color: { dark: "#0e1a2b", light: "#ffffff" } })
      .then((u) => alive && setQr(u))
      .catch(() => alive && setQr(null));
    return () => {
      alive = false;
    };
  }, [link]);
  const remaining = code ? Math.max(0, Math.round((new Date(code.expires_at).getTime() - now) / 1000)) : 0;
  const expired = !!code && remaining === 0;

  return (
    <Panel title="Pair a phone" description="One-time code, valid for 5 minutes. The phone exchanges it for its own device token.">
      {!code ? (
        <div className="flex flex-col items-start gap-3">
          <p className="max-w-prose text-sm text-muted">
            Create a code, then scan the QR code with the phone (or open the mobile app and type the 6 digits). The QR code points to <span className="font-mono">{origin}/m/</span> —
            change this under Settings if the mobile app runs elsewhere.
          </p>
          <Btn variant="primary" onClick={() => create.mutate()} loading={create.isPending} icon={<KeyRound aria-hidden="true" className="h-4 w-4" />}>
            Create pairing code
          </Btn>
          {create.isError && <ErrorState error={create.error} title="Could not create a code" />}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <div className="rounded-md border border-border bg-white p-2">
            {qr ? <img src={qr} alt={`QR code that opens ${link}`} width={180} height={180} className={expired ? "opacity-30" : ""} /> : <div className="h-[180px] w-[180px]" />}
          </div>
          <div className="min-w-0 space-y-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Pairing code</p>
            <p className={`font-mono text-[2.6rem] font-semibold leading-none tracking-[0.18em] ${expired ? "text-muted line-through" : ""}`} aria-label={`Pairing code ${code.code.split("").join(" ")}`}>
              {code.code}
            </p>
            <p className="text-sm" aria-live="polite">
              {expired ? (
                <span className="font-medium text-danger">Expired. Create a new code.</span>
              ) : (
                <span className="text-muted">
                  Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
                </span>
              )}
            </p>
            <p className="break-all font-mono text-xs text-muted">{link}</p>
            <Btn onClick={() => create.mutate()} loading={create.isPending}>
              New code
            </Btn>
          </div>
        </div>
      )}
    </Panel>
  );
}

function DevicesTable() {
  const devices = useDevices();
  const qc = useQueryClient();
  const now = useNow();
  const [target, setTarget] = useState<DeviceOut | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeDevice(id),
    onSuccess: () => {
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ["devices"] });
    },
  });
  return (
    <Panel title="Devices" description="Revoking a device invalidates its token immediately and stops any stream it is sending.">
      {devices.isPending ? (
        <SkeletonRows rows={2} />
      ) : devices.isError ? (
        <ErrorState error={devices.error} onRetry={() => void devices.refetch()} />
      ) : devices.data.length === 0 ? (
        <EmptyState title="No devices paired yet" icon={<Smartphone className="h-6 w-6" />} />
      ) : (
        <ScrollX label="Devices table">
          <table className="table-base">
            <thead>
              <tr>
                <th scope="col">Device</th>
                <th scope="col">Status</th>
                <th scope="col">Paired</th>
                <th scope="col">Last seen</th>
                <th scope="col">
                  <span className="wol-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <p className="font-medium">{d.name}</p>
                    {d.user_agent && (
                      <p className="max-w-[22rem] truncate text-xs text-muted" title={d.user_agent}>
                        {d.user_agent}
                      </p>
                    )}
                  </td>
                  <td>
                    {d.revoked ? (
                      <Badge tone="danger">Revoked</Badge>
                    ) : d.live_session_id ? (
                      <Badge tone="success" dot pulse>
                        Streaming
                      </Badge>
                    ) : (
                      <Badge dot>Paired</Badge>
                    )}
                  </td>
                  <td className="text-muted">{fmtDateTime(d.created_at)}</td>
                  <td className="text-muted">{fmtAgo(d.last_seen_at, now)}</td>
                  <td className="text-right">
                    {!d.revoked && (
                      <Btn size="sm" variant="ghost" className="text-danger" onClick={() => setTarget(d)}>
                        Revoke
                      </Btn>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollX>
      )}
      <ConfirmDialog
        open={!!target}
        onOpenChange={(o) => !o && setTarget(null)}
        title={`Revoke “${target?.name ?? ""}”?`}
        confirmLabel="Revoke device"
        onConfirm={() => target && revoke.mutate(target.id)}
        busy={revoke.isPending}
        error={revoke.error}
      >
        <p>The phone will be signed out and must be paired again with a new code. Its stored sessions are not deleted.</p>
      </ConfirmDialog>
    </Panel>
  );
}

function RenameDialog({ s, onClose }: { s: SessionOut; onClose: () => void }) {
  const [label, setLabel] = useState(s.label ?? "");
  const id = useId();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => api.patchSession(s.id, { label: label.trim() }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sessions"] });
      onClose();
    },
  });
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Rename session">
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <Field label="Label" htmlFor={id} hint="Up to 120 characters. Avoid personal information.">
          <input id={id} className="field w-full" value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        {m.isError && <ErrorState error={m.error} title="Could not rename" />}
        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn type="submit" variant="primary" loading={m.isPending}>
            Save
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function SessionsTable() {
  const sessions = useSessions();
  const qc = useQueryClient();
  const [rename, setRename] = useState<SessionOut | null>(null);
  const [erase, setErase] = useState<SessionOut | null>(null);
  const [endT, setEndT] = useState<SessionOut | null>(null);
  const [report, setReport] = useState<{ name: string; r: DeletionOut } | null>(null);
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["sessions"] });
    void qc.invalidateQueries({ queryKey: ["frames"] });
    void qc.invalidateQueries({ queryKey: ["questions"] });
    void qc.invalidateQueries({ queryKey: ["diagnostics"] });
  };
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { language?: Language; proactive_enabled?: boolean } }) => api.patchSession(id, body),
    onSuccess: invalidate,
  });
  const end = useMutation({
    mutationFn: (id: string) => api.endSession(id),
    onSuccess: () => {
      setEndT(null);
      invalidate();
    },
  });
  const eraseM = useMutation({
    mutationFn: (s: SessionOut) => api.eraseSession(s.id),
    onSuccess: (r, s) => {
      setReport({ name: s.label || `Session ${s.id.slice(0, 6)}`, r });
      setErase(null);
      invalidate();
    },
  });
  const name = (s: SessionOut) => s.label || `Session ${s.id.slice(0, 6)}`;

  return (
    <Panel title="Sessions" description="A session is one period of streaming with consent. Erasing deletes its frames, files, vectors, questions and answers.">
      {report && (
        <Alert tone="success" title={`“${report.name}” erased`} className="mb-4" action={<Btn size="sm" onClick={() => setReport(null)}>Dismiss</Btn>}>
          Deleted {report.r.frames} frame(s), {report.r.files} media file(s), {report.r.vectors} vector entr{report.r.vectors === 1 ? "y" : "ies"}, {report.r.queries} question(s) and{" "}
          {report.r.sessions} session record(s). None of it can be retrieved any more.
        </Alert>
      )}
      {patch.isError && <ErrorState error={patch.error} title="Could not update the session" />}
      {sessions.isPending ? (
        <SkeletonRows rows={3} />
      ) : sessions.isError ? (
        <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
      ) : sessions.data.length === 0 ? (
        <EmptyState title="No sessions">Sessions are created by the phone when the user starts streaming and gives consent.</EmptyState>
      ) : (
        <ScrollX label="Sessions table">
          <table className="table-base min-w-[860px]">
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Status</th>
                <th scope="col">Language</th>
                <th scope="col">Proactive</th>
                <th scope="col" className="text-right">
                  Frames
                </th>
                <th scope="col" className="text-right">
                  Questions
                </th>
                <th scope="col">
                  <span className="wol-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sessions.data.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{name(s)}</span>
                      {s.is_demo && <Badge>Demo</Badge>}
                      <Btn size="sm" variant="ghost" aria-label={`Rename ${name(s)}`} onClick={() => setRename(s)} icon={<Pencil aria-hidden="true" className="h-3.5 w-3.5" />} />
                    </div>
                    <p className="text-xs text-muted">
                      {fmtDateTime(s.started_at)}
                      {s.ended_at ? ` → ${fmtDateTime(s.ended_at)}` : ""}
                    </p>
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SessionStatusBadge status={s.status} />
                      <RtcBadges session={s} />
                    </div>
                  </td>
                  <td>
                    <select
                      aria-label={`Answer language for ${name(s)}`}
                      className="field min-h-[32px] py-0 text-xs"
                      value={s.language}
                      disabled={s.status === "ended" || patch.isPending}
                      onChange={(e) => patch.mutate({ id: s.id, body: { language: e.target.value as Language } })}
                    >
                      <option value="en">English</option>
                      <option value="fr">Français</option>
                    </select>
                  </td>
                  <td>
                    <label className="inline-flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--wol-primary)]"
                        checked={s.proactive_enabled}
                        disabled={s.status === "ended" || patch.isPending}
                        onChange={(e) => patch.mutate({ id: s.id, body: { proactive_enabled: e.target.checked } })}
                      />
                      <span>{s.proactive_enabled ? "On" : "Off"}</span>
                      <span className="wol-sr-only">proactive notices for {name(s)}</span>
                    </label>
                  </td>
                  <td className="text-right tabular-nums">
                    <Link className="hover:underline" to={`/timeline?session_id=${s.id}`}>
                      {s.frame_count}
                    </Link>
                  </td>
                  <td className="text-right tabular-nums">{s.question_count}</td>
                  <td>
                    <div className="flex justify-end gap-1.5">
                      {s.status !== "ended" && (
                        <Btn size="sm" onClick={() => setEndT(s)} icon={<Square aria-hidden="true" className="h-3 w-3" />}>
                          End
                        </Btn>
                      )}
                      <Btn size="sm" variant="ghost" className="text-danger" onClick={() => setErase(s)} icon={<Trash2 aria-hidden="true" className="h-3.5 w-3.5" />}>
                        Erase
                      </Btn>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollX>
      )}
      {rename && <RenameDialog s={rename} onClose={() => setRename(null)} />}
      <ConfirmDialog
        open={!!endT}
        onOpenChange={(o) => !o && setEndT(null)}
        title="End this session?"
        confirmLabel="End session"
        onConfirm={() => endT && end.mutate(endT.id)}
        busy={end.isPending}
        error={end.error}
      >
        <p>Streaming stops and the phone must start a new session to continue. Stored frames are kept until retention removes them.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={!!erase}
        onOpenChange={(o) => {
          if (!o) {
            setErase(null);
            eraseM.reset();
          }
        }}
        title={`Erase “${erase ? name(erase) : ""}”?`}
        confirmLabel="Erase everything"
        confirmWord="erase"
        onConfirm={() => erase && eraseM.mutate(erase)}
        busy={eraseM.isPending}
        error={eraseM.error}
      >
        <p>
          This permanently deletes <strong>{erase?.frame_count ?? 0} frame(s)</strong>, their image files and vector index entries, and{" "}
          <strong>{erase?.question_count ?? 0} question(s)</strong> with their answers. This cannot be undone.
        </p>
      </ConfirmDialog>
      {end.isError && !endT && <p className="mt-2 text-sm text-danger">{errorMessage(end.error)}</p>}
    </Panel>
  );
}

export function DevicesPage() {
  useDocumentTitle("Devices & Sessions");
  return (
    <>
      <PageHeader title="Devices & sessions" description="Pair phones, manage their access and control what is kept from each session." />
      <div className="space-y-6">
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <Pairing />
          <DevicesTable />
        </div>
        <SessionsTable />
      </div>
    </>
  );
}
