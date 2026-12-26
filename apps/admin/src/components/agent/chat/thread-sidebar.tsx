import {
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  Delete02Icon,
  Download04Icon,
  MoreHorizontalIcon,
  PencilEdit02Icon,
  PinIcon,
  PinOffIcon,
  PlusSignIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { validationMessage } from "@tenson/shared";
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
import { SheetBody } from "@tenson/ui/components/sheet";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";
import { z } from "zod";

import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { formValidation, useAdminForm, useDialogFormAction } from "../../form/admin-form";
import { useAgentId } from "../shared/agent-context";
import type { AgentThread } from "./chat-core";

export type ThreadView = "active" | "archived";

const renameThreadSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, validationMessage("validation.agentThreadTitleRequired"))
    .max(128, validationMessage("validation.agentThreadTitleMax")),
});

export function RenameThreadDialog({
  thread,
  onClose,
}: {
  thread: AgentThread;
  onClose: () => void;
}) {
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

export interface ThreadSidebarProps {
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
}

export function ThreadSidebarContent({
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
}: ThreadSidebarProps) {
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
