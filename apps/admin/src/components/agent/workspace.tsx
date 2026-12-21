import {
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  Delete02Icon,
  Download04Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  PlusSignIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { LiteDebouncer } from "@tanstack/pacer-lite";
import { validationMessage } from "@tenson/shared";
import { Alert, AlertDescription, AlertTitle } from "@tenson/ui/components/alert";
import { Button } from "@tenson/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@tenson/ui/components/dropdown-menu";
import { Input } from "@tenson/ui/components/input";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { toast } from "@tenson/ui/components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@tenson/ui/components/tooltip";
import { cn } from "@tenson/ui/lib/utils";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { $api, apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatApiErrorMessage, formatResponseErrorMessage } from "../../lib/api-error";
import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
import {
  parseContentDispositionFileName,
  triggerBrowserBlobDownload,
} from "../../lib/file-transfer";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import { AgentIdContext, useAgentId } from "./agent-context";
import { AgentConversationView, type AgentThread, useAgentThreadsQuery } from "./chat-core";

type ThreadView = "active" | "archived";

const renameThreadSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, validationMessage("validation.agentThreadTitleRequired"))
    .max(128, validationMessage("validation.agentThreadTitleMax")),
});

function RenameThreadDialog({ thread, onClose }: { thread: AgentThread; onClose: () => void }) {
  const agentId = useAgentId();
  const t = useTranslations("agent.workspace");
  const common = useTranslations("system.common");
  const action = useDialogFormAction(onClose);

  const form = useAdminForm({
    defaultValues: { title: thread.title },
    ...formValidation(renameThreadSchema),
    onSubmit: async ({ value }) => {
      await action.run(
        (api) =>
          api.PATCH("/api/agents/{agentId}/threads/{threadId}", {
            params: { path: { agentId, threadId: thread.id } },
            body: { title: value.title.trim() },
          }),
        {
          fallbackError: t("renameFailed"),
          successMessage: t("renamed"),
          invalidateKeys: INVALIDATE_SCOPES.agentThreads,
        },
      );
    },
  });

  return (
    <form.AppForm>
      <form.Dialog
        description={t("renameDescription")}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        open
        submitLabel={common("save")}
        title={t("renameTitle")}
      >
        <form.AppField name="title">
          {(field) => (
            <field.Text
              id="agent-thread-title"
              label={t("titleLabel")}
              maxLength={128}
              placeholder={t("titlePlaceholder")}
              required
            />
          )}
        </form.AppField>
      </form.Dialog>
    </form.AppForm>
  );
}

