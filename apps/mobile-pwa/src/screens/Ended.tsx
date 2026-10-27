import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CircleStop, Trash2 } from "lucide-react";
import { Button, Card } from "@wol/ui";
import { Screen } from "../components/Screen";
import { useApp } from "../state/AppContext";
import { useErase } from "./Privacy";

export function EndedScreen() {
  const { t, api } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const sid = (loc.state as { sessionId?: string } | null)?.sessionId ?? null;
  const erase = useErase();
  const s = useQuery({ queryKey: ["session", sid], queryFn: () => api.session(sid as string), enabled: !!sid && !erase.result?.ok, retry: 0 });

  return (
    <Screen title={t("ended.title")}>
      {erase.resultAlert}
      <Card className="flex items-start gap-4 p-5">
        <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-surface-2 text-text">
          <CircleStop size={26} />
        </span>
        <div>
          <p className="text-lg font-semibold text-text">{t("ended.body")}</p>
          {s.data && <p className="mt-1 text-base text-text">{t("ended.summary", { frames: s.data.frame_count, questions: s.data.question_count })}</p>}
          {!erase.result?.ok && <p className="mt-2 text-sm text-muted">{t("ended.retention")}</p>}
        </div>
      </Card>
      <div className="mt-6 space-y-3">
        <Button size="xl" variant="accent" className="w-full" onClick={() => nav("/home")}>
          {t("ended.new")}
        </Button>
        {sid && !erase.result?.ok && (
          <Button size="lg" variant="danger" className="w-full" onClick={() => erase.ask(sid)} icon={<Trash2 size={20} aria-hidden="true" />}>
            {t("privacy.erase")}
          </Button>
        )}
      </div>
      {erase.dialog}
    </Screen>
  );
}
