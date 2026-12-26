import { Notification02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { DICT_CODES } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";
import type { NoticePublication } from "../../lib/notices/inbox";
import { PersonalApprovalSheet, usePendingApprovals } from "../agent/approvals/approval-review";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { NoticeInboxDetailDialog, useMarkNoticeRead } from "../notices/notice-inbox-reader";
import { NoticeInboxAttribution, preloadNoticePreview } from "../notices/notice-preview-dialog";
import { DictTag } from "../table/dict-tag";

export function HeaderNoticeBell({ approvalsEnabled = true }: { approvalsEnabled?: boolean }) {
  const router = useRouter();
  const [sheetOpen, setSheetOpen] = useState(false);
  const automation = useTranslations("agent.automations");
  const { markRead } = useMarkNoticeRead();
  const [reviewId, setReviewId] = useState<string>();
  const pending = usePendingApprovals(approvalsEnabled, sheetOpen);
  const review =
    approvalsEnabled && pending.data?.items.find((item) => item.interruptId === reviewId);
  const approvals = approvalsEnabled ? pending.data : undefined;
  const t = useTranslations("notice");

  const [publication, setPublication] = useState<NoticePublication | null>(null);

  const inboxQuery = $api.useQuery(
    "get",
    "/api/notices/inbox",
    {
      params: {
        query: {
          page: 1,
          pageSize: sheetOpen ? 10 : 1,
        },
      },
    },
    {
      staleTime: 5 * 60_000,
    },
  );

  const unreadCount = (inboxQuery.data?.unreadCount ?? 0) + (approvals?.total ?? 0);
  const items = inboxQuery.data?.items ?? [];
  const showPendingSection = approvalsEnabled && (pending.isError || (approvals?.total ?? 0) > 0);
  async function openNotice(item: ApiComponents["schemas"]["NoticeInboxItem"]) {
    if (!item.actionUrl) return setPublication(item);
    const href = sanitizeRedirectTarget(item.actionUrl, "");
    if (!href) return;
    if (!item.isRead) await markRead(item);
    setSheetOpen(false);
    await router.navigate({ href });
  }

  return (
    <>
      <Button
        aria-label={unreadCount > 0 ? t("titleWithUnread", { count: unreadCount }) : t("title")}
        className="relative"
        onClick={() => setSheetOpen(true)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <HugeiconsIcon aria-hidden className="size-4" icon={Notification02Icon} strokeWidth={2} />
        {unreadCount > 0 ? (
          <span
            className="pointer-events-none absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-[9px] leading-none font-semibold text-white tabular-nums ring-2 ring-card"
            data-testid="notice-unread-badge"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </Button>

      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent
          className="data-[side=right]:w-full data-[side=right]:sm:max-w-md"
          side="right"
        >
          <SheetHeader>
            <div className="flex items-center gap-2">
              <SheetTitle>{t("title")}</SheetTitle>
              <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
                {unreadCount > 0 ? t("unreadCount", { count: unreadCount }) : t("allRead")}
              </DictBadge>
            </div>
            <SheetDescription>{t("description")}</SheetDescription>
          </SheetHeader>

          <SheetBody className="space-y-2">
            {showPendingSection && (
              <div className="space-y-2 pb-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {automation("pending")}
                </h3>
                {pending.isError ? (
                  <QueryErrorAlert
                    message={t("loadFailed")}
                    onRetry={() => void pending.refetch()}
                  />
                ) : (
                  approvals?.items.map((item) => {
                    const label =
                      item.toolName === "createMyAutomation"
                        ? automation("create")
                        : item.toolName === "updateMyAutomationStatus"
                          ? automation("reviewStatus")
                          : item.toolName;
                    return (
                      <button
                        key={item.interruptId}
                        type="button"
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-start text-sm transition-colors hover:bg-amber-500/10"
                        onClick={() => {
                          setSheetOpen(false);
                          if (item.automationId) setReviewId(item.interruptId);
                          else
                            void router.navigate({
                              to: "/agent/chat",
                              search: { agentId: item.agentId, threadId: item.threadId },
                            });
                        }}
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">{label}</p>
                          <p className="truncate text-xs text-muted-foreground">{item.agentId}</p>
                        </div>
                        <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300">
                          {automation("review")}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
            {showPendingSection && (
              <h3 className="pt-2 text-xs font-medium text-muted-foreground">
                {automation("past")}
              </h3>
            )}
            {inboxQuery.isPending ? (
              <div className="space-y-2">
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
              </div>
            ) : inboxQuery.isError ? (
              <QueryErrorAlert
                className="px-3 py-2.5 text-sm"
                message={t("loadFailed")}
                onRetry={() => void inboxQuery.refetch()}
              />
            ) : items.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                {t("empty")}
              </div>
            ) : (
              items.map((item) => (
                <button
                  className="w-full rounded-lg border border-border/70 p-3 text-start transition-colors hover:bg-muted/50"
                  key={item.id}
                  onClick={() => void openNotice(item)}
                  onFocus={preloadNoticePreview}
                  onPointerEnter={preloadNoticePreview}
                  type="button"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {!item.isRead ? (
                        <span
                          aria-label={t("unread")}
                          className="inline-block size-2 shrink-0 rounded-full bg-amber-500"
                        />
                      ) : null}
                      <span className="line-clamp-1 text-sm font-medium wrap-anywhere text-foreground">
                        {item.title}
                      </span>
                    </div>
                    <DictTag code={DICT_CODES.NOTICE_TYPE} value={item.noticeType} />
                  </div>
                  {item.excerpt ? (
                    <p className="mt-1 line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
                      {item.excerpt}
                    </p>
                  ) : null}
                  <div className="mt-1.5 text-[11px] text-muted-foreground">
                    <NoticeInboxAttribution notice={item} />
                  </div>
                </button>
              ))
            )}
          </SheetBody>
        </SheetContent>
      </Sheet>

      {review && <PersonalApprovalSheet item={review} close={() => setReviewId(undefined)} />}
      {publication && (
        <NoticeInboxDetailDialog publication={publication} onClose={() => setPublication(null)} />
      )}
    </>
  );
}
