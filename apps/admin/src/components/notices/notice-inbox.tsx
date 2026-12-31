import { Notification02Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useRouter } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { DICT_CODES } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { sanitizeRedirectTarget } from "../../lib/auth/redirect";
import { usePageBounds } from "../../lib/hooks/use-page-bounds";
import type { NoticePublication } from "../../lib/notices/inbox";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { DictTag } from "../table/dict-tag";
import { NoticeInboxDetailDialog, useMarkNoticeRead } from "./notice-inbox-reader";
import { NoticeInboxAttribution, preloadNoticePreview } from "./notice-preview-dialog";

const INBOX_PAGE_SIZE = 6;
type NoticeFilter = "all" | "unread";

type NoticeItem = ApiComponents["schemas"]["NoticeInboxItem"];
const noticeLabel = (item: NoticeItem) => `${item.title} (#${item.id})`;

export function NoticeInbox({
  onNavigate,
  readOnly,
}: {
  onNavigate: () => void;
  readOnly: boolean;
}) {
  const router = useRouter();
  const labelId = useId();
  const t = useTranslations("notice");
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<NoticeFilter>("all");
  const [publication, setPublication] = useState<NoticePublication | null>(null);

  const trigger = useRef<HTMLElement>(null);
  const activeFilter = useRef<HTMLButtonElement>(null);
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

  async function openNotice(item: NoticeItem) {
    if (!item.actionUrl) return setPublication(item);
    const href = sanitizeRedirectTarget(item.actionUrl, "");
    if (!href) return;
    if (!readOnly && !item.isRead) await markRead(item);
    onNavigate();
    await router.navigate({ href });
  }

  return (
    <div className="space-y-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldTitle id={labelId} className="sr-only">
          {t("filter")}
        </FieldTitle>
        <SegmentedControl<NoticeFilter>
          aria-labelledby={labelId}
          onValueChange={(next) => {
            if (!next) return;
            setFilter(next);
            setPage(1);
          }}
          size="sm"
          value={filter}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="all" ref={unreadOnly ? undefined : activeFilter}>
            {t("all")}
          </SegmentedControlItem>
          <SegmentedControlItem value="unread" ref={unreadOnly ? activeFilter : undefined}>
            {t("unreadOnly")}
          </SegmentedControlItem>
        </SegmentedControl>
        {inboxQuery.data && (
          <DictBadge
            className={unreadCount ? "text-amber-800" : undefined}
            variant={unreadCount ? "warning" : "secondary"}
          >
            {unreadCount ? t("unreadCount", { count: unreadCount }) : t("allRead")}
          </DictBadge>
        )}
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
                <Button
                  variant={null}
                  size={null}
                  aria-label={noticeLabel(item)}
                  className="block min-w-0 flex-1 space-y-1 text-start"
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    void openNotice(item);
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
                    <NoticeInboxAttribution notice={item} />
                  </p>
                </Button>

                {(item.isRead || !readOnly) && (
                  <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                    {!item.isRead ? (
                      <Button
                        aria-label={`${t("markRead")} ${noticeLabel(item)}`}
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
                )}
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

      {publication && (
        <NoticeInboxDetailDialog
          // Revocation and reading in the unread view both remove the original trigger.
          finalFocus={() => (trigger.current?.isConnected ? trigger.current : activeFilter.current)}
          readOnly={readOnly}
          markingRead={markingRead}
          publication={publication}
          onMarkRead={markRead}
          onClose={() => setPublication(null)}
        />
      )}
    </div>
  );
}
