import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Camera, Mic } from "lucide-react";
import { Alert, Badge, Button, Card, type Tone } from "@wol/ui";
import { Screen } from "../components/Screen";
import { useApp } from "../state/AppContext";
import { classifyMediaError } from "../lib/media";
import type { MsgKey } from "../i18n/strings";

export type PermState = "granted" | "denied" | "prompt" | "unknown" | "unsupported";

async function queryPermission(name: "camera" | "microphone"): Promise<PermState> {
  try {
    if (!navigator.permissions?.query) return "unknown";
    const r = await navigator.permissions.query({ name: name as PermissionName });
    return r.state as PermState;
  } catch {
    return "unknown"; // Firefox/Safari may not know these names
  }
}

const toneOf: Record<PermState, Tone> = { granted: "success", denied: "danger", prompt: "neutral", unknown: "neutral", unsupported: "warning" };

function PermCard({
  icon,
  title,
  state,
  action,
  onRequest,
  busy,
  footnote,
}: {
  icon: ReactNode;
  title: string;
  state: PermState;
  action: string;
  onRequest: () => void;
  busy: boolean;
  footnote?: string;
}) {
  const { t } = useApp();
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-3 text-lg font-semibold text-text">
          <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-text">
            {icon}
          </span>
          {title}
        </h2>
        <Badge tone={toneOf[state]} dot>
          {t(`perm.state.${state}` as MsgKey)}
        </Badge>
      </div>
      {state === "denied" && <p className="mt-3 text-sm text-text">{t("perm.deniedHelp")}</p>}
      {footnote && <p className="mt-3 text-sm text-muted">{footnote}</p>}
      {state !== "granted" && state !== "unsupported" && (
        <Button size="lg" variant="primary" className="mt-4 w-full" onClick={onRequest} loading={busy}>
          {action}
        </Button>
      )}
    </Card>
  );
}

export function PermissionsScreen() {
  const { t } = useApp();
  const nav = useNavigate();
  const supported = !!navigator.mediaDevices?.getUserMedia;
  const insecure = window.isSecureContext === false;
  const [cam, setCam] = useState<PermState>(supported ? "unknown" : "unsupported");
  const [mic, setMic] = useState<PermState>(supported ? "unknown" : "unsupported");
  const [busy, setBusy] = useState<"cam" | "mic" | null>(null);
  const [announce, setAnnounce] = useState("");

  useEffect(() => {
    if (!supported) return;
    void queryPermission("camera").then(setCam);
    void queryPermission("microphone").then(setMic);
  }, [supported]);

  /** Request then immediately release the device: this screen only asks, it never keeps the camera open. */
  const request = useCallback(
    async (kind: "cam" | "mic") => {
      setBusy(kind);
      const set = kind === "cam" ? setCam : setMic;
      try {
        const s = await navigator.mediaDevices.getUserMedia(kind === "cam" ? { video: { facingMode: "environment" } } : { audio: true });
        s.getTracks().forEach((tr) => tr.stop());
        set("granted");
        setAnnounce(`${kind === "cam" ? t("perm.camera") : t("perm.mic")}: ${t("perm.state.granted")}`);
      } catch (e) {
        const k = classifyMediaError(e);
        const st: PermState = k === "denied" ? "denied" : k === "not-found" ? "unsupported" : "unknown";
        set(st);
        setAnnounce(`${kind === "cam" ? t("perm.camera") : t("perm.mic")}: ${t(`perm.state.${st}` as MsgKey)}`);
      } finally {
        setBusy(null);
      }
    },
    [t],
  );

  return (
    <Screen title={t("perm.title")} intro={t("perm.intro")}>
      <div className="wol-sr-only" aria-live="polite">
        {announce}
      </div>
      {insecure && <Alert tone="danger" title={t("perm.insecure")} className="mb-4" />}
      <div className="space-y-4">
        <PermCard icon={<Camera size={20} />} title={t("perm.camera")} state={cam} action={t("perm.allowCamera")} onRequest={() => request("cam")} busy={busy === "cam"} />
        <PermCard
          icon={<Mic size={20} />}
          title={t("perm.mic")}
          state={mic}
          action={t("perm.allowMic")}
          onRequest={() => request("mic")}
          busy={busy === "mic"}
          footnote={t("perm.micOptional")}
        />
      </div>
      <Button size="xl" variant="accent" className="mt-6 w-full" onClick={() => nav("/home")}>
        {t("perm.continue")}
      </Button>
    </Screen>
  );
}
