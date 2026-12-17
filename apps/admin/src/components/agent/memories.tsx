import { AiBrain01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@workspace/api-client";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@workspace/ui/components/dialog";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useConfirmAction } from "../../lib/confirm-action";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";

function MemoryList() {
  const t = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const query = $api.useQuery("get", "/api/agents/memories", {}, { gcTime: 0 });
  const forget = useConfirmAction<ApiComponents["schemas"]["AgentMemory"]>();
  if (query.isPending) return <output>{t("loadingMemories")}</output>;
  if (query.isError)
    return <QueryErrorAlert message={t("memoriesFailed")} onRetry={() => void query.refetch()} />;
  if (!query.data.length) return <output>{t("noMemories")}</output>;
  return (
    <>
      <ScrollArea className="max-h-[55dvh]">
        <ul className="divide-y pr-3">
          {query.data.map((memory) => (
            <li key={memory.id} className="flex items-start gap-3 py-3">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere] whitespace-pre-wrap">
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
    </>
  );
}

export function Memories() {
  const t = useTranslations("shell.copilot");
  return (
    <Dialog>
      <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
        <HugeiconsIcon icon={AiBrain01Icon} strokeWidth={2} aria-hidden="true" />
        {t("memories")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("memories")}</DialogTitle>
          <DialogDescription>{t("retention")}</DialogDescription>
        </DialogHeader>
        <MemoryList />
      </DialogContent>
    </Dialog>
  );
}
