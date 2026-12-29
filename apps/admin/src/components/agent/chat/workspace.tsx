import {
  Delete02Icon,
  Menu01Icon,
  PencilEdit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert, AlertDescription, AlertTitle } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@tenson/ui/components/tooltip";
import { cn } from "@tenson/ui/lib/utils";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { ConfirmActionDialog } from "../../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { AgentIdContext, AgentNameContext } from "../shared/agent-context";
import { AgentConversationView, type AgentThread, useAgentThreadsQuery } from "./chat-core";
import { RenameThreadDialog, ThreadSidebarContent, type ThreadView } from "./thread-sidebar";
import { useThreadSearch, useWorkspaceThreads } from "./use-thread-actions";

function WorkspaceBody({
  initialThreadId,
  switcher,
  threads,
  loading,
  error,
  onRetry,
  searchValue,
  onSearchChange,
  view,
  onViewChange,
}: {
  initialThreadId?: string;
  switcher: ReactNode;
  threads: AgentThread[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  view: ThreadView;
  onViewChange: (view: ThreadView) => void;
}) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const {
    activeThreadId,
    activeThread,
    activeTitle,
    busy,
    setBusy,
    mutating,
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
  } = useWorkspaceThreads({ initialThreadId, threads });

  const sidebarProps = {
    activeThreadId,
    busy,
    error,
    loading,
    mutating,
    onNewThread: startNewThread,
    onRetry,
    onSearchChange,
    onSelectThread: selectThread,
    onViewChange,
    searchValue,
    threads,
    view,
  };

  return (
    <div className="flex h-[calc(100dvh-5rem)] min-h-[32rem] overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
      <aside className="hidden w-72 shrink-0 flex-col border-r bg-muted/20 md:flex">
        <ThreadSidebarContent
          {...sidebarProps}
          onDeleteThread={deleteConfirm.request}
          onExportThread={(item) => void handleExportThread(item)}
          onRenameThread={setRenamingThread}
          onToggleArchive={handleToggleArchive}
          onTogglePin={handleTogglePin}
        />
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-card/85 px-4 backdrop-blur-xs sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Sheet onOpenChange={setMobileThreadsOpen} open={mobileThreadsOpen}>
              <SheetTrigger
                render={
                  <Button
                    aria-label={t("openThreads")}
                    className="md:hidden"
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  />
                }
              >
                <HugeiconsIcon
                  aria-hidden="true"
                  className="size-4"
                  icon={Menu01Icon}
                  strokeWidth={2}
                />
              </SheetTrigger>
              <SheetContent className="p-0" side="left">
                <SheetHeader className="sr-only">
                  <SheetTitle>{t("threadsTitle")}</SheetTitle>
                </SheetHeader>
                <ThreadSidebarContent
                  inSheet
                  {...sidebarProps}
                  onDeleteThread={(item) => {
                    setMobileThreadsOpen(false);
                    deleteConfirm.request(item);
                  }}
                  onExportThread={(item) => {
                    setMobileThreadsOpen(false);
                    void handleExportThread(item);
                  }}
                  onRenameThread={(item) => {
                    setMobileThreadsOpen(false);
                    setRenamingThread(item);
                  }}
                  onToggleArchive={(item) => {
                    setMobileThreadsOpen(false);
                    handleToggleArchive(item);
                  }}
                  onTogglePin={(item) => {
                    setMobileThreadsOpen(false);
                    handleTogglePin(item);
                  }}
                />
              </SheetContent>
            </Sheet>
            {switcher}
            <span className="truncate text-sm font-medium text-foreground">{activeTitle}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {activeThread ? (
              <div className="hidden items-center gap-1 md:flex">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        aria-disabled={busy || undefined}
                        aria-label={t("rename")}
                        className={cn(
                          "text-muted-foreground hover:text-foreground",
                          busy && "cursor-not-allowed opacity-50",
                        )}
                        onClick={() => {
                          if (!busy) setRenamingThread(activeThread);
                        }}
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      />
                    }
                  >
                    <HugeiconsIcon
                      aria-hidden="true"
                      className="size-4"
                      icon={PencilEdit02Icon}
                      strokeWidth={2}
                    />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t("rename")}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        aria-disabled={busy || undefined}
                        aria-label={common("delete")}
                        className={cn(
                          "text-muted-foreground hover:text-destructive",
                          busy && "cursor-not-allowed opacity-50",
                        )}
                        onClick={() => {
                          if (!busy) deleteConfirm.request(activeThread);
                        }}
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      />
                    }
                  >
                    <HugeiconsIcon
                      aria-hidden="true"
                      className="size-4"
                      icon={Delete02Icon}
                      strokeWidth={2}
                    />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{common("delete")}</TooltipContent>
                </Tooltip>
              </div>
            ) : null}

            <Button
              className="md:hidden"
              disabled={busy}
              onClick={startNewThread}
              size="sm"
              type="button"
              variant="outline"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className="size-3.5"
                icon={PlusSignIcon}
                strokeWidth={2}
              />
              {copilotT("newChat")}
            </Button>
          </div>
        </div>

        <AgentConversationView
          onBusyChange={setBusy}
          layout="workspace"
          threadId={activeThreadId}
        />
      </section>

      {renamingThread ? (
        <RenameThreadDialog onClose={() => setRenamingThread(null)} thread={renamingThread} />
      ) : null}

      <ConfirmActionDialog
        confirmText={common("deleteConfirm")}
        controller={deleteConfirm}
        description={(target) =>
          t("deleteDescription", { title: target.title || copilotT("untitled") })
        }
        onConfirm={handleConfirmDelete}
        title={t("deleteTitle")}
      />
    </div>
  );
}

