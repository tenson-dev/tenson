import {
  Delete02Icon,
  Menu01Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui/components/sheet";
import { cn } from "@workspace/ui/lib/utils";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api-action";
import { useConfirmAction } from "../../lib/confirm-action";
import { useAdminDateTime } from "../../lib/date";
import { INVALIDATE_SCOPES } from "../../lib/query-keys";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import { FormDialog } from "../form-dialog";
import { QueryErrorAlert } from "../query-error-alert";
import {
  AgentConversationView,
  type AgentThread,
  COPILOT_AGENT_ID,
  useAgentConversation,
  useAgentThreadsQuery,
} from "./chat-core";

function RenameThreadDialog({ thread, onClose }: { thread: AgentThread; onClose: () => void }) {
  const t = useTranslations("agent.workspace");
  const common = useTranslations("system.common");
  const inputId = useId();
  const [title, setTitle] = useState(thread.title);
  const [error, setError] = useState<string | null>(null);
  const renameAction = useApiAction();

  const handleSubmit = async () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setError(t("titleRequired"));
      return;
    }
    setError(null);
    await renameAction.run(
      (api) =>
        api.PATCH("/api/agents/{agentId}/threads/{threadId}", {
          params: { path: { agentId: COPILOT_AGENT_ID, threadId: thread.id } },
          body: { title: trimmed },
        }),
      {
        fallbackError: t("renameFailed"),
        successMessage: t("renamed"),
        invalidateKeys: INVALIDATE_SCOPES.agentThreads,
        onSuccess: onClose,
      },
    );
  };

  return (
    <FormDialog
      description={t("renameDescription")}
      isDirty={() => title.trim() !== thread.title.trim()}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSubmit={handleSubmit}
      open
      pending={renameAction.pending}
      submitLabel={common("save")}
      title={t("renameTitle")}
    >
      <Field data-invalid={error ? "true" : undefined}>
        <FieldLabel htmlFor={inputId} required>
          {t("titleLabel")}
        </FieldLabel>
        <Input
          aria-invalid={Boolean(error)}
          id={inputId}
          maxLength={128}
          onChange={(event) => {
            setTitle(event.currentTarget.value);
            if (error) setError(null);
          }}
          placeholder={t("titlePlaceholder")}
          value={title}
        />
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
    </FormDialog>
  );
}

function ThreadSidebarContent({
  threads,
  activeThreadId,
  busy,
  onSelectThread,
  onNewThread,
  onRenameThread,
  onDeleteThread,
}: {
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
      <ScrollArea className="min-h-0 flex-1">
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
                          className="mr-1 shrink-0 opacity-75 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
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
      </ScrollArea>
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
    <div className="flex h-[calc(100dvh-5.5rem)] min-h-[32rem] overflow-hidden rounded-xl border bg-card shadow-2xs">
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

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-4 py-2.5 md:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <Sheet onOpenChange={setMobileThreadsOpen} open={mobileThreadsOpen}>
              <SheetTrigger
                render={
                  <Button
                    aria-label={t("openThreads")}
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
            <span className="truncate text-sm font-medium">{activeTitle}</span>
          </div>
          <Button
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

        <AgentConversationView chat={chat} streaming={streaming} threadId={activeThreadId} />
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
    <div className="py-4">
      <h1 className="sr-only">{t("title")}</h1>
      {threads.isPending ? (
        <div className="flex h-[calc(100dvh-5.5rem)] min-h-[32rem] items-center justify-center rounded-xl border bg-card">
          <output className="text-sm text-muted-foreground">{copilotT("loading")}</output>
        </div>
      ) : threads.isError ? (
        <QueryErrorAlert message={t("loadThreadsFailed")} onRetry={() => void threads.refetch()} />
      ) : (
        <WorkspaceBody threads={threads.data} />
      )}
    </div>
  );
}
