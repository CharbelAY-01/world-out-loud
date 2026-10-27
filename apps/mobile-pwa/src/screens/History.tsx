import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { MessageSquareText } from "lucide-react";
import { Alert, Button, EmptyState, Skeleton } from "@wol/ui";
import { Screen } from "../components/Screen";
import { AnswerCard } from "../components/AnswerCard";
import { Segmented } from "../components/controls";
import { useApp } from "../state/AppContext";
import { speechSupportFor, useVoices } from "../lib/useVoices";

export function HistoryScreen() {
  const { t, api, sessionId, speech } = useApp();
  const [scope, setScope] = useState<"current" | "all">(sessionId ? "current" : "all");
  const voices = useVoices();
  const effective = sessionId && scope === "current" ? sessionId : undefined;
  const q = useQuery({ queryKey: ["history", effective ?? "all"], queryFn: () => api.history(effective, 50) });

  return (
    <Screen title={t("history.title")}>
      {sessionId && (
        <Segmented
          legend={t("session.label")}
          name="hist-scope"
          value={scope}
          onChange={setScope}
          options={[
            { value: "current", label: t("history.scopeCurrent") },
            { value: "all", label: t("history.scopeAll") },
          ]}
        />
      )}
      <div className="mt-4" aria-busy={q.isLoading || undefined}>
        {q.isLoading && (
          <div className="space-y-3">
            <span className="wol-sr-only" role="status">
              {t("common.loading")}
            </span>
            <Skeleton className="h-40" />
            <Skeleton className="h-40" />
          </div>
        )}
        {q.isError && <Alert tone="danger" title={t("history.error")} action={<Button onClick={() => void q.refetch()}>{t("common.retry")}</Button>} />}
        {q.data && q.data.length === 0 && (
          <EmptyState title={t("history.empty")} icon={<MessageSquareText size={32} />}>
            {t("history.emptyHint")}
          </EmptyState>
        )}
        {q.data && q.data.length > 0 && (
          <ol className="space-y-4">
            {q.data.map((a) => (
              <li key={a.id}>
                <AnswerCard
                  compact
                  answer={a}
                  speaking={false}
                  onReplay={speechSupportFor(speech.available, voices, a.language) === "ok" ? () => speech.speakAnswer(a.spoken_text || a.text, a.language) : undefined}
                />
              </li>
            ))}
          </ol>
        )}
      </div>
    </Screen>
  );
}
