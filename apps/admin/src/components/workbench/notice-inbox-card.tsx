import { DICT_CODES } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useState } from "react";

import { $api, apiFetchClient } from "../../lib/api";
import { useApiAction } from "../../lib/api-action";
import { formatDateTime } from "../../lib/date";
import { DictTag } from "../dict-tag";
import { NOTICE_INVALIDATE_KEYS, NoticePreviewDialog } from "../system/notice-modals";

const INBOX_PAGE_SIZE = 6;

function NoticeInboxDetailModal({
  noticeId,
  open,
  onOpenChange,
  onMarkRead,
  markingRead,
}: {
  noticeId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMarkRead: (id: number) => void;
  markingRead: boolean;
}) {
  const detailQuery = $api.useQuery(
    "get",
    "/api/notices/inbox/{id}",
    {
      params: { path: { id: noticeId } },
    },
    {
      enabled: open,
    },
  );

  return (
    <NoticePreviewDialog
      error={detailQuery.isError}
      loading={detailQuery.isPending}
      markingRead={markingRead}
      notice={detailQuery.data ?? null}
      onMarkRead={() => onMarkRead(noticeId)}
      onOpenChange={onOpenChange}
      onRetry={() => void detailQuery.refetch()}
      open={open}
    />
  );
}

export function NoticeInboxCard() {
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

  const markReadAction = useApiAction();

  const handleMarkRead = async (noticeId: number) => {
    await markReadAction.run(
      () =>
        apiFetchClient.POST("/api/notices/inbox/{id}/read", {
          params: { path: { id: noticeId } },
        }),
      {
        fallbackError: "标记已读失败",
        successMessage: "已标记为已读",
        invalidateKeys: NOTICE_INVALIDATE_KEYS,
      },
    );
  };

  const items = inboxQuery.data?.items ?? [];
  const total = inboxQuery.data?.total ?? 0;
  const unreadCount = inboxQuery.data?.unreadCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / INBOX_PAGE_SIZE));

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-medium">通知公告中心</h2>
          <DictBadge variant={unreadCount > 0 ? "warning" : "secondary"}>
            {unreadCount > 0 ? `${unreadCount} 条未读` : "全部已读"}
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
            全部公告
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
            仅看未读
          </Button>
        </div>
      </div>

      {inboxQuery.isPending ? (
        <p className="text-sm text-muted-foreground">正在加载最新通知公告...</p>
      ) : inboxQuery.isError ? (
        <div
          className="flex items-center justify-between rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
          role="alert"
        >
          <span>加载通知公告失败</span>
          <Button
            onClick={() => void inboxQuery.refetch()}
            size="xs"
            type="button"
            variant="outline"
          >
            重试
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
          {unreadOnly ? "暂无未读通知公告" : "暂无已发布的通知公告"}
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
                        aria-label="未读"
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
                    {item.createdByName ?? "系统"}
                    {item.publishedAt ? ` · ${formatDateTime(item.publishedAt)}` : ""}
                  </p>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  {!item.isRead ? (
                    <Button
                      disabled={markReadAction.pending}
                      onClick={() => void handleMarkRead(item.id)}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      标记已读
                    </Button>
                  ) : (
                    <span className="px-1.5 text-[11px] text-muted-foreground">已读</span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                共 {total} 条公告 · 第 {page} / {totalPages} 页
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  disabled={page <= 1 || inboxQuery.isFetching}
                  onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  上一页
                </Button>
                <Button
                  disabled={page >= totalPages || inboxQuery.isFetching}
                  onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  下一页
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {activeNoticeId !== null ? (
        <NoticeInboxDetailModal
          markingRead={markReadAction.pending}
          noticeId={activeNoticeId}
          onMarkRead={(id) => void handleMarkRead(id)}
          onOpenChange={setPreviewOpen}
          open={previewOpen}
        />
      ) : null}
    </section>
  );
}