export function AgentWorkspace({
  impersonated = false,
  agentId: initialAgentId = "copilot",
  threadId,
}: {
  impersonated?: boolean;
  agentId?: string;
  threadId?: string;
}) {
  const t = useTranslations("agent.workspace");
  const [selection, setSelection] = useState(initialAgentId);
  const available = $api.useQuery("get", "/api/agents/available", {}, { enabled: !impersonated });
  if (impersonated) {
    return (
      <div className="py-6">
        <Alert>
          <AlertTitle>{t("impersonationBlockedTitle")}</AlertTitle>
          <AlertDescription>{t("impersonationBlockedDescription")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  if (available.isError)
    return (
      <QueryErrorAlert message={t("loadAgentsFailed")} onRetry={() => void available.refetch()} />
    );
  if (available.isPending) return <Skeleton className="mt-3 h-12 w-full" />;
  const items = available.data.map((agent) => ({ value: agent.slug, label: agent.name }));
  if (!items.some((item) => item.value === selection))
    return (
      <Alert>
        <AlertDescription>{t("agentUnavailable")}</AlertDescription>
      </Alert>
    );
  const agentId = selection;
  const agentName = available.data.find((agent) => agent.slug === agentId)?.name;
  const switcher = (
    <Select
      items={items}
      value={agentId}
      onValueChange={(value) => {
        if (value) setSelection(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={t("switchAgent")} className="max-w-40 shrink-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  // Reset drafts, searches and pending approvals together when the target changes.
  return (
    <AgentIdContext value={agentId}>
      <AgentNameContext value={agentName}>
        <WorkspaceThreads
          key={agentId}
          initialThreadId={agentId === initialAgentId ? threadId : undefined}
          switcher={switcher}
        />
      </AgentNameContext>
    </AgentIdContext>
  );
}

function WorkspaceThreads({
  switcher,
  initialThreadId,
}: {
  switcher: ReactNode;
  initialThreadId?: string;
}) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const { searchValue, keyword, view, setView, isUnfiltered, handleSearchChange } =
    useThreadSearch();

  const threads = useAgentThreadsQuery({
    keyword,
    archived: view,
  });

  return (
    <div className="py-3">
      <h1 className="sr-only">{t("title")}</h1>
      {isUnfiltered && threads.isPending ? (
        <div className="flex h-[calc(100dvh-5rem)] min-h-[32rem] overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
          <div className="hidden w-72 shrink-0 space-y-2 border-r bg-muted/20 p-3 md:block">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-3/4 rounded-lg" />
          </div>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <Skeleton className="size-12 rounded-xl" />
            <Skeleton className="h-5 w-44 rounded-md" />
            <Skeleton className="h-4 w-72 max-w-full rounded-md" />
            <output className="sr-only">{copilotT("loading")}</output>
          </div>
        </div>
      ) : isUnfiltered && threads.isError ? (
        <>
          {switcher}
          <QueryErrorAlert
            message={t("loadThreadsFailed")}
            onRetry={() => void threads.refetch()}
          />
        </>
      ) : (
        <WorkspaceBody
          initialThreadId={initialThreadId}
          switcher={switcher}
          error={threads.isError}
          loading={threads.isPending}
          onRetry={() => void threads.refetch()}
          onSearchChange={handleSearchChange}
          onViewChange={setView}
          searchValue={searchValue}
          threads={threads.data ?? []}
          view={view}
        />
      )}
    </div>
  );
}
