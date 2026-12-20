import { AiBrain01Icon, AlertCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";

export function AgentMemoriesPanel() {
  const t = useTranslations("account");
  const common = useTranslations("system.common");
  const query = $api.useQuery("get", "/api/agents/memories", {}, { gcTime: 0 });
  const capabilities = $api.useQuery(
    "get",
    "/api/agents/{agentId}/capabilities",
    { params: { path: { agentId: "copilot" } } },
    { gcTime: 0 },
  );
  const forget = useConfirmAction<ApiComponents["schemas"]["AgentMemory"]>();

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
          <HugeiconsIcon aria-hidden="true" className="size-4" icon={AiBrain01Icon} />
        </div>
        <div className="min-w-0 space-y-1">
          <CardTitle>{t("memories")}</CardTitle>
          <CardDescription>{t("memoriesDescription")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {capabilities.data && !capabilities.data.memoryEnabled ? (
          <Alert>
            <HugeiconsIcon aria-hidden="true" icon={AlertCircleIcon} />
            <AlertDescription>{t("memoriesDisabledNotice")}</AlertDescription>
          </Alert>
        ) : null}
        {query.isPending ? (
          <output className="text-sm text-muted-foreground">{t("loadingMemories")}</output>
        ) : query.isError ? (
          <QueryErrorAlert message={t("memoriesFailed")} onRetry={() => void query.refetch()} />
        ) : !query.data.length ? (
          <output className="text-sm text-muted-foreground">{t("noMemories")}</output>
        ) : (
          <ScrollArea className="max-h-[55dvh]">
            <ul className="divide-y pr-3">
              {query.data.map((memory) => (
                <li key={memory.id} className="flex items-start gap-3 py-3">
                  <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                    {memory.text}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("forget", { text: memory.text })}
                    onClick={() => forget.request(memory)}
                  >
                    {common("delete")}
                  </Button>
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
        <ConfirmActionDialog
          controller={forget}
          title={t("forgetTitle")}
          description={(memory) => memory.text}
          confirmText={common("delete")}
          onConfirm={({ id }, run) =>
            run((api) => api.DELETE("/api/agents/memories", { params: { query: { id } } }), {
              fallbackError: t("forgetFailed"),
              invalidateKeys: INVALIDATE_SCOPES.memories,
            })
          }
        />
      </CardContent>
    </Card>
  );
}
