import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Play, Radio } from "lucide-react";
import { ApiError } from "@wol/shared-types";
import { Alert, Button, Card } from "@wol/ui";
import { Screen, Section } from "../components/Screen";
import { Segmented, ToggleRow } from "../components/controls";
import { useApp } from "../state/AppContext";
import { useLive } from "../state/LiveContext";
import { LOCALES, type MsgKey, type UiLang } from "../i18n/strings";

export function HomeScreen() {
  const { t, api, prefs, setPrefs, sessionId, setSessionId, server, online } = useApp();
  const { stats } = useLive();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const reachable = online && server !== "down";

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      const s = await api.createSession({ language: prefs.lang, proactive_enabled: prefs.proactive, consent: true });
      setSessionId(s.id);
      nav("/live", { state: { autostart: true } });
    } catch (e) {
      setErr(t("home.err.start", { detail: e instanceof ApiError ? e.detail : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={t("home.title")} intro={t("app.tagline")}>
      {sessionId ? (
        <Card className="p-5">
          <p className="text-sm font-semibold uppercase tracking-wider text-muted">{t("home.lastSession")}</p>
          <p className="mt-1 text-lg font-semibold text-text">
            {t(`live.state.${stats?.state ?? "idle"}` as MsgKey)}
          </p>
          <Button size="xl" variant="accent" className="mt-4 w-full" onClick={() => nav("/live")} icon={<Radio size={26} aria-hidden="true" />}>
            {t("home.resume")}
          </Button>
        </Card>
      ) : (
        <div>
          <Button
            size="xl"
            variant="accent"
            className="min-h-[120px] w-full rounded-lg text-2xl shadow-2"
            onClick={start}
            loading={busy}
            disabled={!reachable}
            aria-describedby="start-hint"
            icon={<Play size={30} aria-hidden="true" fill="currentColor" />}
          >
            {busy ? t("home.starting") : t("home.start")}
          </Button>
          <p id="start-hint" className="mt-3 text-center text-base text-muted">
            {reachable ? t("home.startHint") : t("home.notReady")}
          </p>
        </div>
      )}
      {err && <Alert tone="danger" title={err} className="mt-4" />}

      <Section title={t("settings.behaviour")} className="mt-8">
        <Card className="px-5 py-2">
          <Segmented<UiLang>
            legend={t("lang.label")}
            name="home-lang"
            value={prefs.lang}
            onChange={(lang) => setPrefs({ lang })}
            options={(Object.keys(LOCALES) as UiLang[]).map((l) => ({ value: l, label: LOCALES[l].native, lang: LOCALES[l].bcp47 }))}
          />
          <div className="border-t border-border">
            <ToggleRow
              label={t("home.proactiveLabel")}
              hint={t("notice.toggleHint")}
              pressed={prefs.proactive}
              onChange={(v) => setPrefs({ proactive: v })}
              onText={t("common.on")}
              offText={t("common.off")}
            />
          </div>
        </Card>
      </Section>
    </Screen>
  );
}
