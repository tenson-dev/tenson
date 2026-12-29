import { AiBrain01Icon, AlertCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Button } from "@tenson/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tenson/ui/components/card";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { useAgentCapabilitiesQuery } from "../agent/shared/capabilities";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { RefreshButton } from "../feedback/refresh-button";

export function AgentMemoriesPanel() {
  const t = useTranslations("account");
  const common = useTranslations("system.common");
  const query = $api.useQuery("get", "/api/agents/memories", {}, { gcTime: 0 });
  const capabilities = useAgentCapabilitiesQuery({ gcTime: 0 });
  const forget = useConfirmAction<ApiComponents["schemas"]["AgentMemory"]>();
  const count = query.data?.length ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-foreground">
            <HugeiconsIcon aria-hidden="true" className="size-4" icon={AiBrain01Icon} />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{t("memories")}</CardTitle>
              {query.isSuccess && count > 0 ? (
                <Badge variant="secondary" className="tabular-nums">
                  {t("memoryCount", { count })}
                </Badge>
              ) : null}
            </div>
            <CardDescription>{t("memoriesDescription")}</CardDescription>
          </div>
        </div>
        <RefreshButton
          className="shrink-0"
          onRefresh={() => query.refetch()}
          refreshing={query.isFetching}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {capabilities.data && !capabilities.data.memoryEnabled ? (
          <Alert>
            <HugeiconsIcon aria-hidden="true" icon={AlertCircleIcon} />
            <AlertDescription>{t("memoriesDisabledNotice")}</AlertDescription>
          </Alert>
        ) : null}
        {query.isPending ? (
          <div className="space-y-2.5" aria-busy="true" aria-label={t("loadingMemories")}>
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </div>
        ) : query.isError ? (
          <QueryErrorAlert message={t("memoriesFailed")} onRetry={() => void query.refetch()} />
        ) : !count ? (
          <output className="block rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            {t("noMemories")}
          </output>
        ) : (
          <ScrollArea className="max-h-[55dvh] rounded-lg border">
            <ul className="divide-y">
              {query.data.map((memory) => (
                <li
                  key={memory.id}
                  className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
                >
                  <span className="min-w-0 flex-1 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
                    {memory.text}
                  </span>
                  <Button
                    className="shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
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
          agentConfirm={t("forgetTitle")}
          confirmText={common("deleteConfirm")}
          onConfirm={({ id }, run) =>
            run((api) => api.DELETE("/api/agents/memories", { params: { query: { id } } }), {
              fallbackError: t("forgetFailed"),
              successMessage: t("memoryDeleted"),
              invalidateKeys: INVALIDATE_SCOPES.memories,
            })
          }
        />
      </CardContent>
    </Card>
  );
}
