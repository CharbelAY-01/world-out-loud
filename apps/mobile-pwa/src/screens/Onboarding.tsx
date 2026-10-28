import { useState, type FormEvent, type ReactNode, startTransition } from "react";
import { useNavigate } from "react-router-dom";
import { Camera, EyeOff, Clock, ShieldAlert, Users, Check, Mic, CircleStop } from "lucide-react";
import { ApiError } from "@wol/shared-types";
import { Alert, Button, Card, cx } from "@wol/ui";
import { Screen } from "../components/Screen";
import { HearInstructions } from "../components/HearInstructions";
import { useApp } from "../state/AppContext";
import { clearPendingPair } from "../state/storage";
import { LOCALES, type UiLang } from "../i18n/strings";

/* ------------------------------------------------------------------ language */
export function LanguageScreen() {
  const { prefs, setPrefs, t } = useApp();
  const nav = useNavigate();
  const choose = (lang: UiLang) => setPrefs({ lang });
  return (
    <Screen title={t("lang.title")} intro={t("lang.intro")}>
      <div className="mb-5">
        <HearInstructions text={t("lang.instructions")} />
      </div>
      <fieldset>
        <legend className="wol-sr-only">{t("lang.label")}</legend>
        <div className="grid gap-3">
          {(Object.keys(LOCALES) as UiLang[]).map((l) => {
            const checked = prefs.lang === l;
            return (
              <label
                key={l}
                lang={LOCALES[l].bcp47}
                className={cx(
                  "flex min-h-primary cursor-pointer items-center gap-4 rounded-lg border-2 px-5 text-xl font-semibold transition-colors duration-fast has-[:focus-visible]:shadow-focus",
                  checked ? "border-primary bg-primary text-on-primary" : "border-border-strong bg-surface text-text hover:bg-surface-2",
                )}
              >
                <input type="radio" name="lang" className="wol-sr-only" checked={checked} onChange={() => choose(l)} />
                <span
                  aria-hidden="true"
                  className={cx("flex h-7 w-7 items-center justify-center rounded-full border-2 border-current")}
                >
                  {checked && <Check size={16} strokeWidth={3} />}
                </span>
                {LOCALES[l].native}
              </label>
            );
          })}
        </div>
      </fieldset>
      <Button
        size="xl"
        variant="accent"
        className="mt-8 w-full"
        onClick={() => {
          setPrefs({ langChosen: true });
          nav("/consent");
        }}
      >
        {t("common.continue")}
      </Button>
    </Screen>
  );
}

/* ------------------------------------------------------------------ consent */
function Point({ icon, title, children, tone }: { icon: ReactNode; title: string; children: ReactNode; tone?: "warn" }) {
  return (
    <li className={cx("flex gap-3 rounded-lg border p-4", tone === "warn" ? "border-warning bg-warning-bg" : "border-border bg-surface")}>
      <span aria-hidden="true" className={cx("mt-0.5 shrink-0", tone === "warn" ? "text-warning" : "text-accent-text")}>
        {icon}
      </span>
      <div className="min-w-0">
        <h2 className="font-semibold text-text">{title}</h2>
        <div className="mt-1 space-y-1.5 text-sm text-text">{children}</div>
      </div>
    </li>
  );
}

