import { useId } from "react";
import type { ThemePref } from "@wol/ui";
import { Badge, Button, Card } from "@wol/ui";
import { Screen, Section } from "../components/Screen";
import { Segmented, ToggleRow } from "../components/controls";
import { useApp } from "../state/AppContext";
import { LOCALES, type UiLang } from "../i18n/strings";
import type { TextScale } from "../state/storage";
import { detectFeatures } from "../lib/media";
import { useVoices, speechSupportFor } from "../lib/useVoices";
import { webrtcSupported } from "../lib/rtcClient";

export function SettingsScreen() {
  const { t, prefs, setPrefs, speech } = useApp();
  const voices = useVoices();
  const rateId = useId();
  const voiceId = useId();
  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith(prefs.lang));
  const f = detectFeatures();
  const support = speechSupportFor(speech.available, voices, prefs.lang);

  const caps: [string, boolean, string?][] = [
    ["HTTPS (secure context)", f.secureContext],
    ["Camera / microphone API", f.getUserMedia],
    ["WebRTC (live video and calls)", webrtcSupported()],
    ["MediaRecorder (questions; video fallback)", f.mediaRecorder, f.videoMime ?? undefined],
    ["Speech synthesis", f.speechSynthesis, f.speechSynthesis ? `${voices.length} voices` : undefined],
    ["Screen Wake Lock", f.wakeLock],
    ["Vibration", f.vibrate],
  ];

  return (
    <Screen title={t("settings.title")}>
      <Section title={t("lang.label")}>
        <Card className="px-5 py-2">
          <Segmented<UiLang>
            legend={t("lang.label")}
            name="set-lang"
            value={prefs.lang}
            onChange={(lang) => setPrefs({ lang, voiceURI: null })}
            options={(Object.keys(LOCALES) as UiLang[]).map((l) => ({ value: l, label: LOCALES[l].native, lang: LOCALES[l].bcp47 }))}
          />
        </Card>
      </Section>

      <Section title={t("settings.appearance")}>
        <Card className="space-y-2 px-5 py-2">
          <Segmented<ThemePref>
            legend={t("settings.theme")}
            name="set-theme"
            value={prefs.theme}
            onChange={(theme) => setPrefs({ theme })}
            options={(["system", "light", "dark", "hc"] as ThemePref[]).map((v) => ({ value: v, label: t(`settings.theme.${v}`) }))}
          />
          <Segmented<TextScale>
            legend={t("settings.textSize")}
            name="set-size"
            value={prefs.textScale}
            onChange={(textScale) => setPrefs({ textScale })}
            options={([100, 115, 130, 150] as TextScale[]).map((v) => ({ value: v, label: `${v}%` }))}
          />
        </Card>
      </Section>

      <Section title={t("settings.speech")}>
        <Card className="space-y-4 p-5">
          {support !== "ok" && <p className="rounded-md bg-warning-bg p-3 text-sm text-text">{support === "no-tts" ? t("answer.noVoice") : t("settings.voiceNone")}</p>}
          <div>
            <label htmlFor={rateId} className="flex items-center justify-between font-semibold text-text">
              {t("settings.rate")}
              <span className="font-mono text-base">{prefs.rate.toFixed(1)}×</span>
            </label>
            <input
              id={rateId}
              type="range"
              min={0.6}
              max={1.6}
              step={0.1}
              value={prefs.rate}
              aria-valuetext={`${prefs.rate.toFixed(1)}×`}
              onChange={(e) => setPrefs({ rate: Number(e.target.value) })}
              className="mt-2 h-12 w-full accent-[var(--wol-primary)]"
            />
          </div>
          <div>
            <label htmlFor={voiceId} className="block font-semibold text-text">
              {t("settings.voice")}
            </label>
            <select
              id={voiceId}
              value={prefs.voiceURI ?? ""}
              onChange={(e) => setPrefs({ voiceURI: e.target.value || null })}
              disabled={!langVoices.length}
              className="mt-2 block min-h-target w-full rounded-md border-2 border-border-strong bg-surface px-3 text-base text-text"
            >
              <option value="">{langVoices.length ? t("settings.voiceAuto") : t("settings.voiceNone")}</option>
              {langVoices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
          <Button variant="secondary" disabled={support !== "ok"} onClick={() => speech.speakAnswer(t("settings.testPhrase"), prefs.lang)}>
            {t("settings.test")}
          </Button>
        </Card>
      </Section>

      <Section title={t("settings.behaviour")}>
        <Card className="divide-y divide-border px-5 py-1">
          <ToggleRow label={t("settings.speakAnswers")} hint={t("settings.speakAnswersHint")} pressed={prefs.speakAnswers} onChange={(v) => setPrefs({ speakAnswers: v })} onText={t("common.on")} offText={t("common.off")} />
          <ToggleRow label={t("settings.speakStatus")} hint={t("settings.speakStatusHint")} pressed={prefs.speakStatus} onChange={(v) => setPrefs({ speakStatus: v })} onText={t("common.on")} offText={t("common.off")} />
          <ToggleRow label={t("settings.autoSubmit")} hint={t("settings.autoSubmitHint")} pressed={prefs.autoSubmit} onChange={(v) => setPrefs({ autoSubmit: v })} onText={t("common.on")} offText={t("common.off")} />
          <ToggleRow label={t("notice.toggle")} hint={t("notice.toggleHint")} pressed={prefs.proactive} onChange={(v) => setPrefs({ proactive: v })} onText={t("common.on")} offText={t("common.off")} />
          <ToggleRow label={t("settings.haptics")} pressed={prefs.haptics} onChange={(v) => setPrefs({ haptics: v })} onText={t("common.on")} offText={t("common.off")} disabled={!f.vibrate} />
        </Card>
      </Section>

      <Section title={t("settings.capabilities")}>
        <Card className="p-5">
          <ul className="space-y-2">
            {caps.map(([name, ok, extra]) => (
              <li key={name} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 text-text">
                  {name}
                  {extra && <span className="ml-1 break-all font-mono text-xs text-muted">{extra}</span>}
                </span>
                <Badge tone={ok ? "success" : "warning"} className="shrink-0">{ok ? t("common.yes") : t("common.no")}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      </Section>
    </Screen>
  );
}
