import { PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ChatDrawer } from "@tenson/ui/ai-elements/chat";
import { Button } from "@tenson/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { useState, useContext } from "react";
import { useTranslations } from "use-intl";

import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { ScheduleLaunch } from "../automations/schedule-launch";
import { AgentConversationView, type AgentThread, useAgentThreadsQuery } from "./chat-core";
import { CopilotPageContextChip, useAgentPageContext } from "./page-context";

function Conversation({ threads }: { threads: AgentThread[] }) {
  const t = useTranslations("shell.copilot");
  const activeThreads = threads.filter((item) => !item.archivedAt);
  const [threadId, setThreadId] = useState(() => activeThreads[0]?.id ?? crypto.randomUUID());
  const launch = useContext(ScheduleLaunch);
  if (launch?.request && threadId !== launch.request.threadId) setThreadId(launch.request.threadId);
  const [busy, setBusy] = useState(false);
  const pageContext = useAgentPageContext();
  const currentPageKey = pageContext?.pageKey ?? null;
  const [dismissState, setDismissState] = useState<{
    pageKey: string | null;
    dismissed: boolean;
  }>({ pageKey: currentPageKey, dismissed: false });
  if (dismissState.pageKey !== currentPageKey) {
    setDismissState({ pageKey: currentPageKey, dismissed: false });
  }
  const dismissed = Boolean(
    pageContext && dismissState.dismissed && dismissState.pageKey === pageContext.pageKey,
  );
  const attachedPageContext = pageContext && !dismissed ? pageContext : undefined;
  const threadItems = activeThreads.map((item) => ({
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
      <AgentConversationView
        composerHeader={
          pageContext ? (
            <CopilotPageContextChip
              context={pageContext}
              dismissed={dismissed}
              onDismiss={() => setDismissState({ pageKey: pageContext.pageKey, dismissed: true })}
              onRestore={() => setDismissState({ pageKey: pageContext.pageKey, dismissed: false })}
            />
          ) : null
        }
        onBusyChange={setBusy}
        pageContext={attachedPageContext}
        threadId={threadId}
      />
    </>
  );
}

export default function Copilot({ onClose }: { onClose: () => void }) {
  const t = useTranslations("shell.copilot");
  const threads = useAgentThreadsQuery({ archived: "active" });
  return (
    <ChatDrawer title={t("title")} description={t("description")} onClose={onClose}>
      {threads.isPending ? (
        <output className="p-6">{t("loading")}</output>
      ) : threads.isError ? (
        <div className="p-6">
          <QueryErrorAlert message={t("failed")} onRetry={() => void threads.refetch()} />
        </div>
      ) : (
        <Conversation threads={threads.data} />
      )}
    </ChatDrawer>
  );
}
