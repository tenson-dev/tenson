import { DICT_CODES } from "@workspace/shared";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminDateTime } from "../../lib/date";
import { DictTag } from "../dict-tag";
import { NoticeInboxDetailDialog, useMarkNoticeRead } from "../notice-inbox-reader";
import { QueryErrorAlert } from "../query-error-alert";

const INBOX_PAGE_SIZE = 6;

export function NoticeInboxCard() {
  const formatDateTime = useAdminDateTime();
  const t = useTranslations("notice");
  const [page, setPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [activeNoticeId, setActiveNoticeId] = useState<number | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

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
  const totalPages = Math.max(1, Math.ceil(total / INBOX_PAGE_SIZE));

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-medium">{t("inbox")}</h2>
          <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
            {unreadCount > 0 ? t("unreadCount", { count: unreadCount }) : t("allRead")}
          </DictBadge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            onClick={() => {
              setUnreadOnly(false);
              setPage(1);
            }}
            size="xs"
            type="button"
            variant={unreadOnly ? "ghost" : "secondary"}
          >
            {t("all")}
          </Button>
          <Button
            onClick={() => {
              setUnreadOnly(true);
              setPage(1);
            }}
            size="xs"
            type="button"
            variant={unreadOnly ? "secondary" : "ghost"}
          >
            {t("unreadOnly")}
          </Button>
        </div>
      </div>

      {inboxQuery.isPending ? (
        <p className="text-sm text-muted-foreground">{t("loading")}</p>
      ) : inboxQuery.isError ? (
        <QueryErrorAlert
          className="px-3 py-2.5 text-sm"
          message={t("loadFailed")}
          onRetry={() => void inboxQuery.refetch()}
        />
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
          {unreadOnly ? t("noUnread") : t("empty")}
        </p>
      ) : (
        <div className="space-y-3">
          <ul className="divide-y divide-border rounded-lg border">
            {items.map((item) => (
              <li
                className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/30"
                key={item.id}
              >
                <button
                  className="min-w-0 flex-1 space-y-1 text-left"
                  onClick={() => {
                    setActiveNoticeId(item.id);
                    setPreviewOpen(true);
                  }}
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
                  <p className="text-[11px] text-muted-foreground">
                    {item.createdByName ?? t("system")}
                    {item.publishedAt ? ` · ${formatDateTime(item.publishedAt)}` : ""}
                  </p>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  {!item.isRead ? (
                    <Button
                      disabled={markingRead}
                      onClick={() => void markRead(item.id)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      {t("markRead")}
                    </Button>
                  ) : (
                    <span className="px-1.5 text-[11px] text-muted-foreground">{t("read")}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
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
        onMarkRead={(id) => void markRead(id)}
        onOpenChange={setPreviewOpen}
        open={previewOpen}
      />
    </section>
  );
}