function ThreadSidebarContent({
  inSheet = false,
  threads,
  loading,
  error,
  onRetry,
  activeThreadId,
  busy,
  mutating,
  searchValue,
  onSearchChange,
  view,
  onViewChange,
  onSelectThread,
  onNewThread,
  onTogglePin,
  onRenameThread,
  onExportThread,
  onToggleArchive,
  onDeleteThread,
}: {
  inSheet?: boolean;
  threads: readonly AgentThread[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  activeThreadId: string;
  busy: boolean;
  mutating: boolean;
  searchValue: string;
  onSearchChange: (value: string) => void;
  view: ThreadView;
  onViewChange: (view: ThreadView) => void;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onTogglePin: (thread: AgentThread) => void;
  onRenameThread: (thread: AgentThread) => void;
  onExportThread: (thread: AgentThread) => void;
  onToggleArchive: (thread: AgentThread) => void;
  onDeleteThread: (thread: AgentThread) => void;
}) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const formatDateTime = useAdminDateTime();
  const Body = inSheet ? SheetBody : ScrollArea;
  const hasSearch = searchValue.trim().length > 0;
  const emptyMessage = hasSearch
    ? t("noMatchingThreads")
    : view === "archived"
      ? t("noArchivedThreads")
      : t("noThreads");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5">
        <h2 className="truncate text-sm font-semibold">{t("threadsTitle")}</h2>
        <Button disabled={busy} onClick={onNewThread} size="sm" type="button" variant="outline">
          <HugeiconsIcon
            aria-hidden="true"
            className="size-3.5"
            icon={PlusSignIcon}
            strokeWidth={2}
          />
          {copilotT("newChat")}
        </Button>
      </div>
      <div className="shrink-0 space-y-2 border-b border-border/60 px-3 py-2.5">
        <div className="relative">
          <HugeiconsIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            icon={Search01Icon}
            strokeWidth={2}
          />
          <Input
            aria-label={t("searchAria")}
            className="h-8 border-border/70 bg-background/80 pr-8 pl-8 text-xs shadow-none"
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t("searchPlaceholder")}
            type="search"
            value={searchValue}
          />
          {searchValue ? (
            <Button
              aria-label={t("clearSearch")}
              className="absolute top-1/2 right-1 size-6 -translate-y-1/2"
              onClick={() => onSearchChange("")}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <HugeiconsIcon
                aria-hidden="true"
                className="size-3.5"
                icon={Cancel01Icon}
                strokeWidth={2}
              />
            </Button>
          ) : null}
        </div>
        <SegmentedControl<ThreadView>
          aria-label={t("viewFilter")}
          fullWidth
          onValueChange={(next) => {
            if (next === "active" || next === "archived") onViewChange(next);
          }}
          size="sm"
          value={view}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="active">{t("viewActive")}</SegmentedControlItem>
          <SegmentedControlItem value="archived">{t("viewArchived")}</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <Body className={inSheet ? "p-0" : "min-h-0 flex-1"}>
        <nav aria-label={t("threadsTitle")} className="space-y-1 p-2">
          {loading ? (
            <div className="space-y-1.5 p-1">
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-3/4 rounded-lg" />
            </div>
          ) : error ? (
            <div className="p-1">
              <QueryErrorAlert message={t("loadThreadsFailed")} onRetry={onRetry} />
            </div>
          ) : threads.length === 0 ? (
            <p className="px-2.5 py-6 text-center text-xs text-muted-foreground">{emptyMessage}</p>
          ) : (
            threads.map((item) => {
              const label = item.title || copilotT("untitled");
              const isActive = item.id === activeThreadId;
              const isPinned = Boolean(item.pinnedAt);
              const isArchived = Boolean(item.archivedAt);
              return (
                <div
                  className={cn(
                    "group flex items-center gap-0.5 rounded-lg transition-colors",
                    isActive ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/60",
                  )}
                  key={item.id}
                >
                  <button
                    aria-current={isActive ? "true" : undefined}
                    className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-start focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
                    disabled={busy && !isActive}
                    onClick={() => onSelectThread(item.id)}
                    type="button"
                  >
                    <span className="flex w-full min-w-0 items-center gap-1.5">
                      {isPinned ? (
                        <>
                          <HugeiconsIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-primary"
                            icon={PinIcon}
                            strokeWidth={2}
                          />
                          <span className="sr-only">{t("pinned")}</span>
                        </>
                      ) : null}
                      <span className="truncate text-[13px] font-medium">{label}</span>
                    </span>
                    <span className="w-full truncate text-[11px] text-muted-foreground/85">
                      {formatDateTime(item.updatedAt, "Pp")}
                    </span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          aria-label={t("threadActions", { title: label })}
                          className={cn(
                            "me-1 size-7 shrink-0 text-muted-foreground transition-opacity hover:text-foreground focus-visible:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100",
                            isActive
                              ? "opacity-70 group-hover:opacity-100"
                              : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
                          )}
                          disabled={busy || mutating}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        />
                      }
                    >
                      <HugeiconsIcon
                        aria-hidden="true"
                        className="size-4"
                        icon={MoreHorizontalIcon}
                        strokeWidth={2}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => onTogglePin(item)}>
                        <HugeiconsIcon
                          aria-hidden="true"
                          icon={isPinned ? PinOffIcon : PinIcon}
                          strokeWidth={2}
                        />
                        {isPinned ? t("unpin") : t("pin")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onRenameThread(item)}>
                        <HugeiconsIcon aria-hidden="true" icon={PencilEdit02Icon} strokeWidth={2} />
                        {t("rename")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onExportThread(item)}>
                        <HugeiconsIcon aria-hidden="true" icon={Download04Icon} strokeWidth={2} />
                        {t("exportMarkdown")}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onToggleArchive(item)}>
                        <HugeiconsIcon
                          aria-hidden="true"
                          icon={isArchived ? ArchiveRestoreIcon : Archive02Icon}
                          strokeWidth={2}
                        />
                        {isArchived ? t("restore") : t("archive")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => onDeleteThread(item)} variant="destructive">
                        <HugeiconsIcon aria-hidden="true" icon={Delete02Icon} strokeWidth={2} />
                        {common("delete")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              );
            })
          )}
        </nav>
      </Body>
    </div>
  );
}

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
  switcher: React.ReactNode;
  threads: AgentThread[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  view: ThreadView;
  onViewChange: (view: ThreadView) => void;
}) {
  const agentId = useAgentId();
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const threadAction = useApiAction();
  const [draftThreadId, setDraftThreadId] = useState(() => crypto.randomUUID());
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(initialThreadId ?? null);
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);
  const [renamingThread, setRenamingThread] = useState<AgentThread | null>(null);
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

  const [busy, setBusy] = useState(false);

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
        onSuccess: () => {
          if (activeThreadId === item.id) {
            const nextThread = threads.find((entry) => entry.id !== item.id);
            if (nextThread) {
              setSelectedThreadId(nextThread.id);
            } else {
              const next = crypto.randomUUID();
              setDraftThreadId(next);
              setSelectedThreadId(next);
            }
          }
        },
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
        onSuccess: () => {
          if (activeThreadId === target.id) {
            const nextThread = threads.find((item) => item.id !== target.id);
            if (nextThread) {
              setSelectedThreadId(nextThread.id);
            } else {
              const next = crypto.randomUUID();
              setDraftThreadId(next);
              setSelectedThreadId(next);
            }
          }
        },
      },
    );

  return (
    <div className="flex h-[calc(100dvh-5rem)] min-h-[32rem] overflow-hidden rounded-xl border border-border/80 bg-card shadow-2xs">
      <aside className="hidden w-72 shrink-0 flex-col border-r bg-muted/20 md:flex">
        <ThreadSidebarContent
          activeThreadId={activeThreadId}
          busy={busy}
          error={error}
          loading={loading}
          mutating={threadAction.pending}
          onDeleteThread={deleteConfirm.request}
          onExportThread={(item) => void handleExportThread(item)}
          onNewThread={startNewThread}
          onRenameThread={setRenamingThread}
          onRetry={onRetry}
          onSearchChange={onSearchChange}
          onSelectThread={selectThread}
          onToggleArchive={handleToggleArchive}
          onTogglePin={handleTogglePin}
          onViewChange={onViewChange}
          searchValue={searchValue}
          threads={threads}
          view={view}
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
                  activeThreadId={activeThreadId}
                  busy={busy}
                  error={error}
                  loading={loading}
                  mutating={threadAction.pending}
                  onDeleteThread={(item) => {
                    setMobileThreadsOpen(false);
                    deleteConfirm.request(item);
                  }}
                  onExportThread={(item) => {
                    setMobileThreadsOpen(false);
                    void handleExportThread(item);
                  }}
                  onNewThread={startNewThread}
                  onRenameThread={(item) => {
                    setMobileThreadsOpen(false);
                    setRenamingThread(item);
                  }}
                  onRetry={onRetry}
                  onSearchChange={onSearchChange}
                  onSelectThread={selectThread}
                  onToggleArchive={(item) => {
                    setMobileThreadsOpen(false);
                    handleToggleArchive(item);
                  }}
                  onTogglePin={(item) => {
                    setMobileThreadsOpen(false);
                    handleTogglePin(item);
                  }}
                  onViewChange={onViewChange}
                  searchValue={searchValue}
                  threads={threads}
                  view={view}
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
        confirmText={common("delete")}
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
      <WorkspaceThreads
        key={agentId}
        initialThreadId={agentId === initialAgentId ? threadId : undefined}
        switcher={switcher}
      />
    </AgentIdContext>
  );
}

function WorkspaceThreads({
  switcher,
  initialThreadId,
}: {
  switcher: React.ReactNode;
  initialThreadId?: string;
}) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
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