export function ConsentScreen() {
  const { t, acceptConsent, token } = useApp();
  const nav = useNavigate();
  const [agreed, setAgreed] = useState(false);
  const [showError, setShowError] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!agreed) {
      setShowError(true);
      return;
    }
    acceptConsent();
    nav(token ? "/permissions" : "/pair");
  };
  return (
    <Screen title={t("consent.title")}>
      <div className="mb-4">
        <HearInstructions text={t("consent.instructions")} />
      </div>
      <ul className="space-y-3">
        <Point icon={<ShieldAlert size={22} />} title={t("consent.helperTitle")} tone="warn">
          <p>{t("consent.helper")}</p>
        </Point>
        <Point icon={<Camera size={22} />} title={t("consent.recordTitle")}>
          <p>{t("consent.record1")}</p>
          <p>{t("consent.record2")}</p>
          <p>{t("consent.record3")}</p>
        </Point>
        <Point icon={<Mic size={22} />} title={t("consent.micTitle")}>
          <p>{t("consent.mic")}</p>
        </Point>
        <Point icon={<Clock size={22} />} title={t("consent.retentionTitle")}>
          <p>{t("consent.retention")}</p>
        </Point>
        <Point icon={<EyeOff size={22} />} title={t("consent.facesTitle")}>
          <p>{t("consent.faces")}</p>
        </Point>
        <Point icon={<Users size={22} />} title={t("consent.peopleTitle")}>
          <p>{t("consent.people")}</p>
        </Point>
        <Point icon={<CircleStop size={22} />} title={t("consent.stopTitle")}>
          <p>{t("consent.stop")}</p>
        </Point>
      </ul>
      <form onSubmit={submit} className="mt-6" noValidate>
        <label className="flex min-h-target cursor-pointer items-center gap-3 rounded-md border-2 border-border-strong bg-surface p-4 has-[:focus-visible]:shadow-focus">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => {
              setAgreed(e.target.checked);
              if (e.target.checked) setShowError(false);
            }}
            aria-invalid={showError || undefined}
            aria-describedby={showError ? "consent-err" : undefined}
            className="h-6 w-6 shrink-0 accent-[var(--wol-primary)]"
          />
          <span className="font-semibold text-text">{t("consent.checkbox")}</span>
        </label>
        {showError && (
          <p id="consent-err" role="alert" className="mt-2 font-semibold text-danger">
            {t("consent.mustAgree")}
          </p>
        )}
        <Button type="submit" size="xl" variant="accent" className="mt-4 w-full">
          {t("consent.accept")}
        </Button>
      </form>
    </Screen>
  );
}

/* ------------------------------------------------------------------ pairing */
export function PairScreen({ pendingCode }: { pendingCode: string | null }) {
  const { t, api, setAuth, authLost } = useApp();
  const nav = useNavigate();
  const [code, setCode] = useState(pendingCode ?? "");
  const [name, setName] = useState(() => t("pair.nameDefault"));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const c = code.replace(/\D/g, "");
    if (!/^\d{6}$/.test(c)) {
      setErr(t("pair.err.format"));
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await api.pair(c, name.trim() || "Phone");
      clearPendingPair();
      // one transition: otherwise (React Router 7) the /pair route sees the new token first and
      // redirects to /home before the navigation to /permissions is applied
      startTransition(() => {
        setAuth(res.token, res.device_id ?? null);
        nav("/permissions");
      });
    } catch (ex) {
      const st = ex instanceof ApiError ? ex.status : -1;
      setErr(st === 0 ? t("pair.err.network") : st === 429 ? t("pair.err.rate") : st === 400 || st === 422 ? t("pair.err.invalid") : t("pair.err.network"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={t("pair.title")} intro={t("pair.intro")}>
      {authLost && <Alert tone="warning" title={t("pair.unpaired")} className="mb-4" />}
      {pendingCode && !err && <Alert tone="info" title={t("pair.prefilled")} className="mb-4" />}
      <Card className="p-5">
        <form onSubmit={submit} noValidate className="space-y-5">
          <div>
            <label htmlFor="pair-code" className="block font-semibold text-text">
              {t("pair.code")}
            </label>
            <p id="pair-code-hint" className="text-sm text-muted">
              {t("pair.codeHint")}
            </p>
            <input
              id="pair-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
              aria-invalid={err ? true : undefined}
              aria-describedby={err ? "pair-code-hint pair-err" : "pair-code-hint"}
              className="mt-2 block min-h-[64px] w-full rounded-md border-2 border-border-strong bg-surface px-4 text-center font-mono text-3xl tracking-[0.4em] text-text"
            />
          </div>
          <div>
            <label htmlFor="pair-name" className="block font-semibold text-text">
              {t("pair.name")}
            </label>
            <input
              id="pair-name"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              className="mt-2 block min-h-target w-full rounded-md border-2 border-border-strong bg-surface px-4 text-lg text-text"
            />
          </div>
          {err && (
            <p id="pair-err" role="alert" className="font-semibold text-danger">
              {err}
            </p>
          )}
          <Button type="submit" size="xl" variant="accent" className="w-full" loading={busy}>
            {t("pair.submit")}
          </Button>
        </form>
      </Card>
    </Screen>
  );
}
