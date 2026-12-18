import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AgentCopilot } from "@workspace/ui/blocks/agent-copilot";
import { Button } from "@workspace/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { QueryErrorAlert } from "../query-error-alert";
import {
  AgentConversationView,
  type AgentThread,
  useAgentConversation,
  useAgentThreadsQuery,
} from "./chat-core";

function Conversation({ threads }: { threads: AgentThread[] }) {
  const t = useTranslations("shell.copilot");
  const [threadId, setThreadId] = useState(() => threads[0]?.id ?? crypto.randomUUID());
  const { chat, streaming, busy } = useAgentConversation({ threadId });
  const threadItems = threads.map((item) => ({
    value: item.id,
    label: item.title || t("untitled"),
  }));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/20 px-6 py-2.5">
        {threadItems.length > 0 ? (
          <Select
            items={threadItems}
            value={threadItems.some((item) => item.value === threadId) ? threadId : null}
            onValueChange={(next) => {
              if (next) setThreadId(next);
            }}
            disabled={busy}
          >
            <SelectTrigger aria-label={t("threads")} size="sm" className="max-w-60 min-w-0 flex-1">
              <SelectValue placeholder={t("newChat")} />
            </SelectTrigger>
            <SelectContent>
              {threadItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span />
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => setThreadId(crypto.randomUUID())}
        >
          <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} aria-hidden="true" />
          {t("newChat")}
        </Button>
      </div>
      <AgentConversationView chat={chat} streaming={streaming} threadId={threadId} />
    </>
  );
}

export default function Copilot({ onClose }: { onClose: () => void }) {
  const t = useTranslations("shell.copilot");
  const threads = useAgentThreadsQuery();
  return (
    <AgentCopilot title={t("title")} description={t("description")} onClose={onClose}>
      {threads.isPending ? (
        <output className="p-6">{t("loading")}</output>
      ) : threads.isError ? (
        <div className="p-6">
          <QueryErrorAlert message={t("failed")} onRetry={() => void threads.refetch()} />
        </div>
      ) : (
        <Conversation threads={threads.data} />
      )}
    </AgentCopilot>
  );
}
