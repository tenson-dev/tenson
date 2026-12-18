import {
  Delete02Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { validationMessage } from "@workspace/shared";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { formValidation, useAdminForm, useDialogFormAction } from "../admin-form";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import {
  AgentConversationView,
  type AgentThread,
  COPILOT_AGENT_ID,
  useAgentConversation,
  useAgentThreadsQuery,
} from "./chat-core";

const renameThreadSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, validationMessage("validation.agentThreadTitleRequired"))
    .max(128, validationMessage("validation.agentThreadTitleMax")),
});

function RenameThreadDialog({ thread, onClose }: { thread: AgentThread; onClose: () => void }) {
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
            params: { path: { agentId: COPILOT_AGENT_ID, threadId: thread.id } },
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
  activeThreadId,
  busy,
  onSelectThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
}: {
  inSheet?: boolean;
  threads: readonly AgentThread[];
  activeThreadId: string;
  busy: boolean;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onRenameThread: (thread: AgentThread) => void;
  onDeleteThread: (thread: AgentThread) => void;
}) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const formatDateTime = useAdminDateTime();
  const Body = inSheet ? SheetBody : ScrollArea;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3">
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
      <Body className={inSheet ? "p-0" : "min-h-0 flex-1"}>
        <nav aria-label={t("threadsTitle")} className="space-y-1 p-2">
          {threads.length === 0 ? (
            <p className="px-2.5 py-6 text-center text-xs text-muted-foreground">
              {t("noThreads")}
            </p>
          ) : (
            threads.map((item) => {
              const label = item.title || copilotT("untitled");
              const isActive = item.id === activeThreadId;
              return (
                <div
                  className={cn(
                    "group flex items-center gap-1 rounded-lg transition-colors",
                    isActive ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted/70",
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
                    <span className="w-full truncate text-sm font-medium">{label}</span>
                    <span className="w-full truncate text-[11px] text-muted-foreground">
                      {formatDateTime(item.updatedAt, "Pp")}
                    </span>
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          aria-label={t("threadActions", { title: label })}
                          className="me-1 shrink-0 opacity-75 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          disabled={busy}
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
                      <DropdownMenuItem onSelect={() => onRenameThread(item)}>
                        <HugeiconsIcon aria-hidden="true" icon={PencilEdit02Icon} strokeWidth={2} />
                        {t("rename")}
                      </DropdownMenuItem>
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

function WorkspaceBody({ threads }: { threads: AgentThread[] }) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const common = useTranslations("system.common");
  const [draftThreadId, setDraftThreadId] = useState(() => crypto.randomUUID());
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);
  const [renamingThread, setRenamingThread] = useState<AgentThread | null>(null);
  const deleteConfirm = useConfirmAction<AgentThread>();

  const activeThreadId =
    selectedThreadId &&
    (selectedThreadId === draftThreadId || threads.some((item) => item.id === selectedThreadId))
      ? selectedThreadId
      : (threads[0]?.id ?? draftThreadId);

  const activeThread = threads.find((item) => item.id === activeThreadId);
  const activeTitle = activeThread
    ? activeThread.title || copilotT("untitled")
    : copilotT("newChat");

  const { chat, streaming, busy } = useAgentConversation({ threadId: activeThreadId });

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

  const handleConfirmDelete = async (
    target: AgentThread,
    run: Parameters<Parameters<typeof deleteConfirm.confirm>[0]>[1],
  ) =>
    run(
      (api) =>
        api.DELETE("/api/agents/{agentId}/threads/{threadId}", {
          params: { path: { agentId: COPILOT_AGENT_ID, threadId: target.id } },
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
          onDeleteThread={deleteConfirm.request}
          onNewThread={startNewThread}
          onRenameThread={setRenamingThread}
          onSelectThread={selectThread}
          threads={threads}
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
                  onDeleteThread={(item) => {
                    setMobileThreadsOpen(false);
                    deleteConfirm.request(item);
                  }}
                  onNewThread={startNewThread}
                  onRenameThread={(item) => {
                    setMobileThreadsOpen(false);
                    setRenamingThread(item);
                  }}
                  onSelectThread={selectThread}
                  threads={threads}
                />
              </SheetContent>
            </Sheet>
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
                        className={cn(busy && "cursor-not-allowed opacity-50")}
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
                      className="size-4 text-muted-foreground"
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
                        className={cn(busy && "cursor-not-allowed opacity-50")}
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
                      className="size-4 text-muted-foreground"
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
          chat={chat}
          layout="workspace"
          streaming={streaming}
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

export function AgentWorkspace({ impersonated = false }: { impersonated?: boolean }) {
  const t = useTranslations("agent.workspace");
  const copilotT = useTranslations("shell.copilot");
  const threads = useAgentThreadsQuery({ enabled: !impersonated });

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

  return (
    <div className="py-3">
      <h1 className="sr-only">{t("title")}</h1>
      {threads.isPending ? (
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
      ) : threads.isError ? (
        <QueryErrorAlert message={t("loadThreadsFailed")} onRetry={() => void threads.refetch()} />
      ) : (
        <WorkspaceBody threads={threads.data} />
      )}
    </div>
  );
}
