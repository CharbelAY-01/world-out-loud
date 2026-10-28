import { ShieldAlert } from "lucide-react";
import { Alert, Button, Card } from "@wol/ui";
import { Screen } from "../components/Screen";
import { HearInstructions } from "../components/HearInstructions";
import { useApp } from "../state/AppContext";

export type SecureState = "ok" | "insecure" | "no-media";

/**
 * Camera, microphone and WebRTC need a secure context. A phone opening http://<laptop-ip> is NOT one (only
 * localhost is exempt), so instead of failing silently later we explain it up front, in plain language.
 * We never suggest disabling browser security or clicking through certificate warnings.
 */
export function detectSecureState(): SecureState {
  if (typeof window === "undefined") return "ok";
  if (window.isSecureContext === false) return "insecure";
  if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") return "no-media";
  return "ok";
}

export function SecureContextScreen({ state }: { state: Exclude<SecureState, "ok"> }) {
  const { t } = useApp();
  const insecure = state === "insecure";
  const here = typeof window !== "undefined" ? window.location.href : "";
  const httpsHref = typeof window !== "undefined" && window.location.protocol === "http:" ? here.replace(/^http:/, "https:") : null;
  return (
    <Screen title={insecure ? t("secure.title") : t("secure.noMediaTitle")}>
      <Alert tone="danger" title={insecure ? t("secure.body") : t("secure.noMediaBody")} />
      <div className="mt-4">
        <HearInstructions text={t("secure.instructions")} />
      </div>
      <Card className="mt-4 p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-text">
          <ShieldAlert size={22} aria-hidden="true" className="text-warning" />
          {t("secure.stepsTitle")}
        </h2>
        <ol className="mt-3 list-decimal space-y-3 pl-6 text-base text-text [overflow-wrap:anywhere]">
          <li>{t("secure.step1")}</li>
          <li>{t("secure.step2")}</li>
          <li>{t("secure.step3")}</li>
        </ol>
        <p className="mt-4 text-sm text-muted">
          {t("secure.current")}: <span className="break-all font-mono text-text">{here}</span>
        </p>
      </Card>
      <div className="mt-6 space-y-3">
        {insecure && httpsHref && (
          <a
            href={httpsHref}
            className="flex min-h-primary w-full items-center justify-center rounded-md bg-accent px-6 text-xl font-semibold text-on-accent"
          >
            {t("secure.tryHttps")}
          </a>
        )}
        <Button size="lg" variant="secondary" className="w-full" onClick={() => window.location.reload()}>
          {t("secure.recheck")}
        </Button>
      </div>
    </Screen>
  );
}
