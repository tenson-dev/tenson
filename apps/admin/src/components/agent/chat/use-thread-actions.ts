import { LiteDebouncer } from "@tanstack/pacer-lite";
import { toast } from "@tenson/ui/components/toast";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { formatApiErrorMessage, formatResponseErrorMessage } from "../../../lib/api/api-error";
import { $api, apiFetchClient } from "../../../lib/api/client";
import {
  parseContentDispositionFileName,
  triggerBrowserBlobDownload,
} from "../../../lib/api/file-transfer";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAgentId } from "../shared/agent-context";
import type { AgentThread } from "./chat-core";
import type { ThreadView } from "./thread-sidebar";

export function useThreadSearch() {
  const [searchValue, setSearchValue] = useState("");
  const [keyword, setKeyword] = useState("");
  const [view, setView] = useState<ThreadView>("active");
  const isUnfiltered = keyword.length === 0 && view === "active";

  const searchDelay = useMemo(() => new LiteDebouncer(setKeyword, { wait: 150 }), []);

  const handleSearchChange = (value: string) => {
    setSearchValue(value);
    if (!value.trim()) {
      searchDelay.cancel();
      setKeyword("");
    }
  };

  useEffect(() => {
    const trimmed = searchValue.trim();
    if (!trimmed) {
      searchDelay.cancel();
      return;
    }
    searchDelay.maybeExecute(trimmed);
    return () => searchDelay.cancel();
  }, [searchDelay, searchValue]);

  return {
    searchValue,
    keyword,
    view,
    setView,
    isUnfiltered,
    handleSearchChange,
  };
}

export function useWorkspaceThreads({
  initialThreadId,
  threads,
}: {
  initialThreadId?: string;
  threads: AgentThread[];
}) {
  const agentId = useAgentId();
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const threadAction = useApiAction();
  const [draftThreadId, setDraftThreadId] = useState(() => crypto.randomUUID());
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(initialThreadId ?? null);
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);
  const [renamingThread, setRenamingThread] = useState<AgentThread | null>(null);
  const [busy, setBusy] = useState(false);
  const deleteConfirm = useConfirmAction<AgentThread>();

  const activeThreadId =
    selectedThreadId &&
    (selectedThreadId === initialThreadId ||
      selectedThreadId === draftThreadId ||
      threads.some((item) => item.id === selectedThreadId))
      ? selectedThreadId
      : (threads[0]?.id ?? draftThreadId);

  const activeThread = threads.find((item) => item.id === activeThreadId);
  // A linked briefing has a title of its own but must stay out of the chat sidebar.
  const linked = $api.useQuery(
    "get",
    "/api/agents/{agentId}/threads/{threadId}",
    { params: { path: { agentId, threadId: activeThreadId } } },
    { enabled: activeThreadId === initialThreadId && !activeThread, retry: false },
  );
  const displayed = activeThread ?? (activeThreadId === initialThreadId ? linked.data : undefined);
  const activeTitle = displayed ? displayed.title || copilotT("untitled") : copilotT("newChat");

  const startNewThread = () => {
    const next = crypto.randomUUID();
    setDraftThreadId(next);
    setSelectedThreadId(next);
    setMobileThreadsOpen(false);
  };

  const selectThread = (id: string) => {
    setSelectedThreadId(id);
    setMobileThreadsOpen(false);
  };

  const advanceAfterRemoval = (removedId: string) => {
    if (activeThreadId !== removedId) return;
    const nextThread = threads.find((entry) => entry.id !== removedId);
    if (nextThread) {
      setSelectedThreadId(nextThread.id);
    } else {
      const next = crypto.randomUUID();
      setDraftThreadId(next);
      setSelectedThreadId(next);
    }
  };

  const handleTogglePin = (item: AgentThread) => {
    const nextPinned = !item.pinnedAt;
    void threadAction.run(
      (api) =>
        api.PATCH("/api/agents/{agentId}/threads/{threadId}", {
          params: { path: { agentId, threadId: item.id } },
          body: { pinned: nextPinned },
        }),
      {
        fallbackError: t("pinFailed"),
        successMessage: nextPinned ? t("pinUpdated") : t("unpinUpdated"),
        invalidateKeys: INVALIDATE_SCOPES.agentThreads,
      },
    );
  };

  const handleToggleArchive = (item: AgentThread) => {
    const nextArchived = !item.archivedAt;
    void threadAction.run(
      (api) =>
        api.PATCH("/api/agents/{agentId}/threads/{threadId}", {
          params: { path: { agentId, threadId: item.id } },
          body: { archived: nextArchived },
        }),
      {
        fallbackError: t("archiveFailed"),
        successMessage: nextArchived ? t("archived") : t("restored"),
        invalidateKeys: INVALIDATE_SCOPES.agentThreads,
        onSuccess: () => advanceAfterRemoval(item.id),
      },
    );
  };

  const handleExportThread = async (item: AgentThread) => {
    try {
      const {
        data,
        error: responseError,
        response,
      } = await apiFetchClient.GET("/api/agents/{agentId}/threads/{threadId}/export", {
        params: { path: { agentId, threadId: item.id } },
        parseAs: "blob",
      });
      if (!response.ok || !data) {
        toast.error(formatResponseErrorMessage(response.status, responseError, t("exportFailed")));
        return;
      }
      const fallbackFileName = `conversation-${item.id}.md`;
      const fileName = parseContentDispositionFileName(
        response.headers.get("content-disposition"),
        fallbackFileName,
      );
      triggerBrowserBlobDownload(data, fileName);
      toast.success(t("exported", { fileName }));
    } catch (err) {
      toast.error(formatApiErrorMessage(err, t("exportFailed")));
    }
  };

  const handleConfirmDelete = async (
    target: AgentThread,
    run: Parameters<Parameters<typeof deleteConfirm.confirm>[0]>[1],
  ) =>
    run(
      (api) =>
        api.DELETE("/api/agents/{agentId}/threads/{threadId}", {
          params: { path: { agentId, threadId: target.id } },
        }),
      {
        fallbackError: t("deleteFailed"),
        successMessage: t("deleted"),
        invalidateKeys: INVALIDATE_SCOPES.agentThreads,
        onSuccess: () => advanceAfterRemoval(target.id),
      },
    );

  return {
    activeThreadId,
    activeThread,
    activeTitle,
    busy,
    setBusy,
    mutating: threadAction.pending,
    mobileThreadsOpen,
    setMobileThreadsOpen,
    renamingThread,
    setRenamingThread,
    deleteConfirm,
    startNewThread,
    selectThread,
    handleTogglePin,
    handleToggleArchive,
    handleExportThread,
    handleConfirmDelete,
  };
}
