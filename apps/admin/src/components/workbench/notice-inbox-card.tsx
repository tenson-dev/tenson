import { Notification02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { DICT_CODES } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminDateTime } from "../../lib/date";
import { usePageBounds } from "../../lib/use-page-bounds";
import { DictTag } from "../dict-tag";
import { NoticeInboxDetailDialog, useMarkNoticeRead } from "../notice-inbox-reader";
import { preloadNoticePreview } from "../notice-preview-dialog";
import { QueryErrorAlert } from "../query-error-alert";

const INBOX_PAGE_SIZE = 6;
type NoticeFilter = "all" | "unread";

export function NoticeInboxCard() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  const tWorkbench = useTranslations("workbench");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<NoticeFilter>("all");
  const [activeNoticeId, setActiveNoticeId] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const unreadOnly = filter === "unread";

  const inboxQuery = $api.useQuery("get", "/api/notices/inbox", {
    params: {
      query: {
        page,
        pageSize: INBOX_PAGE_SIZE,
        ...(unreadOnly ? { unreadOnly: "true" as const } : {}),
      },
    },
  });

  const { markRead, pending: markingRead } = useMarkNoticeRead();

  const items = inboxQuery.data?.items ?? [];
  const total = inboxQuery.data?.total ?? 0;
  const unreadCount = inboxQuery.data?.unreadCount ?? 0;
  const { correcting, totalPages } = usePageBounds(
    page,
    INBOX_PAGE_SIZE,
    inboxQuery.data?.total,
    setPage,
  );

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/8 text-primary"
          >
            <HugeiconsIcon className="size-4" icon={Notification02Icon} strokeWidth={2} />
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight">{t("inbox")}</h2>
            {inboxQuery.data ? (
              <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
                {unreadCount > 0 ? t("unreadCount", { count: unreadCount }) : t("allRead")}
              </DictBadge>
            ) : null}
          </div>
        </div>

        <SegmentedControl<NoticeFilter>
          aria-label={tWorkbench("filterAriaLabel")}
          onValueChange={(next) => {
            if (!next) return;
            setFilter(next);
            setPage(1);
          }}
          size="sm"
          value={filter}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="all">{t("all")}</SegmentedControlItem>
          <SegmentedControlItem value="unread">{t("unreadOnly")}</SegmentedControlItem>
        </SegmentedControl>
      </div>

      {inboxQuery.isPending || correcting ? (
        <div className="space-y-2">
          <Skeleton className="h-18 w-full rounded-lg" />
          <Skeleton className="h-18 w-full rounded-lg" />
          <Skeleton className="h-18 w-full rounded-lg" />
        </div>
      ) : inboxQuery.isError ? (
        <QueryErrorAlert
          className="px-3 py-2.5 text-sm"
          message={t("loadFailed")}
          onRetry={() => void inboxQuery.refetch()}
        />
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-10 text-center">
          <span
            aria-hidden
            className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground"
          >
            <HugeiconsIcon className="size-4" icon={Notification02Icon} strokeWidth={1.8} />
          </span>
          <p className="text-sm text-muted-foreground">{unreadOnly ? t("noUnread") : t("empty")}</p>
        </div>
      ) : (
        <div className="space-y-3">
          <ul className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/80">
            {items.map((item) => (
              <li
                className={cn(
                  "flex flex-wrap items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/40",
                  !item.isRead && "bg-primary/[0.02]",
                )}
                key={item.id}
              >
                <button
                  className="min-w-0 flex-1 space-y-1 text-left"
                  onClick={() => {
                    setActiveNoticeId(item.id);
                    setPreviewOpen(true);
                  }}
                  onFocus={preloadNoticePreview}
                  onPointerEnter={preloadNoticePreview}
                  type="button"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    {!item.isRead ? (
                      <span
                        aria-label={t("unread")}
                        className="inline-block size-2 shrink-0 rounded-full bg-amber-500"
                      />
                    ) : null}
                    <DictTag code={DICT_CODES.NOTICE_TYPE} value={item.noticeType} />
                    <span
                      className={
                        item.isRead
                          ? "truncate text-sm text-muted-foreground"
                          : "truncate text-sm font-medium text-foreground"
                      }
                    >
                      {item.title}
                    </span>
                  </div>
                  {item.excerpt ? (
                    <p className="line-clamp-1 text-xs text-muted-foreground">{item.excerpt}</p>
                  ) : null}
                  <p className="text-[11px] text-muted-foreground tabular-nums">
                    {item.publishedByName ?? t("noRecord")}
                    {" · "}
                    {item.publishedAt ? formatDateTime(item.publishedAt) : t("noRecord")}
                  </p>
                </button>

                <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                  {!item.isRead ? (
                    <Button
                      disabled={markingRead}
                      onClick={() => void markRead(item)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {t("markRead")}
                    </Button>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-1.5 text-[11px] text-muted-foreground">
                      <HugeiconsIcon
                        aria-hidden
                        className="size-3"
                        icon={Tick02Icon}
                        strokeWidth={2}
                      />
                      {t("read")}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
              <span>{t("pagination", { count: total, page, totalPages })}</span>
              <div className="flex items-center gap-1.5">
                <Button
                  disabled={page <= 1 || inboxQuery.isFetching}
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("previous")}
                </Button>
                <Button
                  disabled={page >= totalPages || inboxQuery.isFetching}
                  onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("next")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      <NoticeInboxDetailDialog
        markingRead={markingRead}
        noticeId={activeNoticeId}
        onMarkRead={markRead}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />
    </section>
  );
}
